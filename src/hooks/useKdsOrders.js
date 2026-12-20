import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildBills,
  computeAggregateItemStatus,
  computeBatchUnitTransition,
  computeBillStats,
  computeEventDurations,
  computeNextUnitTransition,
  deriveVerifiedMap,
  getBillKey,
  getItemKey,
  getNextItemStatus,
  normalizeItemStage,
  resolvePreviousUnitStatus,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import {
  DEFAULT_STORE_TIMEZONE,
  getTodayBusinessDate,
  parseTimestampMs,
} from '../utils/dateTime.js'
import {
  advanceOrderItemNext,
  advanceTransactionItemsNext,
  completeOrderItemDirectly,
  completeTransactionItemsDirectly,
  fetchActiveStores,
  fetchStoreTimezone,
  fetchDailyOrders,
  isRepositoryConfigured,
  isSessionExpiredError,
  probeRealtimeReadAccess,
  REPOSITORY_MODE_LABEL,
  setOrderItemStatus,
  subscribeToOrderChanges,
  transitionItemsUnitsBatch,
  transitionItemUnitStatus,
  UNAUTHORIZED_UPDATE_MESSAGE,
  unverifyOrderItem,
  verifyOrderItem,
} from '../services/kdsRepository.js'

const ACTIVE_STORE_STORAGE_KEY = 'sarkop.kds.activeStoreId'
const PENDING_BUFFER_TTL_MS = 15000
const RENDER_BATCH_MS = 16

function normalizeBusinessDate(value) {
  return String(value || '').slice(0, 10)
}

function sameTimestamp(a, b) {
  if (!a && !b) return true
  if (!a || !b) return false
  const pa = parseTimestampMs(a)
  const pb = parseTimestampMs(b)
  return pa !== null && pb !== null ? pa === pb : String(a) === String(b)
}

function isIdenticalTx(a, b) {
  if (!a || !b) return false
  return (
    String(a.store_id) === String(b.store_id) &&
    String(a.transaction_code) === String(b.transaction_code) &&
    Number(a.receipt_number ?? 0) === Number(b.receipt_number ?? 0) &&
    normalizeBusinessDate(a.business_date) === normalizeBusinessDate(b.business_date) &&
    Number(a.business_hour ?? 0) === Number(b.business_hour ?? 0) &&
    sameTimestamp(a.occurred_at, b.occurred_at) &&
    Number(a.subtotal ?? 0) === Number(b.subtotal ?? 0) &&
    Number(a.grand_total ?? 0) === Number(b.grand_total ?? 0) &&
    String(a.payment_type || 'unknown') === String(b.payment_type || 'unknown') &&
    String(a.table_number ?? '') === String(b.table_number ?? '') &&
    String(a.customer_name ?? '') === String(b.customer_name ?? '')
  )
}

function isIdenticalItem(a, b) {
  if (!a || !b) return false
  return (
    String(a.store_id) === String(b.store_id) &&
    String(a.transaction_code) === String(b.transaction_code) &&
    Number(a.line_number) === Number(b.line_number) &&
    String(a.item_code || '') === String(b.item_code || '') &&
    String(a.item_name || '') === String(b.item_name || '') &&
    String(a.category || 'Uncategorized') === String(b.category || 'Uncategorized') &&
    Number(a.quantity ?? 0) === Number(b.quantity ?? 0) &&
    Number(a.returned_quantity ?? 0) === Number(b.returned_quantity ?? 0) &&
    Number(a.gross_sales ?? 0) === Number(b.gross_sales ?? 0) &&
    String(a.status || 'pending') === String(b.status || 'pending') &&
    sameTimestamp(a.done_at, b.done_at)
  )
}

function loadSavedStoreId() {
  try {
    return localStorage.getItem(ACTIVE_STORE_STORAGE_KEY) || null
  } catch {
    return null
  }
}

