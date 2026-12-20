import { useCallback, useEffect, useState } from 'react'
import { ThemeIcon } from '../components/KdsHeader.jsx'
import sarkopIcon from '../assets/sarkop-icon.jpg'
import CustomerLinkGenerator from '../components/CustomerLinkGenerator.jsx'
import { useTheme } from '../hooks/useTheme.js'

const trimSlash = (url) => String(url || '').trim().replace(/\/+$/, '')

const SERVICE_URLS = {
  mlService: trimSlash(
    import.meta.env?.VITE_ML_SERVICE_URL || 'http://localhost:18000'
  ),
  dashboardApi: trimSlash(import.meta.env?.VITE_DASHBOARD_API_URL || ''),
  dashboardUi: trimSlash(import.meta.env?.VITE_DASHBOARD_UI_URL || ''),
}

const HEALTH_TARGETS = [
  SERVICE_URLS.mlService
    ? { key: 'mlService', url: `${SERVICE_URLS.mlService}/health` }
    : null,
  SERVICE_URLS.dashboardApi
    ? { key: 'dashboardApi', url: `${SERVICE_URLS.dashboardApi}/health` }
    : null,
].filter(Boolean)

function ExternalArrowIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      width="15"
      height="15"
      aria-hidden="true"
    >
      <path d="M7 17L17 7" />
      <path d="M8 7h9v9" />
    </svg>
  )
}

function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      width="15"
      height="15"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  )
}

async function probeHealth(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) return { state: 'degraded', label: `HTTP ${res.status}` }
    const data = await res.json().catch(() => null)
    const status = data?.status || 'ok'
    if (status === 'ok') {
      if (typeof data?.has_snapshot === 'boolean' && !data.has_snapshot) {
        return { state: 'warn', label: 'Online · Menunggu Snapshot' }
      }
      return { state: 'ok', label: 'Online' }
    }
    return { state: 'warn', label: status }
  } catch {
    return { state: 'offline', label: 'Offline / Tidak Terjangkau' }
  } finally {
    clearTimeout(timer)
  }
}

