import { memo, useEffect, useRef, useState } from 'react'
import { useLiveClock } from '../hooks/useLiveClock.js'
import { formatCountdown, formatOrderTime } from '../utils/dateTime.js'
import {
  FINALIZATION_COUNTDOWN_SECONDS,
  formatQuantity,
  getNextItemStatus,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import {
  formatElapsedSla,
  getElapsedSeconds,
  getSlaTier,
  SLA_TARGET_SECONDS,
} from '../utils/sla.js'

const SWIPE_COMPLETE_THRESHOLD_PX = 120
const ITEM_SWIPE_THRESHOLD_PX = 90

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

  return {
    swipeOffset,
    snappingBack,
    showRightBg: swipeDirection === 'right' && (swipeOffset > 2 || snappingBack),
    showLeftBg: swipeDirection === 'left' && (swipeOffset < -2 || snappingBack),
    suppressNextClickRef,
    handlePointerDown,
  }
}

const SwipeableItemRow = memo(function SwipeableItemRow({
  bill,
  item,
  isCompleted,
  isPending,
  isItemHighlighted,
  onToggleItem,
  onAdvanceItemNext,
  onCompleteItem,
  onUndoCompleteItem,
}) {
  const clickDisabled = isCompleted || isPending
  const allowRight = !clickDisabled && !item.isVerified
  const allowLeft = !isPending && item.isVerified
  const canSwipeItem = allowRight || allowLeft
  const categoryLabel =
    typeof item.category === 'string' && item.category.trim().length > 0
      ? item.category.trim()
      : null
  const itemStatus = item.status || 'pending'
  const nextStage = getNextItemStatus(itemStatus)

  const {
    swipeOffset,
    snappingBack,
    showRightBg,
    showLeftBg,
    suppressNextClickRef,
    handlePointerDown,
  } = useHorizontalSwipe({
    allowRight,
    allowLeft,
    thresholdPx: ITEM_SWIPE_THRESHOLD_PX,
    onSwipeRight: () => {
      if (onCompleteItem) {
        onCompleteItem(bill, item)
      } else {
        onToggleItem(bill, item)
      }
    },
    onSwipeLeft: () => {
      if (onUndoCompleteItem) {
        onUndoCompleteItem(bill, item)
      } else {
        onToggleItem(bill, item)
      }
    },
  })

  // Klik baris item: naik 1 tahap jika belum done; batalkan done (done -> ready) saat countdown
  const handleRowActivate = () => {
    if (clickDisabled) return
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    if (item.isVerified) {
      onToggleItem(bill, item)
    } else if (onAdvanceItemNext && nextStage) {
      onAdvanceItemNext(bill, item)
    } else {
      onToggleItem(bill, item)
    }
  }

  const handleKeyDown = (e) => {
    if (clickDisabled) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handleRowActivate()
    }
  }

  return (
    <li className="expo-item-entry">
      <div
        data-item-swipe={canSwipeItem ? 'true' : undefined}
        className="expo-item-swipe-wrap"
        style={{ touchAction: 'pan-y' }}
        onPointerDown={(e) =>
          handlePointerDown(e, (ev) =>
            Boolean(ev.target?.closest?.('button, a, input, [data-drag-handle]'))
          )
        }
      >
        {showRightBg && (
          <div className="expo-item-swipe-bg" aria-hidden="true">
            <CheckIcon />
            <span>Selesai</span>
          </div>
        )}

        {showLeftBg && (
          <div
            className="expo-item-swipe-bg expo-item-swipe-bg--undo"
            aria-hidden="true"
          >
            <span>Batal Selesai</span>
            <UndoIcon />
          </div>
        )}

        <div
          role="button"
          tabIndex={clickDisabled ? -1 : 0}
          aria-disabled={clickDisabled && !allowLeft}
          className={`expo-item-row ${
            item.isVerified ? 'expo-item-row--checked' : ''
          } ${isCompleted && !allowLeft ? 'expo-item-row--locked' : ''} ${
            snappingBack ? 'expo-item-row--snapping' : ''
          }`}
          style={{
            transform:
              swipeOffset !== 0 ? `translateX(${swipeOffset}px)` : 'translateX(0px)',
          }}
          onClick={handleRowActivate}
          onKeyDown={handleKeyDown}
        >
          <span className="expo-item-row__qty">
            {formatQuantity(item.netQuantity)}×
          </span>

          <span className="expo-item-row__main">
            <span
              className={`expo-item-row__name ${
                isItemHighlighted ? 'expo-item-row__name--highlighted' : ''
              }`}
            >
              {item.item_name}
            </span>
            {categoryLabel && (
              <span className="expo-item-row__cat">{categoryLabel}</span>
            )}
          </span>
        </div>
      </div>
    </li>
  )
})