function saveStoreId(storeId) {
  try {
    if (storeId) {
      localStorage.setItem(ACTIVE_STORE_STORAGE_KEY, storeId)
    }
  } catch {
    // Abaikan kegagalan storage
  }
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

export function useKdsOrders({
  onSessionExpired,
  includeEvents = true,
  forcedStoreId = null,
} = {}) {
  const [stores, setStores] = useState([])
  const [activeStoreId, setActiveStoreId] = useState(null)
  const [storesLoaded, setStoresLoaded] = useState(!isRepositoryConfigured)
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

  const activeStore = useMemo(
    () => stores.find((s) => s.id === activeStoreId) || null,
    [stores, activeStoreId]
  )

  const activeStoreIdRef = useRef(activeStoreId)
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
    activeStoreIdRef.current = activeStoreId
  }, [activeStoreId])

  useEffect(() => {
    storeTimeZoneRef.current = storeTimeZone
  }, [storeTimeZone])

  useEffect(() => {
    businessDateRef.current = businessDate
  }, [businessDate])

  useEffect(() => {
    onSessionExpiredRef.current = onSessionExpired
  }, [onSessionExpired])

  const selectStore = useCallback(
    (nextStoreId) => {
      const target = stores.find((s) => s.id === nextStoreId)
      if (!target || target.id === activeStoreIdRef.current) return
      saveStoreId(target.id)
      const tz = target.time_zone || DEFAULT_STORE_TIMEZONE
      const today = getTodayBusinessDate(new Date(), tz)
      setActiveStoreId(target.id)
      setStoreTimeZone(tz)
      setBusinessDate(today)
      setLoading(true)
    },
    [stores]
  )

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
    const targetStoreId = activeStoreIdRef.current
    if (!isRepositoryConfigured || !targetStoreId) return
    try {
      const result = await fetchDailyOrders({
        businessDate: businessDateRef.current,
        storeId: targetStoreId,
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

  // Ambil daftar cabang aktif & zona waktu bawaan langsung dari tabel public.stores Supabase
  useEffect(() => {
    if (!isRepositoryConfigured) return undefined
    let cancelled = false

    // Store id dari URL (/customer/{storeId}): data pesanan diambil langsung untuk
    // store id tersebut (tanpa daftar cabang) dan tidak menimpa pilihan cabang KDS.
    if (forcedStoreId) {
      const lockedStoreId = String(forcedStoreId)
      fetchStoreTimezone(lockedStoreId).then((tz) => {
        if (cancelled) return
        const lockedTz = tz || DEFAULT_STORE_TIMEZONE
        setActiveStoreId(lockedStoreId)
        setStoreTimeZone(lockedTz)
        setBusinessDate(getTodayBusinessDate(new Date(), lockedTz))
        setStoresLoaded(true)
      })
      return () => {
        cancelled = true
      }
    }

    fetchActiveStores()
      .then((storeRows) => {
        if (cancelled) return
        setStores(storeRows)
        if (storeRows.length === 0) {
          setActiveStoreId(null)
          setStoresLoaded(true)
          setLoading(false)
          setErrorMessage(
            'Tidak ada cabang aktif yang dapat dibaca dari tabel stores. Periksa izin akun pada kds_authorized_users.'
          )
          return
        }

        const savedId = loadSavedStoreId()
        const picked =
          storeRows.find((s) => s.id === savedId) ||
          storeRows.find((s) => s.is_default) ||
          storeRows[0]

        saveStoreId(picked.id)
        const tz = picked.time_zone || DEFAULT_STORE_TIMEZONE
        const todayInStoreTz = getTodayBusinessDate(new Date(), tz)
        setActiveStoreId(picked.id)
        setStoreTimeZone(tz)
        setBusinessDate(todayInStoreTz)
        setStoresLoaded(true)
      })
      .catch((err) => {
        if (cancelled) return
        if (isSessionExpiredError(err)) {
          onSessionExpiredRef.current?.()
          return
        }
        setStoresLoaded(true)
        setLoading(false)
        setErrorMessage(
          err?.message || 'Gagal memuat daftar cabang dari Supabase.'
        )
      })

    return () => {
      cancelled = true
    }
  }, [forcedStoreId])

  // Ambil snapshot awal setelah cabang (store_id) & zona waktu dari Supabase siap
  useEffect(() => {
    if (!isRepositoryConfigured || !storesLoaded || !activeStoreId) {
      return undefined
    }
    let cancelled = false

    fetchDailyOrders({
      businessDate,
      storeId: activeStoreId,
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
  }, [activeStoreId, storesLoaded, businessDate, includeEvents, applySnapshotToState])

  // Langganan WebSocket Supabase Realtime (postgres_changes) terfilter ketat per activeStoreId
  useEffect(() => {
    if (!isRepositoryConfigured || !storesLoaded || !activeStoreId) {
      return undefined
    }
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

        const rowStoreId = oldRow.store_id ?? activeStoreId
        if (rowStoreId !== activeStoreId) return
        const bKey = getBillKey(rowStoreId, oldRow.transaction_code)
        if (store.transactionsMap.has(bKey)) {
          store.transactionsMap.delete(bKey)
          removeBillChildren(store, bKey)
          scheduleFlush()
        }
        return
      }

      const row = payload?.new
      if (!row?.store_id || !row?.transaction_code) return
      if (row.store_id !== activeStoreId) return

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

      // Skip payload 100% identik agar upsert berkala 3 detik dari worker POS tidak re-render sia-sia
      const existingTx = store.transactionsMap.get(bKey)
      if (existingTx && isIdenticalTx(row, existingTx)) {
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
        const rowStoreId = oldRow.store_id ?? activeStoreId
        if (rowStoreId !== activeStoreId) return

        const bKey = getBillKey(rowStoreId, oldRow.transaction_code)
        const iKey = getItemKey(
          rowStoreId,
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
      if (row.store_id !== activeStoreId) return

      const bKey = getBillKey(row.store_id, row.transaction_code)
      const iKey = getItemKey(
        row.store_id,
        row.transaction_code,
        Number(row.line_number)
      )

      if (store.transactionsMap.has(bKey)) {
        const existingItem = store.itemsMap.get(iKey)
        if (existingItem && isIdenticalItem(row, existingItem)) {
          return
        }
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
      if (row.store_id !== activeStoreId) return

      const idStr = String(row.id)
      const bKey = getBillKey(row.store_id, row.transaction_code)
      if (store.transactionsMap.has(bKey)) {
        if (store.eventsMap.has(idStr)) return
        store.eventsMap.set(idStr, row)
        scheduleFlush()
        return
      }

      const now = Date.now()
      purgeExpiredEntries(store.pendingEventsByTx, now)
      const existingList = store.pendingEventsByTx.get(bKey) || []
      const filtered = existingList.filter(
        (entry) => String(entry.row?.id) !== idStr
      )
      filtered.push({ row, expiresAt: now + PENDING_BUFFER_TTL_MS })
      store.pendingEventsByTx.set(bKey, filtered)
    }

    const unsubscribe = subscribeToOrderChanges({
      storeId: activeStoreId,
      includeEvents,
      onTransactionChange: handleTransactionChange,
      onItemChange: handleItemChange,
      onEventChange: handleEventChange,
      onStatusChange: (status) => {
        setConnectionStatus(status)
        if (status === 'ONLINE') {
          probeRealtimeReadAccess(activeStoreId, { includeEvents }).then(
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
  }, [activeStoreId, storesLoaded, includeEvents, scheduleFlush])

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
        events,
        verifiedMap,
        nowMs,
      }),
    [transactions, items, events, verifiedMap, nowMs]
  )

  const hasActiveCountdown = useMemo(
    () => bills.some((bill) => bill.isCountingDown),
    [bills]
  )

  // Ticker 1 detik HANYA aktif saat ada bill yang sedang dalam countdown finalisasi 10 detik.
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

  const runUnitGroupMutation = useCallback(
    async (bill, group, resolveTargetStatus, { allowWhenDone = false } = {}) => {
      if (!isRepositoryConfigured) return
      if (!allowWhenDone && bill.status === STATUS_SELESAI) return
      const item = group?.targetItem
      if (!item) return
      if (pendingItemKeys.has(item.itemKey)) return

      const fromStatus = normalizeItemStage(group.status)
      const toStatus = resolveTargetStatus(fromStatus)
      if (!toStatus || toStatus === fromStatus) return

      const unitStatuses =
        Array.isArray(item.unitStatuses) && item.unitStatuses.length > 0
          ? item.unitStatuses
          : [fromStatus]
      const { nextAggregateStatus } = computeNextUnitTransition(
        unitStatuses,
        fromStatus,
        toStatus
      )

      setPendingItemKeys((prev) => {
        const next = new Set(prev)
        next.add(item.itemKey)
        return next
      })
      setErrorMessage(null)

      try {
        const updated = await transitionItemUnitStatus({
          item,
          fromStatus,
          toStatus,
          nextAggregateStatus,
        })
        const store = stateRef.current
        if (updated.event?.id != null) {
          store.eventsMap.set(String(updated.event.id), updated.event)
        }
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

  const advanceItemUnitNext = useCallback(
    (bill, group) =>
      runUnitGroupMutation(
        bill,
        group,
        (fromStatus) =>
          fromStatus === 'done'
            ? resolvePreviousUnitStatus(
                fromStatus,
                group?.targetItem?.itemEvents
              )
            : getNextItemStatus(fromStatus),
        { allowWhenDone: group?.status === 'done' }
      ),
    [runUnitGroupMutation]
  )

  const completeItemUnit = useCallback(
    (bill, group) =>
      runUnitGroupMutation(bill, group, (fromStatus) =>
        fromStatus === 'done' || fromStatus === 'cancelled' ? null : 'done'
      ),
    [runUnitGroupMutation]
  )

  const undoItemUnitCompletion = useCallback(
    (bill, group) =>
      runUnitGroupMutation(
        bill,
        group,
        (fromStatus) =>
          resolvePreviousUnitStatus(fromStatus, group?.targetItem?.itemEvents),
        { allowWhenDone: true }
      ),
    [runUnitGroupMutation]
  )

  /**
   * Lompat langsung ke status tertentu untuk 1 unit atau seluruh unit dalam grup
   * (dipakai oleh menu Hold / Aksi Cepat pada baris item).
   */
  const setGroupUnitsStatus = useCallback(
    async (bill, group, toStatus, { batchAll = false } = {}) => {
      if (!isRepositoryConfigured || !bill || !group || !toStatus) return
      const fromStatus = normalizeItemStage(group.status)
      const targetStage = normalizeItemStage(toStatus)
      if (fromStatus === targetStage) return
      if (bill.status === STATUS_SELESAI && targetStage === 'done') return

      const sourceItems =
        Array.isArray(group.sourceItems) && group.sourceItems.length > 0
          ? group.sourceItems
          : group.targetItem
            ? [group.targetItem]
            : []
      if (sourceItems.length === 0) return

      const itemsToTouch = batchAll ? sourceItems : [sourceItems[0]]
      if (itemsToTouch.some((it) => pendingItemKeys.has(it.itemKey))) return

      const entries = []
      for (const it of itemsToTouch) {
        const unitStatuses =
          Array.isArray(it.unitStatuses) && it.unitStatuses.length > 0
            ? it.unitStatuses
            : [fromStatus]
        const { transitions, nextAggregateStatus } = computeBatchUnitTransition(
          unitStatuses,
          fromStatus,
          targetStage,
          batchAll ? Infinity : 1
        )
        if (transitions.length > 0) {
          entries.push({
            item: it,
            unitTransitions: transitions,
            nextAggregateStatus,
          })
        }
      }

      if (entries.length === 0) return
      const touchedKeys = entries.map((e) => e.item.itemKey)

      setPendingItemKeys((prev) => {
        const next = new Set(prev)
        for (const k of touchedKeys) next.add(k)
        return next
      })
      setErrorMessage(null)

      try {
        const { events: newEvents, updatedItems } =
          await transitionItemsUnitsBatch({
            storeId: bill.storeId,
            transactionCode: bill.transactionCode,
            entries,
          })
        const store = stateRef.current
        for (const ev of newEvents) {
          if (ev?.id != null) {
            store.eventsMap.set(String(ev.id), ev)
          }
        }
        for (const upd of updatedItems) {
          const existing = store.itemsMap.get(upd.itemKey)
          if (existing) {
            store.itemsMap.set(upd.itemKey, {
              ...existing,
              status: upd.status,
              done_at: upd.done_at,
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
        setPendingItemKeys((prev) => {
          const next = new Set(prev)
          for (const k of touchedKeys) next.delete(k)
          return next
        })
      }
    },
    [pendingItemKeys, commitStateImmediate, refreshFromServer]
  )

  /**
   * Menyelesaikan seluruh unit aktif dalam 1 bill (dengan mencatat event per unit
   * di pos_item_status_events agar replay & undo tetap akurat).
   */
  const completeBillWithEvents = useCallback(
    async (bill) => {
      if (!isRepositoryConfigured || !bill) return
      if (bill.status === STATUS_SELESAI) return
      if (pendingBillKeys.has(bill.billKey)) return

      const entries = []
      for (const item of bill.items || []) {
        const units =
          Array.isArray(item.unitStatuses) && item.unitStatuses.length > 0
            ? item.unitStatuses.map(normalizeItemStage)
            : [normalizeItemStage(item.status)]
        const transitions = []
        const nextUnits = units.map((u) => {
          if (u !== 'done' && u !== 'cancelled') {
            transitions.push({ fromStatus: u, toStatus: 'done' })
            return 'done'
          }
          return u
        })
        if (transitions.length > 0) {
          entries.push({
            item,
            unitTransitions: transitions,
            nextAggregateStatus: computeAggregateItemStatus(nextUnits),
          })
        }
      }

      if (entries.length === 0) return

      setPendingBillKeys((prev) => {
        const next = new Set(prev)
        next.add(bill.billKey)
        return next
      })
      setErrorMessage(null)

      try {
        const { events: newEvents, updatedItems } =
          await transitionItemsUnitsBatch({
            storeId: bill.storeId,
            transactionCode: bill.transactionCode,
            entries,
          })
        const store = stateRef.current
        for (const ev of newEvents) {
          if (ev?.id != null) {
            store.eventsMap.set(String(ev.id), ev)
          }
        }
        for (const upd of updatedItems) {
          const existing = store.itemsMap.get(upd.itemKey)
          if (existing) {
            store.itemsMap.set(upd.itemKey, {
              ...existing,
              status: upd.status,
              done_at: upd.done_at,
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

  return {
    stores,
    activeStore,
    activeStoreId,
    selectStore,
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
    advanceItemUnitNext,
    completeItemUnit,
    undoItemUnitCompletion,
    setGroupUnitsStatus,
    completeBillWithEvents,
  }
}