export default function PortalPage({ userEmail = null, onNavigate }) {
  const { theme, toggleTheme } = useTheme()
  const [healthMap, setHealthMap] = useState({})
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = 'Sarkop — Portal Layanan Terpadu'
    }
  }, [])

  const checkAllHealth = useCallback(async () => {
    if (HEALTH_TARGETS.length === 0) return
    setChecking(true)
    const entries = await Promise.all(
      HEALTH_TARGETS.map(async (item) => [item.key, await probeHealth(item.url)])
    )
    setHealthMap(Object.fromEntries(entries))
    setChecking(false)
  }, [])

  useEffect(() => {
    if (HEALTH_TARGETS.length === 0) return undefined
    let active = true
    Promise.all(
      HEALTH_TARGETS.map(async (item) => [item.key, await probeHealth(item.url)])
    ).then((entries) => {
      if (active) {
        setHealthMap(Object.fromEntries(entries))
      }
    })
    return () => {
      active = false
    }
  }, [])

  const renderStatusBadge = (healthKey, fallbackLabel = 'Siap') => {
    if (!healthKey) {
      return (
        <span className="sarkop-portal__pill sarkop-portal__pill--ok">
          <span className="sarkop-portal__dot" />
          {fallbackLabel}
        </span>
      )
    }
    const status = healthMap[healthKey]
    if (!status) {
      return (
        <span className="sarkop-portal__pill sarkop-portal__pill--muted">
          <span className="sarkop-portal__dot" />
          Memeriksa...
        </span>
      )
    }
    return (
      <span className={`sarkop-portal__pill sarkop-portal__pill--${status.state}`}>
        <span className="sarkop-portal__dot" />
        {status.label}
      </span>
    )
  }

  return (
    <div className="sarkop-portal">
      <header className="expo-header">
        <div className="expo-header__left">
          <div className="expo-brand">
            <img
              className="sarkop-brand-mark"
              src={sarkopIcon}
              alt=""
              aria-hidden="true"
              width="26"
              height="26"
            />
            <h1 className="expo-brand__title">SARKOP · PORTAL</h1>
          </div>
          {userEmail && (
            <span className="sarkop-portal__session-badge" title={userEmail}>
              {userEmail}
            </span>
          )}
        </div>
        <div className="expo-header__right">
          {HEALTH_TARGETS.length > 0 && (
            <button
              type="button"
              className="expo-tool-btn"
              onClick={checkAllHealth}
              disabled={checking}
              title="Periksa ulang status layanan ML & API"
            >
              <RefreshIcon />
              <span>{checking ? 'Memeriksa...' : 'Cek Status'}</span>
            </button>
          )}
          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--icon"
            onClick={toggleTheme}
            title={
              theme === 'light'
                ? 'Ganti ke Night Service'
                : 'Ganti ke Daylight Pass'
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

      <main className="sarkop-portal__main">
        <section className="sarkop-portal__hero">
          <p className="sarkop-portal__eyebrow">Ekosistem Digital Warung Sarkop</p>
          <h2 className="sarkop-portal__title">
            Pilih layanan yang ingin dibuka
          </h2>
          <p className="sarkop-portal__desc">
            Satu pintu akses untuk operasional dapur, papan antrean pelanggan
            (desktop &amp; mobile QR), serta dashboard analitik penjualan &amp;
            asisten AI owner.
          </p>
        </section>

        <section className="sarkop-portal__section">
          <h3 className="sarkop-portal__section-title">Layanan Utama</h3>
          <div className="sarkop-portal__grid sarkop-portal__grid--three">
            <article className="sarkop-portal__card sarkop-portal__card--accent">
              <div className="sarkop-portal__card-top">
                <span className="sarkop-portal__tag">Data Science &amp; Gen AI</span>
                {renderStatusBadge(
                  SERVICE_URLS.dashboardApi ? 'dashboardApi' : null,
                  SERVICE_URLS.dashboardUi ? 'Terhubung' : 'Atur ENV'
                )}
              </div>
              <h4 className="sarkop-portal__card-title">
                Dashboard Penjualan &amp; AI
              </h4>
              <p className="sarkop-portal__card-desc">
                Analitik omzet, rush hour 5 shift, perbandingan cabang, menu
                terlaris, dan Chatbot Asisten AI Owner terintegrasi.
              </p>
              <div className="sarkop-portal__card-footer">
                <code className="sarkop-portal__url">/dashboard</code>
                <div className="sarkop-portal__actions">
                  {SERVICE_URLS.dashboardUi && (
                    <a
                      className="expo-tool-btn sarkop-portal__link-btn"
                      href={SERVICE_URLS.dashboardUi}
                      target="_blank"
                      rel="noreferrer"
                      title="Buka Dashboard Streamlit di tab baru"
                    >
                      <ExternalArrowIcon />
                    </a>
                  )}
                  <button
                    type="button"
                    className="expo-tool-btn sarkop-btn-brand"
                    onClick={() => onNavigate?.('/dashboard')}
                  >
                    <span>Buka Dashboard</span>
                  </button>
                </div>
              </div>
            </article>

            <article className="sarkop-portal__card">
              <div className="sarkop-portal__card-top">
                <span className="sarkop-portal__tag">Operasional Dapur</span>
                {renderStatusBadge(null, 'Aktif')}
              </div>
              <h4 className="sarkop-portal__card-title">
                Kitchen Display System (KDS)
              </h4>
              <p className="sarkop-portal__card-desc">
                Papan verifikasi pesanan dapur realtime, kontrol tahap masak per
                item, dan hitung mundur SLA berbasis prediksi ML.
              </p>
              <div className="sarkop-portal__card-footer">
                <code className="sarkop-portal__url">/kds</code>
                <button
                  type="button"
                  className="expo-tool-btn expo-tool-btn--primary"
                  onClick={() => onNavigate?.('/kds')}
                >
                  <span>Buka KDS</span>
                </button>
              </div>
            </article>

            <article className="sarkop-portal__card">
              <div className="sarkop-portal__card-top">
                <span className="sarkop-portal__tag">Antrean &amp; Mobile QR</span>
                {renderStatusBadge('mlService')}
              </div>
              <h4 className="sarkop-portal__card-title">Customer Display</h4>
              <p className="sarkop-portal__card-desc">
                Layar status antrean pelanggan dengan estimasi dinamis ML serta
                mode mobile QR filter nomor meja lewat URL.
              </p>
              <div className="sarkop-portal__card-footer">
                <code className="sarkop-portal__url">/customer</code>
                <button
                  type="button"
                  className="expo-tool-btn expo-tool-btn--primary"
                  onClick={() => onNavigate?.('/customer')}
                >
                  <span>Buka Display</span>
                </button>
              </div>
            </article>
          </div>
        </section>

        <section className="sarkop-portal__section">
          <h3 className="sarkop-portal__section-title">Link QR Pelanggan</h3>
          <CustomerLinkGenerator />
        </section>

        <section className="sarkop-portal__section">
          <h3 className="sarkop-portal__section-title">
            Dokumentasi REST API (Teknis)
          </h3>
          <div className="sarkop-portal__grid sarkop-portal__grid--compact">
            <a
              className="sarkop-portal__mini-card"
              href={`${SERVICE_URLS.mlService}/docs`}
              target="_blank"
              rel="noreferrer"
            >
              <div>
                <strong>ML Service Docs</strong>
                <span>Estimasi antrean (/predict-queue), /predict &amp; /menu-items</span>
              </div>
              <ExternalArrowIcon />
            </a>

            {SERVICE_URLS.dashboardApi && (
              <a
                className="sarkop-portal__mini-card"
                href={`${SERVICE_URLS.dashboardApi}/docs`}
                target="_blank"
                rel="noreferrer"
              >
                <div>
                  <strong>Analytics API Docs</strong>
                  <span>KPI, rush hour, tren harian, top menu &amp; snapshot</span>
                </div>
                <ExternalArrowIcon />
              </a>
            )}
          </div>
        </section>
      </main>
    </div>
  )
}
