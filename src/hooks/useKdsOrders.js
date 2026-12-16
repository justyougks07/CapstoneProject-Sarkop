import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildBills,
  computeBillStats,
  computeEventDurations,
  deriveVerifiedMap,
  getBillKey,
  getItemKey,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import {
  DEFAULT_STORE_TIMEZONE,
  getTodayBusinessDate,
} from '../utils/dateTime.js'
import {
  advanceOrderItemNext,
  advanceTransactionItemsNext,
  completeOrderItemDirectly,
  completeTransactionItemsDirectly,
  fetchDailyOrders,
  fetchStoreTimezone,
  isRepositoryConfigured,
  isSessionExpiredError,
  probeRealtimeReadAccess,
  REPOSITORY_MODE_LABEL,
  setOrderItemStatus,
  subscribeToOrderChanges,
  UNAUTHORIZED_UPDATE_MESSAGE,
  unverifyOrderItem,
  verifyOrderItem,
} from '../services/kdsRepository.js'

const configuredStoreId = import.meta.env?.VITE_STORE_ID?.trim() || null
const PENDING_BUFFER_TTL_MS = 15000
const RENDER_BATCH_MS = 16

function normalizeBusinessDate(value) {
  return String(value || '').slice(0, 10)
}

function purgeExpiredEntries(bufferMap, now) {
  for (const [key, list] of bufferMap.entries()) {
    const alive = list.filter((entry) => entry.expiresAt > now)
    if (alive.length === 0) {
      bufferMap.delete(key)
    } else if (alive.length !== list.length) {
      bufferMap.set(key, alive)
    }
  }
}

