import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildBills,
  STATUS_DALAM_PROSES,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import { createSimulatedOrder } from '../utils/simOrders.js'

const EMPTY_STATE = {
  sequence: 0,
  transactions: [],
  items: [],
  verifiedEntries: [],
}

function normalizeServerState(data) {
  return {
    sequence: Number(data?.sequence || 0),
    transactions: Array.isArray(data?.transactions) ? data.transactions : [],
    items: Array.isArray(data?.items) ? data.items : [],
    verifiedEntries: Array.isArray(data?.verifiedEntries)
      ? data.verifiedEntries
      : [],
  }
}

export function mergeLiveAndSimBills(liveBills, simBills) {
  if (!simBills || simBills.length === 0) return liveBills
  if (!liveBills || liveBills.length === 0) return simBills

  return [...liveBills, ...simBills].sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === STATUS_DALAM_PROSES ? -1 : 1
    }
    if (a.status === STATUS_DALAM_PROSES) {
      return a.occurredAtMs - b.occurredAtMs
    }
    return (
      (b.verificationCompletedAtMs ?? b.occurredAtMs) -
      (a.verificationCompletedAtMs ?? a.occurredAtMs)
    )
  })
}

export function useSimOrders(nowMs) {
  const [simState, setSimState] = useState(EMPTY_STATE)
  const localSeqRef = useRef(0)

  // Sinkronkan state simulasi lintas perangkat/tab lewat Vite dev-server SSE
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined

    let cancelled = false
    let source = null

    const applyPayload = (data) => {
      if (cancelled) return
      const normalized = normalizeServerState(data)
      localSeqRef.current = Math.max(localSeqRef.current, normalized.sequence)
      setSimState(normalized)
    }

    if (typeof EventSource !== 'undefined') {
      source = new EventSource('/__sim/events')
      source.onmessage = (event) => {
        try {
          applyPayload(JSON.parse(event.data))
        } catch {
          // Abaikan payload rusak
        }
      }
    } else {
      fetch('/__sim/state')
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data) applyPayload(data)
        })
        .catch(() => {})
    }

    return () => {
      cancelled = true
      if (source) {
        source.close()
      }
    }
  }, [])

  const verifiedMap = useMemo(
    () => new Map(simState.verifiedEntries),
    [simState.verifiedEntries]
  )

  const simBills = useMemo(
    () =>
      buildBills({
        transactions: simState.transactions,
        items: simState.items,
        verifiedMap,
        nowMs,
      }),
    [simState.transactions, simState.items, verifiedMap, nowMs]
  )

  const addSimulatedOrder = useCallback(async (businessDate) => {
    if (import.meta.env.DEV) {
      try {
        const res = await fetch('/__sim/add', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ businessDate }),
        })
        if (res.ok) {
          const data = await res.json()
          const normalized = normalizeServerState(data)
          localSeqRef.current = Math.max(
            localSeqRef.current,
            normalized.sequence
          )
          setSimState(normalized)
          return
        }
      } catch {
        // Fallback ke memori lokal bila dev middleware tidak aktif
      }
    }

    localSeqRef.current += 1
    const { transaction, items } = createSimulatedOrder(
      localSeqRef.current,
      businessDate
    )
    setSimState((prev) => ({
      ...prev,
      sequence: localSeqRef.current,
      transactions: [...prev.transactions, transaction],
      items: [...prev.items, ...items],
    }))
  }, [])

  const toggleSimulatedItem = useCallback(async (bill, item) => {
    if (bill.status === STATUS_SELESAI) return
    const nextVerify = !item.isVerified

    // Optimistic update agar UI langsung responsif
    setSimState((prev) => {
      const nextMap = new Map(prev.verifiedEntries)
      if (nextVerify) {
        nextMap.set(item.itemKey, new Date().toISOString())
      } else {
        nextMap.delete(item.itemKey)
      }
      return {
        ...prev,
        verifiedEntries: [...nextMap.entries()],
      }
    })

    if (import.meta.env.DEV) {
      try {
        const res = await fetch('/__sim/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemKey: item.itemKey,
            verify: nextVerify,
          }),
        })
        if (res.ok) {
          const data = await res.json()
          setSimState(normalizeServerState(data))
        }
      } catch {
        // State optimistik lokal tetap berlaku
      }
    }
  }, [])

  return {
    simBills,
    addSimulatedOrder,
    toggleSimulatedItem,
  }
}
