import { useMemo } from 'react'
import { useKdsOrders } from '../hooks/useKdsOrders.js'
import {
  STATUS_DALAM_PROSES,
  STATUS_SELESAI,
  formatQuantity,
} from '../utils/kdsLogic.js'
import { formatOrderTime } from '../utils/dateTime.js'
import { useEtaEstimates } from '../hooks/useEtaEstimates.js'

export default function CustomerDisplayPage() {
  const {
    businessDate,
    bills,
    loading,
    errorMessage,
    connectionStatus,
    isConfigured,
  } = useKdsOrders()
  const etaEstimates = useEtaEstimates(bills)

  const inProcessBills = useMemo(
    () => bills.filter((bill) => bill.status === STATUS_DALAM_PROSES),
    [bills]
  )

  const completedBills = useMemo(
    () => bills.filter((bill) => bill.status === STATUS_SELESAI),
    [bills]
  )

  const isOnline = connectionStatus === 'ONLINE'

  return (
    <div className="kds-shell">
      <header className="kds-header">
        <div className="kds-header__brand">
          <div>
            <h1 className="kds-header__title">SARKOP</h1>
            <p className="kds-header__subtitle">
              Status Pesanan Pelanggan • {businessDate}
            </p>
          </div>
        </div>

        <div
          className={`kds-status-pill ${
            isOnline ? 'kds-status-pill--online' : 'kds-status-pill--connecting'
          }`}
          role="status"
        >
          <span className="kds-status-pill__dot" aria-hidden="true" />
          <span>{isOnline ? 'ONLINE' : 'MENYAMBUNG'}</span>
        </div>
      </header>

      <main className="kds-main">
        {!isConfigured && (
          <div className="kds-banner kds-banner--warning" role="alert">
            Konfigurasi Supabase belum diisi di <code>.env</code>.
          </div>
        )}

        {errorMessage && (
          <div className="kds-banner kds-banner--error" role="alert">
            {errorMessage}
          </div>
        )}

        {loading ? (
          <div className="kds-empty">Memuat status pesanan...</div>
        ) : (
          <div className="customer-columns">
            <section
              className="customer-column"
              aria-label="Pesanan Dalam Proses"
            >
              <div className="customer-column__header customer-column__header--process">
                <h2>Dalam Proses</h2>
                <span className="customer-column__count">
                  {inProcessBills.length}
                </span>
              </div>

              {inProcessBills.length === 0 ? (
                <div className="customer-empty">
                  Tidak ada pesanan yang sedang diproses.
                </div>
              ) : (
                <div className="customer-list">
                  {inProcessBills.map((bill) => (
                    <article key={bill.billKey} className="customer-card">
                      <div className="customer-card__top">
                        <div>
                          <div className="customer-card__receipt">
                            #{bill.receiptNumber}
                          </div>
                          <div className="customer-card__meta">
                            <span>{formatOrderTime(bill.occurredAt)}</span>
                            {bill.tableNote && (
                              <>
                                <span aria-hidden="true">•</span>
                                <span>Meja {bill.tableNote}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <span className="bill-status-badge bill-status-badge--process">
                          {STATUS_DALAM_PROSES}
                        </span>
                      </div>

                      <ul className="customer-card__items">
                        {bill.items.map((item) => (
                          <li key={item.itemKey} className="customer-card__item">
                            <span>{item.item_name}</span>
                            <strong>{formatQuantity(item.netQuantity)}x</strong>
                          </li>
                        ))}
                      </ul>
                      {etaEstimates.get(bill.billKey) && (
                        <p className="customer-card__eta">
                          Estimasi sekitar{' '}
                          {etaEstimates.get(bill.billKey).rangeMin}-
                          {etaEstimates.get(bill.billKey).rangeMax} menit sejak dipesan
                          {etaEstimates.get(bill.billKey).isSynthetic && (
                            <span> (simulasi)</span>
                          )}
                        </p>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className="customer-column" aria-label="Pesanan Selesai">
              <div className="customer-column__header customer-column__header--done">
                <h2>Selesai</h2>
                <span className="customer-column__count">
                  {completedBills.length}
                </span>
              </div>

              {completedBills.length === 0 ? (
                <div className="customer-empty">
                  Belum ada pesanan selesai.
                </div>
              ) : (
                <div className="customer-list">
                  {completedBills.map((bill) => (
                    <article
                      key={bill.billKey}
                      className="customer-card customer-card--done"
                    >
                      <div className="customer-card__top">
                        <div>
                          <div className="customer-card__receipt">
                            #{bill.receiptNumber}
                          </div>
                          <div className="customer-card__meta">
                            <span>{formatOrderTime(bill.occurredAt)}</span>
                            {bill.tableNote && (
                              <>
                                <span aria-hidden="true">•</span>
                                <span>Meja {bill.tableNote}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <span className="bill-status-badge bill-status-badge--done">
                          {STATUS_SELESAI}
                        </span>
                      </div>

                      <ul className="customer-card__items">
                        {bill.items.map((item) => (
                          <li key={item.itemKey} className="customer-card__item">
                            <span>{item.item_name}</span>
                            <strong>{formatQuantity(item.netQuantity)}x</strong>
                          </li>
                        ))}
                      </ul>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  )
}
