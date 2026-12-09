import { useEffect, useMemo } from 'react'
import { ThemeIcon } from '../components/KdsHeader.jsx'
import { useKdsOrders } from '../hooks/useKdsOrders.js'
import { useTheme } from '../hooks/useTheme.js'
import {
  STATUS_DALAM_PROSES,
  STATUS_SELESAI,
  formatQuantity,
} from '../utils/kdsLogic.js'
import { DEFAULT_STORE_TIMEZONE, formatOrderTime } from '../utils/dateTime.js'

function formatDigitalClock(nowMs, timeZone = DEFAULT_STORE_TIMEZONE) {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .format(new Date(nowMs))
    .replace(/\./g, ':')
}

export default function CustomerDisplayPage() {
  const { theme, toggleTheme } = useTheme()
  const {
    businessDate,
    setBusinessDate,
    availableDates,
    storeTimeZone,
    nowMs,
    bills,
    loading,
    errorMessage,
    rlsWarning,
    connectionStatus,
    isConfigured,
  } = useKdsOrders()

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key.toLowerCase() === 'd') {
        event.preventDefault()
        toggleTheme()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [toggleTheme])

  const inProcessBills = useMemo(
    () => bills.filter((bill) => bill.status === STATUS_DALAM_PROSES),
    [bills]
  )

  const completedBills = useMemo(
    () => bills.filter((bill) => bill.status === STATUS_SELESAI),
    [bills]
  )

  const isOnline = connectionStatus === 'ONLINE'
  const dotModifier = isOnline
    ? 'expo-live-dot--online'
    : connectionStatus === 'CONNECTING'
      ? 'expo-live-dot--connecting'
      : 'expo-live-dot--offline'

  return (
    <div className="expo-shell">
      <header className="expo-header">
        <div className="expo-header__left">
          <div className="expo-brand">
            <span
              className={`expo-live-dot ${dotModifier}`}
              role="status"
              aria-label={isOnline ? 'Online' : 'Menyambung'}
            />
            <h1 className="expo-brand__title">SARKOP · STATUS PESANAN</h1>
          </div>

          <span className="expo-clock" aria-label="Jam saat ini">
            {formatDigitalClock(nowMs, storeTimeZone)}
          </span>
        </div>

        <div className="expo-header__right">
          <input
            type="date"
            className="expo-date-input"
            aria-label="Tanggal bisnis"
            value={businessDate || ''}
            onChange={(e) => {
              if (e.target.value) setBusinessDate(e.target.value)
            }}
          />

          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--icon"
            onClick={toggleTheme}
            title={
              theme === 'light'
                ? 'Ganti ke Night Service (D)'
                : 'Ganti ke Daylight Pass (D)'
            }
            aria-label={
              theme === 'light'
                ? 'Ganti ke Night Service'
                : 'Ganti ke Daylight Pass'
            }
          >
            <ThemeIcon theme={theme} />
          </button>
        </div>
      </header>

      <main className="expo-board" aria-label="Papan status pesanan pelanggan">
        {!isConfigured && (
          <div className="expo-banner expo-banner--warning" role="alert">
            Konfigurasi Supabase belum diisi di <code>.env</code>.
          </div>
        )}

        {errorMessage && (
          <div className="expo-banner expo-banner--error" role="alert">
            {errorMessage}
          </div>
        )}

        {!errorMessage && rlsWarning && (
          <div className="expo-banner expo-banner--warning" role="status">
            {rlsWarning}
          </div>
        )}

        {!loading && bills.length === 0 && availableDates.length > 0 && (
          <div className="expo-quick-dates">
            {availableDates.slice(0, 5).map((date) => (
              <button
                key={date}
                type="button"
                className="expo-tool-btn"
                onClick={() => setBusinessDate(date)}
              >
                Muat Data {date}
              </button>
            ))}
          </div>
        )}

        {loading ? (
          <div className="expo-empty">
            <p className="expo-empty__title">Memuat status pesanan</p>
            <p className="expo-empty__desc">TANGGAL BISNIS {businessDate}</p>
          </div>
        ) : (
          <div className="expo-customer-grid">
            <section
              className="expo-customer-col"
              aria-label="Pesanan Dalam Proses"
            >
              <div
                className="expo-customer-col__bar expo-customer-col__bar--process"
                aria-hidden="true"
              />
              <div className="expo-customer-col__head expo-customer-col__head--process">
                <h2>Dalam Proses</h2>
                <span className="expo-customer-col__count">
                  {inProcessBills.length}
                </span>
              </div>

              <div className="expo-customer-col__body">
                {inProcessBills.length === 0 ? (
                  <div className="expo-summary__empty">
                    Tidak ada pesanan yang sedang diproses
                  </div>
                ) : (
                  inProcessBills.map((bill) => (
                    <article key={bill.billKey} className="expo-customer-card">
                      <div className="expo-customer-card__top">
                        <div>
                          <div className="expo-ticket__num-row">
                            <span className="expo-customer-card__num">
                              #{bill.receiptNumber}
                            </span>
                          </div>
                          <div className="expo-ticket__meta-row">
                            <span>Masuk {formatOrderTime(bill.occurredAt, storeTimeZone)}</span>
                          </div>
                        </div>
                        <span className="expo-ticket__status-pill expo-ticket__status-pill--process">
                          {STATUS_DALAM_PROSES}
                        </span>
                      </div>

                      <ul className="expo-customer-card__items">
                        {bill.items.map((item) => (
                          <li
                            key={item.itemKey}
                            className="expo-customer-card__item"
                          >
                            <span>{item.item_name}</span>
                            <strong>
                              {formatQuantity(item.netQuantity)}×
                            </strong>
                          </li>
                        ))}
                      </ul>
                    </article>
                  ))
                )}
              </div>
            </section>

            <section
              className="expo-customer-col"
              aria-label="Pesanan Selesai"
            >
              <div
                className="expo-customer-col__bar expo-customer-col__bar--done"
                aria-hidden="true"
              />
              <div className="expo-customer-col__head expo-customer-col__head--done">
                <h2>Selesai</h2>
                <span className="expo-customer-col__count">
                  {completedBills.length}
                </span>
              </div>

              <div className="expo-customer-col__body">
                {completedBills.length === 0 ? (
                  <div className="expo-summary__empty">
                    Belum ada pesanan selesai
                  </div>
                ) : (
                  completedBills.map((bill) => (
                    <article
                      key={bill.billKey}
                      className="expo-customer-card expo-customer-card--done"
                    >
                      <div className="expo-customer-card__top">
                        <div>
                          <div className="expo-ticket__num-row">
                            <span className="expo-customer-card__num">
                              #{bill.receiptNumber}
                            </span>
                          </div>
                          <div className="expo-ticket__meta-row">
                            <span>Masuk {formatOrderTime(bill.occurredAt, storeTimeZone)}</span>
                          </div>
                        </div>
                        <span className="expo-ticket__status-pill expo-ticket__status-pill--done">
                          {STATUS_SELESAI}
                        </span>
                      </div>

                      <ul className="expo-customer-card__items">
                        {bill.items.map((item) => (
                          <li
                            key={item.itemKey}
                            className="expo-customer-card__item"
                          >
                            <span>{item.item_name}</span>
                            <strong>
                              {formatQuantity(item.netQuantity)}×
                            </strong>
                          </li>
                        ))}
                      </ul>
                    </article>
                  ))
                )}
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  )
}
