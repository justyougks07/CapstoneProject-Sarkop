import { memo, useEffect, useRef, useState } from 'react'
import { useLiveClock } from '../hooks/useLiveClock.js'
import { formatCountdown, formatOrderTime } from '../utils/dateTime.js'
import {
  FINALIZATION_COUNTDOWN_SECONDS,
  formatQuantity,
  getNextItemStatus,
  ITEM_STATUS_LABELS,
  resolvePreviousUnitStatus,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import { resolveMlBillTiming } from '../utils/customerEstimate.js'
import {
  formatElapsedSla,
  getElapsedSeconds,
  getSlaTier,
  SLA_TARGET_SECONDS,
} from '../utils/sla.js'

const SWIPE_COMPLETE_THRESHOLD_PX = 90
const ITEM_SWIPE_THRESHOLD_PX = 90
const ITEM_HOLD_DURATION_MS = 450
const ITEM_HOLD_MOVE_TOLERANCE_PX = 8

function formatTableLabel(tableNumber) {
  if (!tableNumber) return null
  const text = String(tableNumber).trim()
  if (!text) return null
  return /^(meja\b|take\s*away\b)/i.test(text) ? text : `Meja ${text}`
}

function formatGuestLabel(customerName, tableNumber) {
  const parts = [
    customerName ? String(customerName).trim() : null,
    formatTableLabel(tableNumber),
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' - ') : null
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="4 10.5 8 14.5 16 6.5" />
    </svg>
  )
}

function UndoIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11" />
    </svg>
  )
}

function GripVerticalIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="9" cy="5" r="1" />
      <circle cx="9" cy="12" r="1" />
      <circle cx="9" cy="19" r="1" />
      <circle cx="15" cy="5" r="1" />
      <circle cx="15" cy="12" r="1" />
      <circle cx="15" cy="19" r="1" />
    </svg>
  )
}

/**
 * Hook gesture swipe horizontal (kanan dan/atau kiri) untuk kartu bill maupun baris item menu.
 * Mencegah text-selection browser selama pointer diseret.
 */
