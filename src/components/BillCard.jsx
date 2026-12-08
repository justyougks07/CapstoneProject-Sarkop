import { formatCountdown, formatOrderTime } from '../utils/dateTime.js'
import { formatQuantity, STATUS_SELESAI } from '../utils/kdsLogic.js'

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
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
  showStoreTag,
  pendingItemKeys,
  onToggleItem,
}) {
  const isCompleted = bill.status === STATUS_SELESAI
  const shortStore = bill.storeId ? String(bill.storeId).slice(0, 6) : ''

  return (
    <article
      className={`bill-card ${isCompleted ? 'bill-card--completed' : ''}`}
      aria-label={`Bill #${bill.receiptNumber}`}
    >
      <div className="bill-card__header">
        <div>
          <h2 className="bill-card__receipt">Bill #{bill.receiptNumber}</h2>
          <div className="bill-card__meta">
            <span>Masuk {formatOrderTime(bill.occurredAt)}</span>
            <span aria-hidden="true">•</span>
            <span>Kode {bill.transactionCode}</span>
            {bill.tableNote && (
              <>
                <span aria-hidden="true">•</span>
                <span className="bill-card__table-badge">
                  Meja {bill.tableNote}
                </span>
              </>
            )}
            {showStoreTag && (
              <>
                <span aria-hidden="true">•</span>
                <span>Store {shortStore}</span>
              </>
            )}
          </div>
        </div>

        <span
          className={`bill-status-badge ${
            isCompleted
              ? 'bill-status-badge--done'
              : 'bill-status-badge--process'
          }`}
        >
          {bill.status}
        </span>
      </div>

      <ul className="bill-items" aria-label="Daftar item pesanan">
        {bill.items.map((item) => {
          const isPending = pendingItemKeys.has(item.itemKey)
          const disabled = isCompleted || isPending

          return (
            <li key={item.itemKey} className="bill-item">
              <button
                type="button"
                role="checkbox"
                aria-checked={item.isVerified}
                disabled={disabled}
                className={`bill-item__row ${
                  item.isVerified ? 'bill-item__row--checked' : ''
                } ${isCompleted ? 'bill-item__row--locked' : ''}`}
                onClick={() => onToggleItem(bill, item)}
              >
                <span
                  className={`bill-item__checkbox ${
                    item.isVerified ? 'bill-item__checkbox--checked' : ''
                  }`}
                  aria-hidden="true"
                >
                  {item.isVerified && <CheckIcon />}
                </span>

                <span className="bill-item__name">{item.item_name}</span>

                <span className="bill-item__qty">
                  {formatQuantity(item.netQuantity)}x
                </span>
              </button>
            </li>
          )
        })}
      </ul>

      <div className="bill-progress">
        <div className="bill-progress__text">
          <span>Progres Verifikasi Checker</span>
          <strong>
            {bill.verifiedCount} / {bill.totalItems} item
          </strong>
        </div>
        <div
          className="bill-progress__track"
          role="progressbar"
          aria-valuenow={bill.verifiedCount}
          aria-valuemin={0}
          aria-valuemax={bill.totalItems}
        >
          <div
            className={`bill-progress__fill ${
              bill.allVerified ? 'bill-progress__fill--full' : ''
            }`}
            style={{ width: `${bill.progressPercent}%` }}
          />
        </div>
      </div>

      <div className="bill-card__footer">
        {isCompleted ? (
          <div className="bill-panel bill-panel--completed" role="status">
            <div className="bill-panel__title">Pesanan Selesai</div>
            <p className="bill-panel__desc">
              Verifikasi checker lengkap — pesanan siap diserahkan ke pelanggan.
            </p>
          </div>
        ) : bill.isCountingDown ? (
          <div className="bill-panel bill-panel--countdown" role="timer">
            <div>
              <div className="bill-panel__title">
                Finalisasi Otomatis ke Selesai
              </div>
              <p className="bill-panel__desc">
                Semua item terverifikasi. Batal centang item bila ada koreksi.
              </p>
            </div>
            <div className="bill-panel__timer">
              {formatCountdown(bill.remainingSeconds)}
            </div>
          </div>
        ) : (
          <p className="bill-footer-hint">
            Tersisa {bill.totalItems - bill.verifiedCount} item belum
            diverifikasi checker.
          </p>
        )}
      </div>
    </article>
  )
}
