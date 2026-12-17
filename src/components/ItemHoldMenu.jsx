import { memo, useEffect, useState } from 'react'
import { formatOrderTime } from '../utils/dateTime.js'
import {
  formatQuantity,
  getNextItemStatus,
  ITEM_STATUS_LABELS,
  resolvePreviousUnitStatus,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'

const STAGE_OPTIONS = [
  { key: 'pending', label: ITEM_STATUS_LABELS.pending },
  { key: 'preparing', label: ITEM_STATUS_LABELS.preparing },
  { key: 'cooking', label: ITEM_STATUS_LABELS.cooking },
  { key: 'ready', label: ITEM_STATUS_LABELS.ready },
  { key: 'done', label: ITEM_STATUS_LABELS.done },
]

function CloseIcon() {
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
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  )
}

function formatTableLabel(tableNumber) {
  if (!tableNumber) return null
  const text = String(tableNumber).trim()
  if (!text) return null
  return /^meja\b/i.test(text) ? text : `Meja ${text}`
}

const ItemHoldMenu = memo(function ItemHoldMenu({
  bill,
  group,
  storeTimeZone,
  eventDurations = new Map(),
  onClose,
  onSetGroupStatus,
  onCompleteBill,
}) {
  const unitCount = group?.unitCount || 1
  const isMultiUnit = unitCount > 1
  const [batchAll, setBatchAll] = useState(isMultiUnit)
  const [confirmingBill, setConfirmingBill] = useState(false)
  const [showLog, setShowLog] = useState(false)

  useEffect(() => {
    const handleKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [onClose])

  if (!bill || !group) return null

  const currentStage = group.status || 'pending'
  const currentLabel = ITEM_STATUS_LABELS[currentStage] || 'Antrean'
  const nextStage = getNextItemStatus(currentStage)
  const nextLabel = nextStage ? ITEM_STATUS_LABELS[nextStage] : null
  const prevStage = resolvePreviousUnitStatus(
    currentStage,
    group.targetItem?.itemEvents
  )
  const prevLabel = prevStage ? ITEM_STATUS_LABELS[prevStage] : null
  const isBillDone = bill.status === STATUS_SELESAI
  const remainingBillUnits = Math.max(
    0,
    (bill.totalUnits ?? bill.totalItems) - (bill.doneUnits ?? bill.verifiedCount)
  )
  const tableLabel = formatTableLabel(bill.tableNumber)
  const scopeLabel = batchAll && isMultiUnit ? `Semua (${formatQuantity(group.qty)}×)` : '1×'

  const itemEvents = (group.targetItem?.itemEvents || [])
    .slice()
    .sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0))

  const handlePickStage = (toStage) => {
    if (toStage === currentStage) return
    onSetGroupStatus?.(bill, group, toStage, {
      batchAll: isMultiUnit ? batchAll : false,
    })
    onClose()
  }

  const handleBatchDone = () => {
    if (currentStage === 'done') return
    onSetGroupStatus?.(bill, group, 'done', { batchAll: true })
    onClose()
  }

  const handleBatchNext = () => {
    if (!nextStage) return
    onSetGroupStatus?.(bill, group, nextStage, { batchAll: true })
    onClose()
  }

  const handleUndo = () => {
    if (!prevStage) return
    onSetGroupStatus?.(bill, group, prevStage, {
      batchAll: isMultiUnit ? batchAll : false,
    })
    onClose()
  }

  const handleCompleteWholeBill = () => {
    if (!confirmingBill) {
      setConfirmingBill(true)
      return
    }
    onCompleteBill?.(bill)
    onClose()
  }

  return (
    <div
      className="expo-hold-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Aksi cepat untuk ${group.item_name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="expo-hold-sheet">
        <div className="expo-hold-sheet__head">
          <div className="expo-hold-sheet__title-col">
            <div className="expo-hold-sheet__eyebrow">
              <span>Bill #{bill.receiptNumber}</span>
              {tableLabel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{tableLabel}</span>
                </>
              )}
              {bill.customerName && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{bill.customerName}</span>
                </>
              )}
            </div>
            <h3 className="expo-hold-sheet__title">
              <span className="expo-item-row__qty">
                {formatQuantity(group.qty)}×
              </span>{' '}
              <span>{group.item_name}</span>
            </h3>
            <div className="expo-hold-sheet__cur">
              Status saat ini:{' '}
              <span
                className={`expo-item-status expo-item-status--${currentStage}`}
              >
                {currentLabel}
              </span>
            </div>
          </div>

          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--icon"
            onClick={onClose}
            aria-label="Tutup menu aksi cepat"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="expo-hold-sheet__body">
          {isMultiUnit && (
            <div className="expo-hold-section">
              <div className="expo-hold-section__label">Jumlah target</div>
              <div className="expo-hold-scope" role="group" aria-label="Pilih jumlah unit">
                <button
                  type="button"
                  className={`expo-hold-scope__btn ${
                    batchAll ? 'expo-hold-scope__btn--active' : ''
                  }`}
                  aria-pressed={batchAll}
                  onClick={() => setBatchAll(true)}
                >
                  Semua ({formatQuantity(group.qty)}×)
                </button>
                <button
                  type="button"
                  className={`expo-hold-scope__btn ${
                    !batchAll ? 'expo-hold-scope__btn--active' : ''
                  }`}
                  aria-pressed={!batchAll}
                  onClick={() => setBatchAll(false)}
                >
                  1 Item saja
                </button>
              </div>
            </div>
          )}

          <div className="expo-hold-section">
            <div className="expo-hold-section__label">Aksi Cepat</div>
            <div className="expo-hold-quick-grid">
              {currentStage !== 'done' && (
                <button
                  type="button"
                  className="expo-hold-action expo-hold-action--done"
                  onClick={handleBatchDone}
                >
                  <strong>
                    {isMultiUnit
                      ? `Selesai Batch (${formatQuantity(group.qty)}×)`
                      : 'Langsung Selesai'}
                  </strong>
                  <span>Tandai langsung ke Selesai</span>
                </button>
              )}

              {isMultiUnit && nextStage && nextStage !== 'done' && (
                <button
                  type="button"
                  className="expo-hold-action expo-hold-action--next"
                  onClick={handleBatchNext}
                >
                  <strong>
                    Naikkan Semua ({formatQuantity(group.qty)}× → {nextLabel})
                  </strong>
                  <span>Majukan 1 tahap serentak</span>
                </button>
              )}

              {prevStage && (
                <button
                  type="button"
                  className="expo-hold-action expo-hold-action--undo"
                  onClick={handleUndo}
                >
                  <strong>
                    Mundurkan {scopeLabel} → {prevLabel}
                  </strong>
                  <span>Kembalikan ke tahap sebelumnya</span>
                </button>
              )}
            </div>
          </div>

          <div className="expo-hold-section">
            <div className="expo-hold-section__label">
              Lompat Langsung ke Status ({scopeLabel})
            </div>
            <div className="expo-hold-stage-grid">
              {STAGE_OPTIONS.map((opt) => {
                const isCurrent = opt.key === currentStage
                const disabled =
                  isCurrent || (isBillDone && opt.key === 'done')
                return (
                  <button
                    key={opt.key}
                    type="button"
                    disabled={disabled}
                    className={`expo-hold-stage-btn expo-hold-stage-btn--${opt.key} ${
                      isCurrent ? 'expo-hold-stage-btn--current' : ''
                    }`}
                    onClick={() => handlePickStage(opt.key)}
                  >
                    <span>{opt.label}</span>
                    {isCurrent && (
                      <span className="expo-hold-stage-btn__tag">Aktif</span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="expo-hold-section expo-hold-section--footer">
            <div className="expo-hold-footer-actions">
              <button
                type="button"
                className="expo-tool-btn"
                onClick={() => setShowLog((prev) => !prev)}
                aria-expanded={showLog}
              >
                {showLog
                  ? 'Sembunyikan Riwayat'
                  : `Riwayat Item (${itemEvents.length})`}
              </button>

              {!isBillDone && remainingBillUnits > 0 && (
                <button
                  type="button"
                  className={`expo-tool-btn ${
                    confirmingBill ? 'expo-hold-bill-confirm' : ''
                  }`}
                  onClick={handleCompleteWholeBill}
                >
                  {confirmingBill
                    ? `Konfirmasi: Selesaikan Bill #${bill.receiptNumber}?`
                    : `Selesaikan Seluruh Bill (${remainingBillUnits}×)`}
                </button>
              )}
            </div>

            {showLog && (
              <div className="expo-hold-log">
                {itemEvents.length === 0 ? (
                  <div className="expo-hold-log__empty">
                    Belum ada perpindahan status untuk item ini.
                  </div>
                ) : (
                  itemEvents.slice(0, 10).map((ev) => {
                    const dur = eventDurations.get(String(ev.id))
                    return (
                      <div key={ev.id} className="expo-hold-log__row">
                        <span>
                          {ITEM_STATUS_LABELS[ev.from_status] || ev.from_status}{' '}
                          → {ITEM_STATUS_LABELS[ev.to_status] || ev.to_status}
                        </span>
                        <span>
                          {dur != null ? `${dur}d · ` : ''}
                          {formatOrderTime(ev.changed_at, storeTimeZone)}
                        </span>
                      </div>
                    )
                  })
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
})

export default ItemHoldMenu