function useHorizontalSwipe({
  allowRight = false,
  allowLeft = false,
  thresholdPx,
  onSwipeRight,
  onSwipeLeft,
}) {
  const [swipeActive, setSwipeActive] = useState(false)
  const [swipeOffset, setSwipeOffset] = useState(0)
  const [swipeDirection, setSwipeDirection] = useState(null)
  const [snappingBack, setSnappingBack] = useState(false)
  const trackRef = useRef(null)
  const snapTimerRef = useRef(null)
  const suppressNextClickRef = useRef(false)
  const rightCallbackRef = useRef(onSwipeRight)
  const leftCallbackRef = useRef(onSwipeLeft)

  useEffect(() => {
    rightCallbackRef.current = onSwipeRight
    leftCallbackRef.current = onSwipeLeft
  }, [onSwipeRight, onSwipeLeft])

  useEffect(() => {
    return () => {
      if (snapTimerRef.current) clearTimeout(snapTimerRef.current)
      document.body.classList.remove('expo-no-select')
    }
  }, [])

  useEffect(() => {
    if (!swipeActive) return undefined

    const handleMove = (e) => {
      const track = trackRef.current
      if (!track || e.pointerId !== track.pointerId) return

      const dx = e.clientX - track.startX
      const dy = e.clientY - track.startY

      if (track.direction === null) {
        if (Math.abs(dx) <= 6 && Math.abs(dy) <= 6) return
        suppressNextClickRef.current = true
        // Jika gerakan dominan vertikal atau arah horizontal tidak diizinkan, batalkan swipe
        const isVertical = Math.abs(dy) >= Math.abs(dx)
        const dir = dx > 0 ? 'right' : 'left'
        const allowed = dir === 'right' ? allowRight : allowLeft
        if (isVertical || !allowed) {
          trackRef.current = null
          setSwipeActive(false)
          setSwipeOffset(0)
          setSwipeDirection(null)
          document.body.classList.remove('expo-no-select')
          return
        }
        track.direction = dir
        setSwipeDirection(dir)
        window.getSelection?.()?.removeAllRanges?.()
      }

      if (track.direction === 'right') {
        const clamped = Math.max(0, dx)
        track.latestOffset = clamped
        setSwipeOffset(clamped)
      } else if (track.direction === 'left') {
        const clamped = Math.min(0, dx)
        track.latestOffset = clamped
        setSwipeOffset(clamped)
      }
    }

    const handleFinish = (e) => {
      const track = trackRef.current
      if (!track) return
      if (e?.pointerId != null && e.pointerId !== track.pointerId) return

      const finalOffset = track.latestOffset || 0
      const dir = track.direction
      trackRef.current = null
      setSwipeActive(false)
      document.body.classList.remove('expo-no-select')

      if (dir) {
        suppressNextClickRef.current = true
        setTimeout(() => {
          suppressNextClickRef.current = false
        }, 60)
      }

      if (dir === 'right' && finalOffset >= thresholdPx) {
        setSnappingBack(false)
        setSwipeOffset(0)
        setSwipeDirection(null)
        rightCallbackRef.current?.()
      } else if (dir === 'left' && finalOffset <= -thresholdPx) {
        setSnappingBack(false)
        setSwipeOffset(0)
        setSwipeDirection(null)
        leftCallbackRef.current?.()
      } else if (Math.abs(finalOffset) > 0) {
        setSnappingBack(true)
        setSwipeOffset(0)
        if (snapTimerRef.current) clearTimeout(snapTimerRef.current)
        snapTimerRef.current = setTimeout(() => {
          setSnappingBack(false)
          setSwipeDirection(null)
        }, 220)
      } else {
        setSwipeOffset(0)
        setSwipeDirection(null)
      }
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleFinish)
    window.addEventListener('pointercancel', handleFinish)
    window.addEventListener('blur', handleFinish)

    return () => {
      document.body.classList.remove('expo-no-select')
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleFinish)
      window.removeEventListener('pointercancel', handleFinish)
      window.removeEventListener('blur', handleFinish)
    }
  }, [swipeActive, allowRight, allowLeft, thresholdPx])

  const handlePointerDown = (e, shouldIgnoreTarget) => {
    if (!allowRight && !allowLeft) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (shouldIgnoreTarget?.(e)) return

    window.getSelection?.()?.removeAllRanges?.()
    document.body.classList.add('expo-no-select')

    if (snapTimerRef.current) {
      clearTimeout(snapTimerRef.current)
      snapTimerRef.current = null
    }
    suppressNextClickRef.current = false
    setSnappingBack(false)
    setSwipeDirection(null)
    trackRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      direction: null,
      latestOffset: 0,
    }
    setSwipeOffset(0)
    setSwipeActive(true)
  }

  const cancelSwipe = () => {
    trackRef.current = null
    setSwipeActive(false)
    setSwipeOffset(0)
    setSwipeDirection(null)
    setSnappingBack(false)
    document.body.classList.remove('expo-no-select')
  }

  return {
    swipeOffset,
    snappingBack,
    showRightBg: swipeDirection === 'right' && (swipeOffset > 2 || snappingBack),
    showLeftBg: swipeDirection === 'left' && (swipeOffset < -2 || snappingBack),
    suppressNextClickRef,
    handlePointerDown,
    cancelSwipe,
  }
}

