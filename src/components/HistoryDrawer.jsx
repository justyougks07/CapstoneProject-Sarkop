import { memo } from 'react'
import { useLiveClock } from '../hooks/useLiveClock.js'
import { formatOrderTime } from '../utils/dateTime.js'
import { formatQuantity, getBillKey, ITEM_STATUS_LABELS } from '../utils/kdsLogic.js'
import { formatElapsedSla, getElapsedSeconds } from '../utils/sla.js'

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

const HistoryDrawer = memo(function HistoryDrawer({
  isOpen,
  onClose,
  completedBills,
  storeTimeZone,
  events = [],
  eventDurations = new Map(),
}) {
  const nowMs = useLiveClock(isOpen)
  if (!isOpen) return null

  const eventsByBill = new Map()
  for (const ev of events) {
    const bKey = getBillKey(ev.store_id, ev.transaction_code)
    if (!eventsByBill.has(bKey)) eventsByBill.set(bKey, [])
    eventsByBill.get(bKey).push(ev)
  }

  return (
    <div
      className="expo-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Riwayat pesanan selesai"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="expo-drawer">
        <div className="expo-drawer__head">
          <div>
            <h2 className="expo-drawer__title">Riwayat Pesanan Selesai</h2>
            <p className="expo-drawer__sub">
              {completedBills.length} bill terverifikasi selesai
            </p>
          </div>

          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--icon"
            onClick={onClose}
            aria-label="Tutup panel riwayat"
            title="Tutup (Esc)"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="expo-drawer__body">
          {completedBills.length === 0 ? (
            <div className="expo-summary__empty">
              Belum ada pesanan yang berstatus Selesai hari ini
            </div>
          ) : (
            completedBills.map((bill) => {
              const durationSec = getElapsedSeconds(bill, nowMs)
              const billEvents = eventsByBill.get(bill.billKey) || []
              return (
                <article key={bill.billKey} className="expo-history-card">
                  <div className="expo-history-card__top">
                    <div>
                      <div className="expo-ticket__num-row">
                        <span className="expo-history-card__num">
                          #{bill.receiptNumber}
                        </span>
                        {bill.tableNumber && (
                          <span className="expo-table-badge">
                            {/^meja\b/i.test(bill.tableNumber)
                              ? bill.tableNumber
                              : `Meja ${bill.tableNumber}`}
                          </span>
                        )}
                      </div>
                      {bill.customerName && (
                        <div className="expo-ticket__guest-row">
                          <span className="expo-customer-name">
                            {bill.customerName}
                          </span>
                        </div>
                      )}
                      <div className="expo-ticket__meta-row">
                        <span>
                          Masuk {formatOrderTime(bill.occurredAt, storeTimeZone)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{bill.transactionCode}</span>
                      </div>
                    </div>
                    <span className="expo-history-card__dur">
                      {formatElapsedSla(durationSec)}
                    </span>
                  </div>

                  <ul className="expo-history-card__items">
                    {bill.items.map((item) => (
                      <li
                        key={item.itemKey}
                        className="expo-history-card__item"
                      >
                        <span>{item.item_name}</span>
                        <strong>{formatQuantity(item.netQuantity)}×</strong>
                      </li>
                    ))}
                  </ul>

                  {billEvents.length > 0 && (
                    <div className="expo-history-card__events">
                      {billEvents.slice(0, 5).map((ev) => {
                        const dur = eventDurations.get(String(ev.id))
                        return (
                          <div
                            key={ev.id}
                            className="expo-history-card__event"
                          >
                            <span>
                              #{Number(ev.line_number) + 1}:{' '}
                              {ITEM_STATUS_LABELS[ev.from_status] ||
                                ev.from_status}{' '}
                              →{' '}
                              {ITEM_STATUS_LABELS[ev.to_status] || ev.to_status}
                            </span>
                            <span>
                              {dur != null ? `${dur}d · ` : ''}
                              {formatOrderTime(ev.changed_at, storeTimeZone)}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </article>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
})

export default HistoryDrawer
