import { formatCountdown, formatOrderTime } from '../utils/dateTime.js'
import {
  canTransitionItemStatus,
  FINALIZATION_COUNTDOWN_SECONDS,
  formatQuantity,
  getNextItemStatus,
  ITEM_STATUS_LABELS,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import {
  formatElapsedSla,
  getElapsedSeconds,
  getSlaTier,
  SLA_TARGET_SECONDS,
} from '../utils/sla.js'
import { SIM_STORE_ID } from '../utils/simOrders.js'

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

export default function BillCard({
  bill,
  nowMs,
  storeTimeZone,
  showStoreTag,
  pendingItemKeys,
  isBillPending = false,
  onToggleItem,
  onAdvanceItemNext,
  onSetItemStatus,
  onAdvanceBillNext,
  isHighlighted = false,
  isDimmed = false,
}) {
  const isCompleted = bill.status === STATUS_SELESAI
  const isSimulated = bill.storeId === SIM_STORE_ID
  const shortStore = bill.storeId ? String(bill.storeId).slice(0, 6) : ''
  const elapsedSeconds = getElapsedSeconds(bill, nowMs)
  const slaTier = getSlaTier(elapsedSeconds, isCompleted)
  const paceRatio = isCompleted
    ? 1
    : Math.min(1, elapsedSeconds / SLA_TARGET_SECONDS)
  const countdownRatio = bill.isCountingDown
    ? Math.max(
        0,
        Math.min(1, bill.remainingSeconds / FINALIZATION_COUNTDOWN_SECONDS)
      )
    : 0
  const hasNextItems =
    !isSimulated &&
    !isCompleted &&
    bill.items.some((item) => getNextItemStatus(item.status) !== null)

  return (
    <article
      className={`expo-ticket ${
        isHighlighted ? 'expo-ticket--highlighted' : ''
      } ${isDimmed ? 'expo-ticket--dimmed' : ''}`}
      aria-label={`Bill #${bill.receiptNumber}`}
    >
      <div className="expo-ticket__pace" aria-hidden="true">
        <div
          className={`expo-ticket__pace-fill expo-ticket__pace-fill--${slaTier}`}
          style={{ transform: `scaleX(${paceRatio})` }}
        />
      </div>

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

        <div className="expo-ticket__sla-col">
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
          <span className="expo-ticket__ratio">
            {bill.verifiedCount}/{bill.totalItems} item
          </span>
        </div>
      </div>

      <ul className="expo-items" aria-label="Daftar item pesanan">
        {bill.items.map((item) => {
          const isPending = pendingItemKeys.has(item.itemKey) || isBillPending
          const disabled = isCompleted || isPending
          const categoryLabel =
            typeof item.category === 'string' && item.category.trim().length > 0
              ? item.category.trim()
              : null
          const itemStatus = item.status || 'pending'
          const stageLabel =
            !isSimulated && item.status != null
              ? ITEM_STATUS_LABELS[itemStatus] || itemStatus
              : null
          const nextStage = !isSimulated ? getNextItemStatus(itemStatus) : null
          const canCancel =
            !isSimulated &&
            !isCompleted &&
            canTransitionItemStatus(itemStatus, 'cancelled')

          return (
            <li key={item.itemKey} className="expo-item-entry">
              <button
                type="button"
                role="checkbox"
                aria-checked={item.isVerified}
                disabled={disabled}
                className={`expo-item-row ${
                  item.isVerified ? 'expo-item-row--checked' : ''
                } ${isCompleted ? 'expo-item-row--locked' : ''}`}
                onClick={() => onToggleItem(bill, item)}
              >
                <span className="expo-item-row__qty">
                  {formatQuantity(item.netQuantity)}×
                </span>

                <span className="expo-item-row__main">
                  <span className="expo-item-row__name">{item.item_name}</span>
                  {(categoryLabel || stageLabel) && (
                    <span className="expo-item-row__meta">
                      {categoryLabel && (
                        <span className="expo-item-row__cat">
                          {categoryLabel}
                        </span>
                      )}
                      {stageLabel && (
                        <span
                          className={`expo-stage-pill expo-stage-pill--${itemStatus}`}
                        >
                          {stageLabel}
                        </span>
                      )}
                    </span>
                  )}
                </span>

                <span
                  className={`expo-checkbox ${
                    item.isVerified ? 'expo-checkbox--checked' : ''
                  }`}
                  aria-hidden="true"
                >
                  {item.isVerified && <CheckIcon />}
                </span>
              </button>

              {!isSimulated && !isCompleted && (nextStage || canCancel) && (
                <div className="expo-item-actions">
                  {nextStage && onAdvanceItemNext && (
                    <button
                      type="button"
                      className="expo-mini-btn expo-mini-btn--next"
                      disabled={isPending}
                      title={`Maju ke ${ITEM_STATUS_LABELS[nextStage] || nextStage}`}
                      onClick={() => onAdvanceItemNext(bill, item)}
                    >
                      → {ITEM_STATUS_LABELS[nextStage] || nextStage}
                    </button>
                  )}
                  {canCancel && onSetItemStatus && (
                    <button
                      type="button"
                      className="expo-mini-btn expo-mini-btn--danger"
                      disabled={isPending}
                      title="Batalkan item ini"
                      aria-label={`Batalkan ${item.item_name}`}
                      onClick={() => onSetItemStatus(bill, item, 'cancelled')}
                    >
                      Batal
                    </button>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>

      {!isSimulated && bill.cancelledItems?.length > 0 && (
        <div className="expo-cancelled-box">
          <span className="expo-cancelled-box__title">
            Item Dibatalkan ({bill.cancelledItems.length})
          </span>
          {bill.cancelledItems.map((cItem) => {
            const isPending = pendingItemKeys.has(cItem.itemKey) || isBillPending
            return (
              <div key={cItem.itemKey} className="expo-cancelled-box__row">
                <span>
                  {formatQuantity(cItem.netQuantity)}× {cItem.item_name}
                </span>
                {onSetItemStatus && (
                  <button
                    type="button"
                    className="expo-mini-btn"
                    disabled={isPending}
                    onClick={() => onSetItemStatus(bill, cItem, 'pending')}
                  >
                    Pulihkan
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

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
                Batal centang item bila ada koreksi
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
                Tersisa {bill.totalItems - bill.verifiedCount} item belum dicek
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
            {hasNextItems && onAdvanceBillNext && (
              <div className="expo-footer-bulk">
                <button
                  type="button"
                  className="expo-mini-btn expo-mini-btn--next"
                  disabled={isBillPending}
                  onClick={() => onAdvanceBillNext(bill)}
                >
                  {isBillPending ? 'Memproses...' : 'Maju 1 Tahap Semua'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  )
}