const SwipeableItemRow = memo(function SwipeableItemRow({
  bill,
  group,
  isCompleted,
  isPending,
  isItemHighlighted,
  itemClickMode = 'step',
  onAdvanceItemUnitNext,
  onCompleteItemUnit,
  onUndoItemUnitCompletion,
  onHoldItemGroup,
}) {
  const itemStatus = group.status || 'pending'
  const statusLabel = ITEM_STATUS_LABELS[itemStatus] || 'Antrean'
  const nextStage = getNextItemStatus(itemStatus)
  const nextLabel = nextStage ? ITEM_STATUS_LABELS[nextStage] : null
  const prevStage = resolvePreviousUnitStatus(
    itemStatus,
    group.targetItem?.itemEvents
  )
  const prevLabel = prevStage ? ITEM_STATUS_LABELS[prevStage] : null
  const clickDisabled = isCompleted || isPending
  const allowRight = !clickDisabled && !group.isVerified
  const allowLeft = !isPending && Boolean(prevStage) && (!isCompleted || group.isVerified)
  const canSwipeItem = allowRight || allowLeft
  const canHoldItem = !isPending && Boolean(onHoldItemGroup)
  const categoryLabel =
    typeof group.category === 'string' && group.category.trim().length > 0
      ? group.category.trim()
      : null
  const isMultiUnit = (group.unitCount || 1) > 1

  const [isHolding, setIsHolding] = useState(false)
  const holdTimerRef = useRef(null)
  const holdOriginRef = useRef(null)
  const holdFiredRef = useRef(false)

  const {
    swipeOffset,
    snappingBack,
    showRightBg,
    showLeftBg,
    suppressNextClickRef,
    handlePointerDown,
    cancelSwipe,
  } = useHorizontalSwipe({
    allowRight,
    allowLeft,
    thresholdPx: ITEM_SWIPE_THRESHOLD_PX,
    onSwipeRight: () => {
      onCompleteItemUnit?.(bill, group)
    },
    onSwipeLeft: () => {
      onUndoItemUnitCompletion?.(bill, group)
    },
  })

  const clearHoldTracking = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    holdOriginRef.current = null
    setIsHolding(false)
  }

  useEffect(() => {
    return () => {
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current)
      }
    }
  }, [])

  const handleRowPointerDown = (e) => {
    const ignored = Boolean(
      e.target?.closest?.('button, a, input, [data-drag-handle]')
    )
    if (ignored) return

    handlePointerDown(e, () => false)

    if (!canHoldItem) return
    if (e.pointerType === 'mouse' && e.button !== 0) return

    clearHoldTracking()
    holdFiredRef.current = false
    holdOriginRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
    }
    setIsHolding(true)

    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null
      holdOriginRef.current = null
      holdFiredRef.current = true
      suppressNextClickRef.current = true
      setIsHolding(false)
      cancelSwipe()
      onHoldItemGroup?.(bill, group)
    }, ITEM_HOLD_DURATION_MS)
  }

  const handleRowPointerMove = (e) => {
    const origin = holdOriginRef.current
    if (!origin || e.pointerId !== origin.pointerId) return
    const dx = e.clientX - origin.startX
    const dy = e.clientY - origin.startY
    if (Math.hypot(dx, dy) > ITEM_HOLD_MOVE_TOLERANCE_PX) {
      clearHoldTracking()
    }
  }

  const handleRowPointerEnd = (e) => {
    const origin = holdOriginRef.current
    if (origin && (e?.pointerId == null || e.pointerId === origin.pointerId)) {
      clearHoldTracking()
    }
    if (holdFiredRef.current) {
      setTimeout(() => {
        holdFiredRef.current = false
        suppressNextClickRef.current = false
      }, 80)
    }
  }

  const handleContextMenu = (e) => {
    if (!canHoldItem) return
    e.preventDefault()
    clearHoldTracking()
    cancelSwipe()
    onHoldItemGroup?.(bill, group)
  }

  // Klik baris item: sesuai mode personalisasi ("step" bertahap atau "instant" langsung selesai)
  const isInstantMode = itemClickMode === 'instant'
  const handleRowActivate = () => {
    if (clickDisabled) return
    if (holdFiredRef.current || suppressNextClickRef.current) {
      holdFiredRef.current = false
      suppressNextClickRef.current = false
      return
    }
    if (isInstantMode) {
      if (group.isVerified) {
        onUndoItemUnitCompletion?.(bill, group)
      } else {
        onCompleteItemUnit?.(bill, group)
      }
      return
    }
    onAdvanceItemUnitNext?.(bill, group)
  }

  const handleKeyDown = (e) => {
    if (clickDisabled) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handleRowActivate()
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      if (canHoldItem) {
        e.preventDefault()
        onHoldItemGroup?.(bill, group)
      }
    }
  }

  const rowTitle = group.isVerified
    ? isMultiUnit
      ? `Klik/geser kiri: 1 item ← ${prevLabel || 'tahap sebelumnya'} · Tahan (hold) untuk menu batch`
      : `Klik/geser kiri: kembali ke ${prevLabel || 'tahap sebelumnya'} · Tahan (hold) untuk aksi lain`
    : isInstantMode
      ? isMultiUnit
        ? `Klik/geser kanan: langsung Selesai 1×${prevLabel ? ` · Geser kiri: 1 item ← ${prevLabel}` : ''} · Tahan (hold): menu batch`
        : `Klik/geser kanan: langsung Selesai${prevLabel ? ` · Geser kiri: kembali ke ${prevLabel}` : ''} · Tahan (hold): lompat status`
      : nextLabel
        ? isMultiUnit
          ? `Klik: 1 item → ${nextLabel} · Geser kanan: Selesai 1×${prevLabel ? ` · Geser kiri: 1 item ← ${prevLabel}` : ''} · Tahan (hold): menu batch`
          : `Klik: lanjut ke ${nextLabel} · Geser kanan: Selesai${prevLabel ? ` · Geser kiri: kembali ke ${prevLabel}` : ''} · Tahan (hold): lompat status`
        : undefined

  return (
    <li className="expo-item-entry">
      <div
        data-item-swipe={canSwipeItem ? 'true' : undefined}
        data-tutorial-item-bill={bill.transactionCode}
        data-tutorial-item-code={group.item_code || ''}
        data-tutorial-item-status={itemStatus}
        className="expo-item-swipe-wrap"
        style={{ touchAction: 'pan-y' }}
        onPointerDown={handleRowPointerDown}
        onPointerMove={handleRowPointerMove}
        onPointerUp={handleRowPointerEnd}
        onPointerCancel={handleRowPointerEnd}
        onPointerLeave={handleRowPointerEnd}
        onContextMenu={handleContextMenu}
      >
        {showRightBg && (
          <div className="expo-item-swipe-bg" aria-hidden="true">
            <CheckIcon />
            <span>{isMultiUnit ? 'Selesai 1×' : 'Selesai'}</span>
          </div>
        )}

        {showLeftBg && (
          <div
            className="expo-item-swipe-bg expo-item-swipe-bg--undo"
            aria-hidden="true"
          >
            <span>
              {isMultiUnit
                ? `1× ← ${prevLabel || 'Mundur'}`
                : `Kembali ke ${prevLabel || 'Sebelumnya'}`}
            </span>
            <UndoIcon />
          </div>
        )}

        <div
          role="button"
          tabIndex={clickDisabled ? -1 : 0}
          aria-disabled={clickDisabled && !allowLeft}
          title={rowTitle}
          className={`expo-item-row expo-item-row--status-${itemStatus} ${
            group.isVerified ? 'expo-item-row--checked' : ''
          } ${isCompleted && !allowLeft ? 'expo-item-row--locked' : ''} ${
            snappingBack ? 'expo-item-row--snapping' : ''
          } ${isHolding ? 'expo-item-row--holding' : ''}`}
          style={{
            transform:
              swipeOffset !== 0 ? `translateX(${swipeOffset}px)` : 'translateX(0px)',
          }}
          onClick={handleRowActivate}
          onKeyDown={handleKeyDown}
        >
          <span className="expo-item-row__qty">
            {formatQuantity(group.qty)}×
          </span>

          <span className="expo-item-row__main">
            <span
              className={`expo-item-row__name ${
                isItemHighlighted ? 'expo-item-row__name--highlighted' : ''
              }`}
            >
              {group.item_name}
            </span>
            {categoryLabel && (
              <span className="expo-item-row__cat">{categoryLabel}</span>
            )}
          </span>

          <span
            className={`expo-item-status expo-item-status--${itemStatus}`}
          >
            {statusLabel}
          </span>
        </div>
      </div>
    </li>
  )
})

