import { useEffect, useMemo, useRef, useState } from 'react'
import {
  buildQueuePayloads,
  requestQueueEstimates,
} from '../services/etaClient.js'
import { STATUS_DALAM_PROSES } from '../utils/kdsLogic.js'

const DEFAULT_REFRESH_MS = 30000

function computeQueueSignature(bills = []) {
  return bills
    .filter((bill) => bill?.status === STATUS_DALAM_PROSES)
    .map((bill) => {
      const itemSig = (bill.items || [])
        .filter((i) => i.netQuantity > 0 && i.status !== 'cancelled')
        .map((i) => `${i.line_number}:${i.status}:${i.netQuantity}`)
        .join(',')
      return `${bill.billKey}|${bill.occurredAt}|${itemSig}`
    })
    .sort()
    .join(';')
}

/**
 * Mengambil estimasi antrean dapur secara batch per store lewat POST /predict-queue
 * (ml-service v0.5.0). Otomatis diperbarui saat daftar/status bill berubah dan
 * secara berkala setiap 30 detik.
 */
export function useEtaEstimates(
  bills = [],
  { events = [], batching = null, refreshIntervalMs = DEFAULT_REFRESH_MS } = {}
) {
  const [estimates, setEstimates] = useState(() => new Map())
  const [tick, setTick] = useState(0)
  const latestRef = useRef({ bills, events, batching })

  useEffect(() => {
    latestRef.current = { bills, events, batching }
  }, [bills, events, batching])

  const signature = useMemo(() => computeQueueSignature(bills), [bills])

  useEffect(() => {
    if (!signature || !refreshIntervalMs || refreshIntervalMs <= 0) {
      return undefined
    }
    const id = setInterval(() => {
      setTick((t) => t + 1)
    }, refreshIntervalMs)
    return () => clearInterval(id)
  }, [signature, refreshIntervalMs])

  useEffect(() => {
    let cancelled = false

    const { bills: curBills, events: curEvents, batching: curBatching } =
      latestRef.current
    const payloads = buildQueuePayloads(curBills, {
      nowMs: Date.now(),
      events: curEvents,
      batching: curBatching,
    })

    if (payloads.length === 0) {
      return undefined
    }

    Promise.allSettled(
      payloads.map((payload) => requestQueueEstimates(payload))
    ).then((results) => {
      if (cancelled) return
      const merged = new Map()
      for (const res of results) {
        if (res.status === 'fulfilled' && res.value instanceof Map) {
          for (const [k, v] of res.value.entries()) {
            merged.set(k, v)
          }
        }
      }
      setEstimates((prev) => {
        for (const [k, nextEst] of merged.entries()) {
          const prevEst = prev.get(k)
          if (
            prevEst &&
            prevEst.queueStatus === 'cooking' &&
            nextEst.queueStatus === 'cooking' &&
            Number.isFinite(prevEst.targetMinutes) &&
            Number.isFinite(nextEst.targetMinutes)
          ) {
            // Jangkar target saat bill sudah dimasak agar floor handover ML
            // tidak mendorong deadline mundur ketika pesanan mulai terlambat.
            const targetMinutes = Math.min(
              prevEst.targetMinutes,
              nextEst.targetMinutes
            )
            const targetMin = Math.min(prevEst.targetMin, nextEst.targetMin)
            const targetMax = Math.max(
              targetMin,
              Math.min(prevEst.targetMax, nextEst.targetMax)
            )
            merged.set(k, { ...nextEst, targetMinutes, targetMin, targetMax })
          }
        }
        return merged
      })
    })

    return () => {
      cancelled = true
    }
  }, [signature, tick])

  return signature ? estimates : new Map()
}
