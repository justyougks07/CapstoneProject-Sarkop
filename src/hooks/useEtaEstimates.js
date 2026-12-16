import { useEffect, useRef, useState } from 'react'
import { requestEtaEstimate, buildEtaPayload } from '../services/etaClient.js'
import { STATUS_DALAM_PROSES } from '../utils/kdsLogic.js'

const MAX_CONCURRENT_REQUESTS = 3

export function useEtaEstimates(bills) {
  const [estimates, setEstimates] = useState(() => new Map())
  const cacheRef = useRef(new Map())
  const queuedKeysRef = useRef(new Set())
  const queueRef = useRef([])
  const activeRequestsRef = useRef(0)

  useEffect(() => {
    for (const bill of bills) {
      if (
        bill.status !== STATUS_DALAM_PROSES ||
        cacheRef.current.has(bill.billKey) ||
        queuedKeysRef.current.has(bill.billKey)
      ) {
        continue
      }

      queuedKeysRef.current.add(bill.billKey)
      try {
        queueRef.current.push({
          billKey: bill.billKey,
          payload: buildEtaPayload(bill, bills),
        })
      } catch {
        cacheRef.current.set(bill.billKey, null)
        queuedKeysRef.current.delete(bill.billKey)
        console.warn('Estimasi waktu tidak tersedia.')
      }
    }

    const startQueuedRequests = () => {
      while (
        activeRequestsRef.current < MAX_CONCURRENT_REQUESTS &&
        queueRef.current.length > 0
      ) {
        const job = queueRef.current.shift()
        activeRequestsRef.current += 1

        requestEtaEstimate(job.payload)
          .then((estimate) => {
            cacheRef.current.set(job.billKey, estimate)
          })
          .catch(() => {
            cacheRef.current.set(job.billKey, null)
            console.warn('Estimasi waktu tidak tersedia.')
          })
          .finally(() => {
            activeRequestsRef.current -= 1
            queuedKeysRef.current.delete(job.billKey)
            setEstimates(new Map(cacheRef.current))
            startQueuedRequests()
          })
      }
    }

    startQueuedRequests()
  }, [bills])

  return estimates
}