function computeKdsCountdown(bill, liveNowMs, mlEstimate) {
  const elapsedSeconds = getElapsedSeconds(bill, liveNowMs)
  const timing = resolveMlBillTiming(mlEstimate, elapsedSeconds)

  if (timing) {
    return {
      totalSeconds: timing.targetSeconds,
      remainingSeconds: timing.remainingSeconds,
      isMl: true,
    }
  }

  return {
    totalSeconds: SLA_TARGET_SECONDS,
    remainingSeconds: SLA_TARGET_SECONDS - elapsedSeconds,
    isMl: false,
  }
}

function resolveCountdownTier(remainingSeconds) {
  if (remainingSeconds < 0) return 'late'
  if (remainingSeconds <= 180) return 'warn'
  return 'safe'
}

const BillPaceBar = memo(function BillPaceBar({
  bill,
  isCompleted,
  mlEstimate = null,
}) {
  const liveNowMs = useLiveClock(!isCompleted)
  const elapsedSeconds = getElapsedSeconds(bill, liveNowMs)
  const { totalSeconds, remainingSeconds } = computeKdsCountdown(
    bill,
    liveNowMs,
    mlEstimate
  )
  const slaTier = isCompleted
    ? getSlaTier(elapsedSeconds, true)
    : resolveCountdownTier(remainingSeconds)
  const paceRatio = isCompleted
    ? 1
    : remainingSeconds < 0
      ? 1
      : Math.max(0, Math.min(1, 1 - remainingSeconds / totalSeconds))

  return (
    <div className="expo-ticket__pace" aria-hidden="true">
      <div
        className={`expo-ticket__pace-fill expo-ticket__pace-fill--${slaTier}`}
        style={{ transform: `scaleX(${paceRatio})` }}
      />
    </div>
  )
})

