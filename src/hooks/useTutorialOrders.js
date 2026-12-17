import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildBills,
  computeBatchUnitTransition,
  computeBillStats,
  computeEventDurations,
  computeNextUnitTransition,
  deriveVerifiedMap,
  getItemKey,
  getNextItemStatus,
  resolvePreviousUnitStatus,
} from '../utils/kdsLogic.js'
import {
  createNextTutorialOrder,
  createTutorialDataset,
  TUTORIAL_STEPS,
} from '../utils/tutorialDummy.js'

/**
 * State sandbox lokal untuk Mode Tutorial KDS bertahap (guided walkthrough).
 * Menggunakan engine replay event yang sama persis dengan KDS live,
 * tanpa mengirim 1 pun request ke Supabase.
 */
export function useTutorialOrders({ active, storeTimeZone }) {
  const [dataset, setDataset] = useState(() =>
    createTutorialDataset({ storeTimeZone })
  )
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [currentStepIndex, setCurrentStepIndex] = useState(0)
  const [dismissedCoach, setDismissedCoach] = useState(false)
  const eventIdRef = useRef(dataset.nextEventId)
  const receiptSeqRef = useRef(dataset.nextReceiptNumber)

  const totalSteps = TUTORIAL_STEPS.length
  const isFinished = currentStepIndex >= totalSteps

  const advanceIfMatchingStep = useCallback((actionIds) => {
    const allowed = Array.isArray(actionIds) ? actionIds : [actionIds]
    setCurrentStepIndex((prev) => {
      const current = TUTORIAL_STEPS[prev]
      if (!current || !allowed.includes(current.id)) return prev
      return prev + 1
    })
  }, [])

  const prevStep = useCallback(() => {
    setCurrentStepIndex((prev) => Math.max(0, prev - 1))
  }, [])

  const skipStep = useCallback(() => {
    setCurrentStepIndex((prev) => Math.min(TUTORIAL_STEPS.length, prev + 1))
  }, [])

  const dismissFreePlay = useCallback(() => {
    setDismissedCoach(true)
  }, [])

  const resetTutorial = useCallback(() => {
    const freshNow = Date.now()
    const fresh = createTutorialDataset({ nowMs: freshNow, storeTimeZone })
    eventIdRef.current = fresh.nextEventId
    receiptSeqRef.current = fresh.nextReceiptNumber
    setDataset(fresh)
    setNowMs(freshNow)
    setCurrentStepIndex(0)
    setDismissedCoach(false)
  }, [storeTimeZone])

  const verifiedMap = useMemo(
    () => deriveVerifiedMap(dataset.items),
    [dataset.items]
  )

  const bills = useMemo(
    () =>
      buildBills({
        transactions: dataset.transactions,
        items: dataset.items,
        events: dataset.events,
        verifiedMap,
        nowMs,
      }),
    [dataset.transactions, dataset.items, dataset.events, verifiedMap, nowMs]
  )

  const hasActiveCountdown = useMemo(
    () => active && bills.some((b) => b.isCountingDown),
    [active, bills]
  )

  useEffect(() => {
    if (!hasActiveCountdown) return undefined
    const id = setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => clearInterval(id)
  }, [hasActiveCountdown])

  const stats = useMemo(() => computeBillStats(bills), [bills])
  const eventDurations = useMemo(
    () => computeEventDurations(dataset.events),
    [dataset.events]
  )

  const applySingleUnitMove = useCallback((item, fromStatus, toStatus) => {
    if (!item || !toStatus || fromStatus === toStatus) return
    const currentUnits =
      Array.isArray(item.unitStatuses) && item.unitStatuses.length > 0
        ? item.unitStatuses
        : [item.status || 'pending']
    const { nextAggregateStatus } = computeNextUnitTransition(
      currentUnits,
      fromStatus,
      toStatus
    )
    const nowIso = new Date().toISOString()
    const nextId = eventIdRef.current++
    const nextDoneAt = nextAggregateStatus === 'done' ? nowIso : null
    const targetKey = getItemKey(
      item.store_id,
      item.transaction_code,
      item.line_number
    )

    setDataset((prev) => ({
      ...prev,
      events: [
        ...prev.events,
        {
          id: nextId,
          store_id: item.store_id,
          transaction_code: item.transaction_code,
          line_number: Number(item.line_number),
          from_status: fromStatus,
          to_status: toStatus,
          changed_at: nowIso,
        },
      ],
      items: prev.items.map((row) =>
        getItemKey(row.store_id, row.transaction_code, row.line_number) ===
        targetKey
          ? { ...row, status: nextAggregateStatus, done_at: nextDoneAt }
          : row
      ),
    }))
    setNowMs(Date.now())
  }, [])

  const advanceItemUnitNext = useCallback(
    (_bill, group) => {
      const targetItem = group?.targetItem
      if (!targetItem) return
      const fromStatus = group.status || 'pending'
      if (fromStatus === 'done') {
        const prevStage = resolvePreviousUnitStatus(
          fromStatus,
          targetItem.itemEvents
        )
        if (!prevStage) return
        applySingleUnitMove(targetItem, fromStatus, prevStage)
        advanceIfMatchingStep('swipe_undo')
        return
      }
      const nextStatus = getNextItemStatus(fromStatus)
      if (!nextStatus) return
      applySingleUnitMove(targetItem, fromStatus, nextStatus)
      advanceIfMatchingStep('click_advance')
    },
    [applySingleUnitMove, advanceIfMatchingStep]
  )

  const completeItemUnit = useCallback(
    (_bill, group) => {
      const targetItem = group?.targetItem
      if (!targetItem) return
      const fromStatus = group.status || 'pending'
      if (fromStatus === 'done') return
      applySingleUnitMove(targetItem, fromStatus, 'done')
      advanceIfMatchingStep('swipe_done')
    },
    [applySingleUnitMove, advanceIfMatchingStep]
  )

  const undoItemUnitCompletion = useCallback(
    (_bill, group) => {
      const targetItem = group?.targetItem
      if (!targetItem) return
      const fromStatus = group.status || 'pending'
      const prevStage = resolvePreviousUnitStatus(
        fromStatus,
        targetItem.itemEvents
      )
      if (!prevStage) return
      applySingleUnitMove(targetItem, fromStatus, prevStage)
      advanceIfMatchingStep('swipe_undo')
    },
    [applySingleUnitMove, advanceIfMatchingStep]
  )

  const setGroupUnitsStatus = useCallback(
    (_bill, group, toStatus, { batchAll = false } = {}) => {
      if (!group || !toStatus) return
      const fromStatus = group.status || 'pending'
      if (fromStatus === toStatus) return

      const sourceItems =
        Array.isArray(group.sourceItems) && group.sourceItems.length > 0
          ? group.sourceItems
          : group.targetItem
            ? [group.targetItem]
            : []
      if (sourceItems.length === 0) return

      const nowIso = new Date().toISOString()
      const newEvents = []
      const itemUpdates = new Map()
      let remaining = batchAll ? Number.POSITIVE_INFINITY : 1

      for (const item of sourceItems) {
        if (remaining <= 0) break
        const units =
          Array.isArray(item.unitStatuses) && item.unitStatuses.length > 0
            ? item.unitStatuses
            : [item.status || 'pending']
        const { transitions, nextAggregateStatus } = computeBatchUnitTransition(
          units,
          fromStatus,
          toStatus,
          remaining
        )
        if (transitions.length === 0) continue
        remaining -= transitions.length

        for (const tr of transitions) {
          newEvents.push({
            id: eventIdRef.current++,
            store_id: item.store_id,
            transaction_code: item.transaction_code,
            line_number: Number(item.line_number),
            from_status: tr.fromStatus,
            to_status: tr.toStatus,
            changed_at: nowIso,
          })
        }
        itemUpdates.set(
          getItemKey(item.store_id, item.transaction_code, item.line_number),
          {
            status: nextAggregateStatus,
            done_at: nextAggregateStatus === 'done' ? nowIso : null,
          }
        )
      }

      if (newEvents.length === 0) return

      setDataset((prev) => ({
        ...prev,
        events: [...prev.events, ...newEvents],
        items: prev.items.map((row) => {
          const patch = itemUpdates.get(
            getItemKey(row.store_id, row.transaction_code, row.line_number)
          )
          return patch ? { ...row, ...patch } : row
        }),
      }))
      setNowMs(Date.now())
      advanceIfMatchingStep('hold_menu')
    },
    [advanceIfMatchingStep]
  )

  const completeBillWithEvents = useCallback(
    (bill) => {
      if (!bill) return
      const nowIso = new Date().toISOString()
      const newEvents = []
      const itemUpdates = new Map()

      for (const item of bill.items || []) {
        const units =
          Array.isArray(item.unitStatuses) && item.unitStatuses.length > 0
            ? item.unitStatuses
            : [item.status || 'pending']
        const transitions = units
          .filter((st) => st !== 'done' && st !== 'cancelled')
          .map((st) => ({ fromStatus: st, toStatus: 'done' }))
        if (transitions.length === 0) continue

        for (const tr of transitions) {
          newEvents.push({
            id: eventIdRef.current++,
            store_id: item.store_id,
            transaction_code: item.transaction_code,
            line_number: Number(item.line_number),
            from_status: tr.fromStatus,
            to_status: tr.toStatus,
            changed_at: nowIso,
          })
        }
        itemUpdates.set(
          getItemKey(item.store_id, item.transaction_code, item.line_number),
          { status: 'done', done_at: nowIso }
        )
      }

      if (newEvents.length === 0) return

      setDataset((prev) => ({
        ...prev,
        events: [...prev.events, ...newEvents],
        items: prev.items.map((row) => {
          const patch = itemUpdates.get(
            getItemKey(row.store_id, row.transaction_code, row.line_number)
          )
          return patch ? { ...row, ...patch } : row
        }),
      }))
      setNowMs(Date.now())
      advanceIfMatchingStep(['hold_menu', 'swipe_bill'])
    },
    [advanceIfMatchingStep]
  )

  const spawnDummyOrder = useCallback(() => {
    const freshNow = Date.now()
    const receiptNumber = receiptSeqRef.current++
    const { transaction, items } = createNextTutorialOrder({
      receiptNumber,
      nowMs: freshNow,
      storeTimeZone,
    })
    setDataset((prev) => ({
      ...prev,
      transactions: [...prev.transactions, transaction],
      items: [...prev.items, ...items],
    }))
    setNowMs(freshNow)
    advanceIfMatchingStep('spawn_order')
    return transaction
  }, [storeTimeZone, advanceIfMatchingStep])

  return {
    bills,
    events: dataset.events,
    eventDurations,
    stats,
    currentStepIndex,
    totalSteps,
    isFinished,
    dismissedCoach,
    prevStep,
    skipStep,
    dismissFreePlay,
    resetTutorial,
    spawnDummyOrder,
    advanceItemUnitNext,
    completeItemUnit,
    undoItemUnitCompletion,
    setGroupUnitsStatus,
    completeBillWithEvents,
  }
}
