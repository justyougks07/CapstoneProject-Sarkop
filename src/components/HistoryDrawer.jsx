import { formatOrderTime } from '../utils/dateTime.js'
import { formatQuantity } from '../utils/kdsLogic.js'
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

export default function HistoryDrawer({ isOpen, onClose, completedBills, nowMs }) {
  if (!isOpen) return null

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
              return (
                <article key={bill.billKey} className="expo-history-card">
                  <div className="expo-history-card__top">
                    <div>
                      <span className="expo-history-card__num">
                        #{bill.receiptNumber}
                      </span>
                      <div className="expo-ticket__meta-row">
                        {bill.tableNote && (
                          <span className="expo-channel-pill">
                            MEJA {bill.tableNote}
                          </span>
                        )}
                        <span>Masuk {formatOrderTime(bill.occurredAt)}</span>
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
                </article>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