const BillSlaPill = memo(function BillSlaPill({
  bill,
  isCompleted,
  mlEstimate = null,
}) {
  const liveNowMs = useLiveClock(!isCompleted)
  const elapsedSeconds = getElapsedSeconds(bill, liveNowMs)

  if (isCompleted) {
    const doneTier = getSlaTier(elapsedSeconds, true)
    return (
      <div
        className={`expo-sla-pill expo-sla-pill--${doneTier}`}
        title="Durasi penyelesaian pesanan"
      >
        <span>{formatElapsedSla(elapsedSeconds)}</span>
      </div>
    )
  }

  const { remainingSeconds, isMl } = computeKdsCountdown(
    bill,
    liveNowMs,
    mlEstimate
  )
  const isOverdue = remainingSeconds < 0
  const pillTier = resolveCountdownTier(remainingSeconds)
  const pillText = isOverdue
    ? `+${formatElapsedSla(Math.abs(remainingSeconds))}`
    : formatElapsedSla(remainingSeconds)
  const pillTitle = isOverdue
    ? `Melewati estimasi ${isMl ? 'ML' : 'target'} (+${formatElapsedSla(Math.abs(remainingSeconds))})`
    : `Hitung mundur estimasi ${isMl ? 'ML' : 'target'} (${formatElapsedSla(remainingSeconds)} tersisa)`

  return (
    <div
      className={`expo-sla-pill expo-sla-pill--${pillTier}`}
      title={pillTitle}
    >
      {isOverdue && (
        <span className="expo-sla-pill__pulse" aria-hidden="true" />
      )}
      <span>{pillText}</span>
    </div>
  )
})