const BillPaceBar = memo(function BillPaceBar({ bill, isCompleted }) {
  const liveNowMs = useLiveClock(!isCompleted)
  const elapsedSeconds = getElapsedSeconds(bill, liveNowMs)
  const slaTier = getSlaTier(elapsedSeconds, isCompleted)
  const paceRatio = isCompleted
    ? 1
    : Math.min(1, elapsedSeconds / SLA_TARGET_SECONDS)

  return (
    <div className="expo-ticket__pace" aria-hidden="true">
      <div
        className={`expo-ticket__pace-fill expo-ticket__pace-fill--${slaTier}`}
        style={{ transform: `scaleX(${paceRatio})` }}
      />
    </div>
  )
})

const BillSlaPill = memo(function BillSlaPill({ bill, isCompleted }) {
  const liveNowMs = useLiveClock(!isCompleted)
  const elapsedSeconds = getElapsedSeconds(bill, liveNowMs)
  const slaTier = getSlaTier(elapsedSeconds, isCompleted)

  return (
    <div
      className={`expo-sla-pill expo-sla-pill--${slaTier}`}
      title={
        isCompleted
          ? 'Durasi penyelesaian pesanan'
          : 'Durasi berjalan sejak pesanan masuk'
      }
    >
      {slaTier === 'late' && !isCompleted && (
        <span className="expo-sla-pill__pulse" aria-hidden="true" />
      )}
      <span>{formatElapsedSla(elapsedSeconds)}</span>
    </div>
  )
})

const BillCard = memo(function BillCard({
  bill,
  storeTimeZone,
  showStoreTag,
  pendingItemKeys,
  isBillPending = false,
  onToggleItem,
  onAdvanceItemNext,
  onCompleteItem,
  onUndoCompleteItem,
  onCompleteBill,
  showReorderHandle = true,
  isDragged = false,
  highlightedItemName = null,
  isHighlighted = false,
  isDimmed = false,
}) {
  const isCompleted = bill.status === STATUS_SELESAI
  const shortStore = bill.storeId ? String(bill.storeId).slice(0, 6) : ''
  const countdownRatio = bill.isCountingDown
    ? Math.max(
        0,
        Math.min(1, bill.remainingSeconds / FINALIZATION_COUNTDOWN_SECONDS)
      )
    : 0

  // Gesture swipe ke kanan pada kartu (di luar baris item) untuk menyelesaikan seluruh pesanan
  const {
    swipeOffset,
    snappingBack,
    showRightBg: showSwipeBg,
    handlePointerDown: handleCardPointerDown,
  } = useHorizontalSwipe({
    allowRight: !isCompleted && !isBillPending && !isDragged,
    allowLeft: false,
    thresholdPx: SWIPE_COMPLETE_THRESHOLD_PX,
    onSwipeRight: () => onCompleteBill?.(bill),
  })

  return (
    <div
      data-bill-key={bill.billKey}
      className={`expo-ticket-wrap ${isDragged ? 'expo-ticket-wrap--dragging' : ''}`}
      style={{ touchAction: 'pan-y' }}
      onPointerDown={(e) =>
        handleCardPointerDown(e, (ev) =>
          Boolean(
            ev.target?.closest?.(
              'button, a, input, [data-drag-handle], [data-item-swipe="true"]'
            )
          )
        )
      }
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
        <BillPaceBar bill={bill} isCompleted={isCompleted} />

        <div className="expo-ticket__head">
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
              <BillSlaPill bill={bill} isCompleted={isCompleted} />
              <span className="expo-ticket__ratio">
                {bill.verifiedCount}/{bill.totalItems} item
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
          {bill.items.map((item) => {
            const isPending = pendingItemKeys.has(item.itemKey) || isBillPending
            const isItemHighlighted =
              Boolean(highlightedItemName) &&
              item.item_name === highlightedItemName

            return (
              <SwipeableItemRow
                key={item.itemKey}
                bill={bill}
                item={item}
                isCompleted={isCompleted}
                isPending={isPending}
                isItemHighlighted={isItemHighlighted}
                onToggleItem={onToggleItem}
                onAdvanceItemNext={onAdvanceItemNext}
                onCompleteItem={onCompleteItem}
                onUndoCompleteItem={onUndoCompleteItem}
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
                  Tersisa {bill.totalItems - bill.verifiedCount} item belum selesai
                </span>
                <span>{bill.progressPercent}%</span>
              </div>
              <div
                className="expo-footer-pending__track"
                role="progressbar"
                aria-valuenow={bill.verifiedCount}
                aria-valuemin={0}
                aria-valuemax={bill.totalItems}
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