export function useKdsOrders({ onSessionExpired, includeEvents = true } = {}) {
  const [storeTimeZone, setStoreTimeZone] = useState(DEFAULT_STORE_TIMEZONE)
  const [businessDate, setBusinessDate] = useState(() =>
    getTodayBusinessDate(new Date(), DEFAULT_STORE_TIMEZONE)
  )
  const [transactions, setTransactions] = useState([])
  const [items, setItems] = useState([])
  const [events, setEvents] = useState([])
  const [loading, setLoading] = useState(isRepositoryConfigured)
  const [errorMessage, setErrorMessage] = useState(null)
  const [rlsWarning, setRlsWarning] = useState(null)
  const [connectionStatus, setConnectionStatus] = useState(
    isRepositoryConfigured ? 'CONNECTING' : 'UNCONFIGURED'
  )
  const [pendingItemKeys, setPendingItemKeys] = useState(() => new Set())
  const [pendingBillKeys, setPendingBillKeys] = useState(() => new Set())
  const [nowMs, setNowMs] = useState(() => Date.now())

  const storeTimeZoneRef = useRef(storeTimeZone)
  const businessDateRef = useRef(businessDate)
  const onSessionExpiredRef = useRef(onSessionExpired)
  const flushTimerRef = useRef(null)

  const stateRef = useRef({
    transactionsMap: new Map(),
    itemsMap: new Map(),
    eventsMap: new Map(),
    pendingItemsByTx: new Map(),
    pendingEventsByTx: new Map(),
  })

  useEffect(() => {
    storeTimeZoneRef.current = storeTimeZone
  }, [storeTimeZone])

  useEffect(() => {
    businessDateRef.current = businessDate
  }, [businessDate])

  useEffect(() => {
    onSessionExpiredRef.current = onSessionExpired
  }, [onSessionExpired])

  const commitStateImmediate = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    const store = stateRef.current
    setTransactions([...store.transactionsMap.values()])
    setItems([...store.itemsMap.values()])
    setEvents(
      [...store.eventsMap.values()].sort(
        (a, b) => Number(b.id) - Number(a.id)
      )
    )
    setNowMs(Date.now())
    if (store.transactionsMap.size > 0) {
      setRlsWarning(null)
    }
  }, [])

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current) return
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null
      const store = stateRef.current
      setTransactions([...store.transactionsMap.values()])
      setItems([...store.itemsMap.values()])
      setEvents(
        [...store.eventsMap.values()].sort(
          (a, b) => Number(b.id) - Number(a.id)
        )
      )
      setNowMs(Date.now())
      if (store.transactionsMap.size > 0) {
        setRlsWarning(null)
      }
    }, RENDER_BATCH_MS)
  }, [])

  const applySnapshotToState = useCallback(
    (result) => {
      const store = stateRef.current
      const now = Date.now()
      purgeExpiredEntries(store.pendingItemsByTx, now)
      purgeExpiredEntries(store.pendingEventsByTx, now)

      const nextTxMap = new Map()
      for (const tx of result.transactions) {
        nextTxMap.set(getBillKey(tx.store_id, tx.transaction_code), tx)
      }

      const nextItemsMap = new Map()
      for (const item of result.items) {
        if (item && item.line_number != null) {
          nextItemsMap.set(
            getItemKey(item.store_id, item.transaction_code, item.line_number),
            item
          )
        }
      }

      const nextEventsMap = new Map()
      for (const ev of result.events || []) {
        if (ev && ev.id != null) {
          nextEventsMap.set(String(ev.id), ev)
        }
      }

      for (const bKey of nextTxMap.keys()) {
        const pendingItems = store.pendingItemsByTx.get(bKey)
        if (pendingItems) {
          for (const entry of pendingItems) {
            if (entry.expiresAt > now && entry.row?.line_number != null) {
              nextItemsMap.set(
                getItemKey(
                  entry.row.store_id,
                  entry.row.transaction_code,
                  entry.row.line_number
                ),
                entry.row
              )
            }
          }
          store.pendingItemsByTx.delete(bKey)
        }

        const pendingEvents = store.pendingEventsByTx.get(bKey)
        if (pendingEvents) {
          for (const entry of pendingEvents) {
            if (entry.expiresAt > now && entry.row?.id != null) {
              nextEventsMap.set(String(entry.row.id), entry.row)
            }
          }
          store.pendingEventsByTx.delete(bKey)
        }
      }

      store.transactionsMap = nextTxMap
      store.itemsMap = nextItemsMap
      store.eventsMap = nextEventsMap

      commitStateImmediate()
    },
    [commitStateImmediate]
  )

  const refreshFromServer = useCallback(async () => {
    if (!isRepositoryConfigured) return
    try {
      const result = await fetchDailyOrders({
        businessDate: businessDateRef.current,
        storeId: configuredStoreId,
        includeEvents,
      })
      applySnapshotToState(result)
      setErrorMessage(null)
    } catch (err) {
      if (isSessionExpiredError(err)) {
        onSessionExpiredRef.current?.()
        return
      }
      setErrorMessage(
        err?.message || 'Gagal memuat data pesanan dari Supabase.'
      )
    } finally {
      setLoading(false)
    }
  }, [applySnapshotToState, includeEvents])

  // Ambil zona waktu dari tabel stores (fallback ke VITE_STORE_TIMEZONE bila tidak terbaca)
  useEffect(() => {
    if (!isRepositoryConfigured) return undefined
    let cancelled = false

    fetchStoreTimezone(configuredStoreId).then((tz) => {
      if (cancelled || !tz) return
      setStoreTimeZone(tz)
      const todayInStoreTz = getTodayBusinessDate(new Date(), tz)
      setBusinessDate((prev) => (prev === todayInStoreTz ? prev : todayInStoreTz))
    })

    return () => {
      cancelled = true
    }
  }, [])

  // Ambil snapshot awal saat mount atau saat pergantian hari bisnis
  useEffect(() => {
    if (!isRepositoryConfigured) return undefined
    let cancelled = false

    fetchDailyOrders({
      businessDate,
      storeId: configuredStoreId,
      includeEvents,
    })
      .then((result) => {
        if (cancelled) return
        applySnapshotToState(result)
        setErrorMessage(null)
      })
      .catch((err) => {
        if (cancelled) return
        if (isSessionExpiredError(err)) {
          onSessionExpiredRef.current?.()
          return
        }
        setErrorMessage(
          err?.message || 'Gagal memuat data pesanan dari Supabase.'
        )
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [businessDate, includeEvents, applySnapshotToState])

  // Langganan WebSocket Supabase Realtime (postgres_changes) dengan patch inkremental
  useEffect(() => {
    if (!isRepositoryConfigured) return undefined
    let disposed = false

    const removeBillChildren = (store, bKey) => {
      for (const [iKey, item] of store.itemsMap.entries()) {
        if (getBillKey(item.store_id, item.transaction_code) === bKey) {
          store.itemsMap.delete(iKey)
        }
      }
      for (const [eKey, ev] of store.eventsMap.entries()) {
        if (getBillKey(ev.store_id, ev.transaction_code) === bKey) {
          store.eventsMap.delete(eKey)
        }
      }
      store.pendingItemsByTx.delete(bKey)
      store.pendingEventsByTx.delete(bKey)
    }

    const handleTransactionChange = (payload) => {
      const store = stateRef.current
      const eventType = payload?.eventType

      if (eventType === 'DELETE') {
        const oldRow = payload?.old
        if (!oldRow?.transaction_code) return

        if (oldRow.store_id != null) {
          const bKey = getBillKey(oldRow.store_id, oldRow.transaction_code)
          store.transactionsMap.delete(bKey)
          removeBillChildren(store, bKey)
        } else if (configuredStoreId) {
          const bKey = getBillKey(configuredStoreId, oldRow.transaction_code)
          store.transactionsMap.delete(bKey)
          removeBillChildren(store, bKey)
        } else {
          for (const [bKey, tx] of store.transactionsMap.entries()) {
            if (tx.transaction_code === oldRow.transaction_code) {
              store.transactionsMap.delete(bKey)
              removeBillChildren(store, bKey)
            }
          }
        }
        scheduleFlush()
        return
      }

      const row = payload?.new
      if (!row?.store_id || !row?.transaction_code) return
      if (configuredStoreId && row.store_id !== configuredStoreId) return

      const bKey = getBillKey(row.store_id, row.transaction_code)
      const rowDate = normalizeBusinessDate(row.business_date)

      if (rowDate !== businessDateRef.current) {
        if (store.transactionsMap.has(bKey)) {
          store.transactionsMap.delete(bKey)
          removeBillChildren(store, bKey)
          scheduleFlush()
        }
        return
      }

      store.transactionsMap.set(bKey, row)

      const now = Date.now()
      const pendingItems = store.pendingItemsByTx.get(bKey)
      if (pendingItems) {
        for (const entry of pendingItems) {
          if (entry.expiresAt > now && entry.row?.line_number != null) {
            const iKey = getItemKey(
              entry.row.store_id,
              entry.row.transaction_code,
              entry.row.line_number
            )
            store.itemsMap.set(iKey, entry.row)
          }
        }
        store.pendingItemsByTx.delete(bKey)
      }

      const pendingEvents = store.pendingEventsByTx.get(bKey)
      if (pendingEvents) {
        for (const entry of pendingEvents) {
          if (entry.expiresAt > now && entry.row?.id != null) {
            store.eventsMap.set(String(entry.row.id), entry.row)
          }
        }
        store.pendingEventsByTx.delete(bKey)
      }

      scheduleFlush()
    }

    const handleItemChange = (payload) => {
      const store = stateRef.current
      const eventType = payload?.eventType

      if (eventType === 'DELETE') {
        const oldRow = payload?.old
        if (!oldRow || oldRow.line_number == null || !oldRow.transaction_code) {
          return
        }
        const targetLine = Number(oldRow.line_number)

        if (oldRow.store_id != null) {
          const bKey = getBillKey(oldRow.store_id, oldRow.transaction_code)
          const iKey = getItemKey(
            oldRow.store_id,
            oldRow.transaction_code,
            targetLine
          )
          store.itemsMap.delete(iKey)
          const pending = store.pendingItemsByTx.get(bKey)
          if (pending) {
            store.pendingItemsByTx.set(
              bKey,
              pending.filter((e) => Number(e.row?.line_number) !== targetLine)
            )
          }
        } else {
          for (const [iKey, item] of store.itemsMap.entries()) {
            if (
              item.transaction_code === oldRow.transaction_code &&
              Number(item.line_number) === targetLine
            ) {
              store.itemsMap.delete(iKey)
            }
          }
        }
        scheduleFlush()
        return
      }

      const row = payload?.new
      if (
        !row ||
        row.line_number == null ||
        !row.store_id ||
        !row.transaction_code
      ) {
        return
      }
      if (configuredStoreId && row.store_id !== configuredStoreId) return

      const bKey = getBillKey(row.store_id, row.transaction_code)
      const iKey = getItemKey(
        row.store_id,
        row.transaction_code,
        Number(row.line_number)
      )

      if (store.transactionsMap.has(bKey)) {
        store.itemsMap.set(iKey, row)
        scheduleFlush()
        return
      }

      const now = Date.now()
      purgeExpiredEntries(store.pendingItemsByTx, now)
      const existingList = store.pendingItemsByTx.get(bKey) || []
      const filtered = existingList.filter(
        (entry) => Number(entry.row?.line_number) !== Number(row.line_number)
      )
      filtered.push({ row, expiresAt: now + PENDING_BUFFER_TTL_MS })
      store.pendingItemsByTx.set(bKey, filtered)
    }

    const handleEventChange = (payload) => {
      const store = stateRef.current
      const eventType = payload?.eventType

      if (eventType === 'DELETE') {
        const oldRow = payload?.old
        if (oldRow?.id == null) return
        const idStr = String(oldRow.id)
        store.eventsMap.delete(idStr)
        for (const [bKey, list] of store.pendingEventsByTx.entries()) {
          const next = list.filter((e) => String(e.row?.id) !== idStr)
          if (next.length === 0) {
            store.pendingEventsByTx.delete(bKey)
          } else {
            store.pendingEventsByTx.set(bKey, next)
          }
        }
        scheduleFlush()
        return
      }

      const row = payload?.new
      if (
        !row ||
        row.id == null ||
        row.line_number == null ||
        !row.store_id ||
        !row.transaction_code
      ) {
        return
      }
      if (configuredStoreId && row.store_id !== configuredStoreId) return

      const bKey = getBillKey(row.store_id, row.transaction_code)
      if (store.transactionsMap.has(bKey)) {
        store.eventsMap.set(String(row.id), row)
        scheduleFlush()
        return
      }

      const now = Date.now()
      purgeExpiredEntries(store.pendingEventsByTx, now)
      const existingList = store.pendingEventsByTx.get(bKey) || []
      const filtered = existingList.filter(
        (entry) => String(entry.row?.id) !== String(row.id)
      )
      filtered.push({ row, expiresAt: now + PENDING_BUFFER_TTL_MS })
      store.pendingEventsByTx.set(bKey, filtered)
    }

    const unsubscribe = subscribeToOrderChanges({
      storeId: configuredStoreId,
      includeEvents,
      onTransactionChange: handleTransactionChange,
      onItemChange: handleItemChange,
      onEventChange: handleEventChange,
      onStatusChange: (status) => {
        setConnectionStatus(status)
        if (status === 'ONLINE') {
          probeRealtimeReadAccess(configuredStoreId, { includeEvents }).then(
            (probe) => {
              if (disposed) return
              if (probe.sessionExpired) {
                onSessionExpiredRef.current?.()
                return
              }
              if (!probe.ok && probe.message) {
                setErrorMessage(probe.message)
                setRlsWarning(null)
              } else if (
                probe.warning &&
                stateRef.current.transactionsMap.size === 0
              ) {
                setRlsWarning(probe.warning)
              } else {
                setRlsWarning(null)
              }
            }
          )
        }
      },
    })

    return () => {
      disposed = true
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current)
        flushTimerRef.current = null
      }
      unsubscribe()
    }
  }, [includeEvents, scheduleFlush])

  // Pantau pergantian tanggal bisnis di tengah malam secara ringan tanpa rebuild bills tiap detik.
  useEffect(() => {
    const intervalId = setInterval(() => {
      const today = getTodayBusinessDate(new Date(), storeTimeZoneRef.current)
      setBusinessDate((prev) => (prev === today ? prev : today))
    }, 30000)

    return () => clearInterval(intervalId)
  }, [])

  const verifiedMap = useMemo(() => deriveVerifiedMap(items), [items])

  const bills = useMemo(
    () =>
      buildBills({
        transactions,
        items,
        verifiedMap,
        nowMs,
      }),
    [transactions, items, verifiedMap, nowMs]
  )

  const hasActiveCountdown = useMemo(
    () => bills.some((bill) => bill.isCountingDown),
    [bills]
  )

  // Ticker 1 detik HANYA aktif saat ada bill yang sedang dalam countdown finalisasi 30 detik.
  useEffect(() => {
    if (!hasActiveCountdown) return undefined
    const intervalId = setInterval(() => {
      setNowMs(Date.now())
    }, 1000)

    return () => clearInterval(intervalId)
  }, [hasActiveCountdown])

  const eventDurations = useMemo(() => computeEventDurations(events), [events])

  const stats = useMemo(() => computeBillStats(bills), [bills])

  const uniqueStoreCount = useMemo(() => {
    const ids = new Set(bills.map((b) => b.storeId))
    return ids.size
  }, [bills])

  const runItemMutation = useCallback(
    async (bill, item, mutatorFn, { allowWhenDone = false } = {}) => {
      if (!isRepositoryConfigured) return
      if (!allowWhenDone && bill.status === STATUS_SELESAI) return
      if (pendingItemKeys.has(item.itemKey)) return

      setPendingItemKeys((prev) => {
        const next = new Set(prev)
        next.add(item.itemKey)
        return next
      })
      setErrorMessage(null)

      try {
        const updated = await mutatorFn(item)
        const store = stateRef.current
        const existing = store.itemsMap.get(item.itemKey) || item
        store.itemsMap.set(item.itemKey, {
          ...existing,
          status: updated.status,
          done_at: updated.done_at,
        })
        commitStateImmediate()
        setNowMs(Date.now())
      } catch (err) {
        if (isSessionExpiredError(err)) {
          onSessionExpiredRef.current?.()
          return
        }
        setErrorMessage(err?.message || UNAUTHORIZED_UPDATE_MESSAGE)
        // Sinkronkan ulang dengan kondisi aktual database jika gagal
        refreshFromServer()
      } finally {
        setPendingItemKeys((prev) => {
          const next = new Set(prev)
          next.delete(item.itemKey)
          return next
        })
      }
    },
    [pendingItemKeys, commitStateImmediate, refreshFromServer]
  )

  const toggleItemVerification = useCallback(
    (bill, item) =>
      runItemMutation(bill, item, (target) =>
        target.isVerified ? unverifyOrderItem(target) : verifyOrderItem(target)
      ),
    [runItemMutation]
  )

  const advanceItemNext = useCallback(
    (bill, item) => runItemMutation(bill, item, advanceOrderItemNext),
    [runItemMutation]
  )

  const completeItem = useCallback(
    (bill, item) => runItemMutation(bill, item, completeOrderItemDirectly),
    [runItemMutation]
  )

  const undoItemCompletion = useCallback(
    (bill, item) =>
      runItemMutation(bill, item, unverifyOrderItem, { allowWhenDone: true }),
    [runItemMutation]
  )

  const setItemStatus = useCallback(
    (bill, item, toStatus) =>
      runItemMutation(
        bill,
        item,
        (target) => setOrderItemStatus(target, toStatus),
        { allowWhenDone: toStatus === 'pending' }
      ),
    [runItemMutation]
  )

  const runBillMutation = useCallback(
    async (bill, mutatorFn) => {
      if (!isRepositoryConfigured) return
      if (bill.status === STATUS_SELESAI) return
      if (pendingBillKeys.has(bill.billKey)) return

      setPendingBillKeys((prev) => {
        const next = new Set(prev)
        next.add(bill.billKey)
        return next
      })
      setErrorMessage(null)

      try {
        const updatedRows = await mutatorFn(bill.storeId, bill.transactionCode)
        const store = stateRef.current
        for (const row of updatedRows) {
          if (row.line_number == null) continue
          const iKey = getItemKey(
            bill.storeId,
            bill.transactionCode,
            row.line_number
          )
          const existing = store.itemsMap.get(iKey)
          if (existing) {
            store.itemsMap.set(iKey, {
              ...existing,
              status: row.status,
              done_at: row.done_at,
            })
          }
        }
        commitStateImmediate()
        setNowMs(Date.now())
      } catch (err) {
        if (isSessionExpiredError(err)) {
          onSessionExpiredRef.current?.()
          return
        }
        setErrorMessage(err?.message || UNAUTHORIZED_UPDATE_MESSAGE)
        refreshFromServer()
      } finally {
        setPendingBillKeys((prev) => {
          const next = new Set(prev)
          next.delete(bill.billKey)
          return next
        })
      }
    },
    [pendingBillKeys, commitStateImmediate, refreshFromServer]
  )

  const advanceBillNext = useCallback(
    (bill) => runBillMutation(bill, advanceTransactionItemsNext),
    [runBillMutation]
  )

  const completeBill = useCallback(
    (bill) => runBillMutation(bill, completeTransactionItemsDirectly),
    [runBillMutation]
  )

  return {
    businessDate,
    storeTimeZone,
    nowMs,
    bills,
    events,
    eventDurations,
    stats,
    uniqueStoreCount,
    loading,
    errorMessage,
    rlsWarning,
    connectionStatus,
    pendingItemKeys,
    pendingBillKeys,
    isConfigured: isRepositoryConfigured,
    repositoryModeLabel: REPOSITORY_MODE_LABEL,
    toggleItemVerification,
    advanceItemNext,
    completeItem,
    undoItemCompletion,
    setItemStatus,
    advanceBillNext,
    completeBill,
  }
}