const BillCard = memo(function BillCard({
  bill,
  mlEstimate = null,
  storeTimeZone,
  showStoreTag,
  pendingItemKeys,
  isBillPending = false,
  itemClickMode = 'step',
  onAdvanceItemUnitNext,
  onCompleteItemUnit,
  onUndoItemUnitCompletion,
  onHoldItemGroup,
  onCompleteBill,
  showReorderHandle = true,
  isDragged = false,
  highlightedItemName = null,
  isHighlighted = false,
  isDimmed = false,
}) {
  const isCompleted = bill.status === STATUS_SELESAI
  const shortStore = bill.storeId ? String(bill.storeId).slice(0, 6) : ''
  const guestLabel = formatGuestLabel(bill.customerName, bill.tableNumber)
  const displayGroups =
    Array.isArray(bill.displayGroups) && bill.displayGroups.length > 0
      ? bill.displayGroups
      : []
  const totalUnits = bill.totalUnits ?? bill.totalItems
  const doneUnits = bill.doneUnits ?? bill.verifiedCount
  const remainingUnits = Math.max(0, totalUnits - doneUnits)
  const countdownRatio = bill.isCountingDown
    ? Math.max(
        0,
        Math.min(1, bill.remainingSeconds / FINALIZATION_COUNTDOWN_SECONDS)
      )
    : 0
  const canSwipeCloseBill =
    !isCompleted &&
    !bill.allVerified &&
    !isBillPending &&
    !isDragged &&
    Boolean(onCompleteBill)

  // Gesture swipe ke kanan khusus pada header atas kartu untuk menyelesaikan seluruh bill
  const {
    swipeOffset,
    snappingBack,
    showRightBg: showSwipeBg,
    handlePointerDown: handleHeadPointerDown,
  } = useHorizontalSwipe({
    allowRight: canSwipeCloseBill,
    allowLeft: false,
    thresholdPx: SWIPE_COMPLETE_THRESHOLD_PX,
    onSwipeRight: () => onCompleteBill?.(bill),
  })

  return (
    <div
      data-bill-key={bill.billKey}
      className={`expo-ticket-wrap ${isDragged ? 'expo-ticket-wrap--dragging' : ''}`}
      style={{ touchAction: 'pan-y' }}
    >
      {showSwipeBg && (
        <div className="expo-swipe-bg" aria-hidden="true">
          <CheckIcon />
          <span>Selesai</span>
        </div>
      )}

      <article
        className={`expo-ticket ${
          isHighlighted ? 'expo-ticket--highlighted' : ''
        } ${isDimmed ? 'expo-ticket--dimmed' : ''} ${
          snappingBack ? 'expo-ticket--snapping' : ''
        }`}
        style={{
          transform:
            swipeOffset > 0 ? `translateX(${swipeOffset}px)` : 'translateX(0px)',
        }}
        aria-label={`Bill #${bill.receiptNumber}`}
      >
        <BillPaceBar
          bill={bill}
          isCompleted={isCompleted}
          mlEstimate={mlEstimate}
        />

        <div
          className="expo-ticket__head"
          data-tutorial-bill-head={bill.transactionCode}
          style={{ touchAction: 'pan-y' }}
          title={
            canSwipeCloseBill
              ? 'Geser kanan pada header untuk menyelesaikan seluruh bill'
              : undefined
          }
          onPointerDown={(e) =>
            handleHeadPointerDown(e, (ev) =>
              Boolean(ev.target?.closest?.('button, a, input, [data-drag-handle]'))
            )
          }
        >
          <div className="expo-ticket__id-col">
            <div className="expo-ticket__num-row">
              <h2 className="expo-ticket__num">#{bill.receiptNumber}</h2>
              <span
                className={`expo-ticket__status-pill ${
                  isCompleted
                    ? 'expo-ticket__status-pill--done'
                    : 'expo-ticket__status-pill--process'
                }`}
              >
                {bill.status}
              </span>
            </div>

            {guestLabel && (
              <div className="expo-ticket__guest-row">
                <span className="expo-customer-name">{guestLabel}</span>
              </div>
            )}

            <div className="expo-ticket__meta-row">
              <span>{formatOrderTime(bill.occurredAt, storeTimeZone)}</span>
              <span aria-hidden="true">·</span>
              <span>{bill.transactionCode}</span>
              {showStoreTag && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>ST {shortStore}</span>
                </>
              )}
            </div>
          </div>

          <div className="expo-ticket__head-right">
            <div className="expo-ticket__sla-col">
              <BillSlaPill
                bill={bill}
                isCompleted={isCompleted}
                mlEstimate={mlEstimate}
              />
              <span className="expo-ticket__ratio">
                {doneUnits}/{totalUnits} item
              </span>
            </div>

            {showReorderHandle && (
              <button
                type="button"
                data-drag-handle="true"
                className="expo-drag-handle"
                style={{ touchAction: 'none' }}
                aria-label={`Geser untuk atur posisi bill #${bill.receiptNumber}`}
                title="Seret untuk atur urutan kartu"
                onPointerDown={(e) => {
                  e.stopPropagation()
                }}
              >
                <GripVerticalIcon />
              </button>
            )}
          </div>
        </div>

        <ul className="expo-items" aria-label="Daftar item pesanan">
          {displayGroups.map((group) => {
            const isPending =
              isBillPending ||
              (group.itemKeys || []).some((key) => pendingItemKeys.has(key))
            const isItemHighlighted =
              Boolean(highlightedItemName) &&
              group.item_name === highlightedItemName

            return (
              <SwipeableItemRow
                key={group.groupKey}
                bill={bill}
                group={group}
                isCompleted={isCompleted}
                isPending={isPending}
                isItemHighlighted={isItemHighlighted}
                itemClickMode={itemClickMode}
                onAdvanceItemUnitNext={onAdvanceItemUnitNext}
                onCompleteItemUnit={onCompleteItemUnit}
                onUndoItemUnitCompletion={onUndoItemUnitCompletion}
                onHoldItemGroup={onHoldItemGroup}
              />
            )
          })}
        </ul>

        <div className="expo-ticket__footer">
          {isCompleted ? (
            <div className="expo-footer-done" role="status">
              <CheckIcon />
              <div>
                <div className="expo-footer-done__title">Pesanan Selesai</div>
                <p className="expo-footer-done__sub">
                  Verifikasi checker lengkap — siap disajikan
                </p>
              </div>
            </div>
          ) : bill.isCountingDown ? (
            <div className="expo-footer-countdown" role="timer">
              <div>
                <div className="expo-footer-countdown__label">
                  Finalisasi Otomatis
                </div>
                <p className="expo-footer-countdown__sub">
                  Klik item bila ada koreksi status
                </p>
              </div>
              <div className="expo-footer-countdown__timer">
                {formatCountdown(bill.remainingSeconds)}
              </div>
              <div className="expo-footer-countdown__sweep" aria-hidden="true">
                <div
                  className="expo-footer-countdown__bar"
                  style={{ transform: `scaleX(${countdownRatio})` }}
                />
              </div>
            </div>
          ) : (
            <div className="expo-footer-pending">
              <div className="expo-footer-pending__row">
                <span>
                  Tersisa {remainingUnits} item belum selesai
                </span>
                <span>{bill.progressPercent}%</span>
              </div>
              <div
                className="expo-footer-pending__track"
                role="progressbar"
                aria-valuenow={doneUnits}
                aria-valuemin={0}
                aria-valuemax={totalUnits}
              >
                <div
                  className="expo-footer-pending__fill"
                  style={{ transform: `scaleX(${bill.progressPercent / 100})` }}
                />
              </div>
            </div>
          )}
        </div>
      </article>
    </div>
  )
})

export default BillCard
