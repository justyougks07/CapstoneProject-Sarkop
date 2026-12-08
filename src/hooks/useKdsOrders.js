import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildBills,
  computeBillStats,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import {
  DEFAULT_STORE_TIMEZONE,
  getTodayBusinessDate,
} from '../utils/dateTime.js'
import {
  fetchDailyOrders,
  isRepositoryConfigured,
  REPOSITORY_MODE_LABEL,
  subscribeToOrderChanges,
  unverifyOrderItem,
  verifyOrderItem,
} from '../services/kdsRepository.js'

const configuredStoreId = import.meta.env.VITE_STORE_ID?.trim() || null

export function useKdsOrders() {
  const [businessDate, setBusinessDate] = useState(() =>
    getTodayBusinessDate(new Date(), DEFAULT_STORE_TIMEZONE)
  )
  const [transactions, setTransactions] = useState([])
  const [items, setItems] = useState([])
  const [verifiedMap, setVerifiedMap] = useState(() => new Map())
  const [loading, setLoading] = useState(isRepositoryConfigured)
  const [errorMessage, setErrorMessage] = useState(null)
  const [connectionStatus, setConnectionStatus] = useState(
    isRepositoryConfigured ? 'CONNECTING' : 'UNCONFIGURED'
  )
  const [pendingItemKeys, setPendingItemKeys] = useState(() => new Set())
  const [nowMs, setNowMs] = useState(() => Date.now())

  const reloadTimerRef = useRef(null)

  const refreshFromServer = useCallback(async () => {
    if (!isRepositoryConfigured) return
    try {
      const result = await fetchDailyOrders({
        businessDate,
        storeId: configuredStoreId,
      })
      setTransactions(result.transactions)
      setItems(result.items)
      setVerifiedMap(result.verifiedMap)
      setErrorMessage(null)
    } catch (err) {
      setErrorMessage(err?.message || 'Gagal memuat data pesanan dari Supabase.')
    } finally {
      setLoading(false)
    }
  }, [businessDate])

  // Ambil snapshot awal saat mount atau saat pergantian hari bisnis
  useEffect(() => {
    if (!isRepositoryConfigured) return undefined
    let cancelled = false

    fetchDailyOrders({
      businessDate,
      storeId: configuredStoreId,
    })
      .then((result) => {
        if (cancelled) return
        setTransactions(result.transactions)
        setItems(result.items)
        setVerifiedMap(result.verifiedMap)
        setErrorMessage(null)
      })
      .catch((err) => {
        if (cancelled) return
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
  }, [businessDate])

  // Langganan WebSocket Supabase Realtime (postgres_changes) — tanpa polling!
  useEffect(() => {
    if (!isRepositoryConfigured) return undefined

    const scheduleReload = () => {
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current)
      }
      // Debounce tipis 120ms agar beberapa event sekaligus (mis. insert header + N items) cukup 1 refresh
      reloadTimerRef.current = setTimeout(() => {
        refreshFromServer()
      }, 120)
    }

    const unsubscribe = subscribeToOrderChanges({
      onChange: scheduleReload,
      onStatusChange: (status) => {
        setConnectionStatus(status)
      },
    })

    return () => {
      if (reloadTimerRef.current) {
        clearTimeout(reloadTimerRef.current)
      }
      unsubscribe()
    }
  }, [refreshFromServer])

  // Ticker 1 detik HANYA untuk memperbarui tampilan countdown (sumber waktu tetap timestamp DB)
  // sekaligus mendeteksi pergantian tanggal bisnis di tengah malam.
  useEffect(() => {
    const intervalId = setInterval(() => {
      const current = new Date()
      setNowMs(current.getTime())

      const today = getTodayBusinessDate(current, DEFAULT_STORE_TIMEZONE)
      setBusinessDate((prev) => (prev === today ? prev : today))
    }, 1000)

    return () => clearInterval(intervalId)
  }, [])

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

  const stats = useMemo(() => computeBillStats(bills), [bills])

  const uniqueStoreCount = useMemo(() => {
    const ids = new Set(bills.map((b) => b.storeId))
    return ids.size
  }, [bills])

  const toggleItemVerification = useCallback(
    async (bill, item) => {
      if (!isRepositoryConfigured) return
      // Kunci perubahan pada bill yang sudah Selesai (sesuai agent.md)
      if (bill.status === STATUS_SELESAI) return
      if (pendingItemKeys.has(item.itemKey)) return

      setPendingItemKeys((prev) => {
        const next = new Set(prev)
        next.add(item.itemKey)
        return next
      })
      setErrorMessage(null)

      try {
        if (item.isVerified) {
          await unverifyOrderItem(item)
          setVerifiedMap((prev) => {
            const next = new Map(prev)
            next.delete(item.itemKey)
            return next
          })
        } else {
          const savedTimestamp = await verifyOrderItem(item)
          setVerifiedMap((prev) => {
            const next = new Map(prev)
            next.set(item.itemKey, savedTimestamp)
            return next
          })
        }
        setNowMs(Date.now())
      } catch (err) {
        setErrorMessage(
          err?.message || 'Gagal memperbarui status verifikasi item.'
        )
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
    [pendingItemKeys, refreshFromServer]
  )

  return {
    businessDate,
    nowMs,
    bills,
    stats,
    uniqueStoreCount,
    loading,
    errorMessage,
    connectionStatus,
    pendingItemKeys,
    isConfigured: isRepositoryConfigured,
    repositoryModeLabel: REPOSITORY_MODE_LABEL,
    toggleItemVerification,
  }
}
