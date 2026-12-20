import { useEffect } from 'react'
import { ThemeIcon } from '../components/KdsHeader.jsx'
import sarkopIcon from '../assets/sarkop-icon.jpg'
import { useTheme } from '../hooks/useTheme.js'

function trimSlash(url) {
  return String(url || '').trim().replace(/\/+$/, '')
}

function buildStreamlitEmbedUrl(rawUrl) {
  const clean = trimSlash(rawUrl)
  if (!clean) return ''
  try {
    const parsed = new URL(clean)
    if (!parsed.searchParams.has('embed')) {
      parsed.searchParams.set('embed', 'true')
    }
    return parsed.toString()
  } catch {
    return clean.includes('?') ? `${clean}&embed=true` : `${clean}?embed=true`
  }
}

function BackArrowIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      width="15"
      height="15"
      aria-hidden="true"
    >
      <path d="M19 12H5" />
      <path d="M12 19l-7-7 7-7" />
    </svg>
  )
}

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

export default function DashboardEmbedPage({ onNavigate }) {
  const { theme, toggleTheme } = useTheme()
  const rawDashboardUrl = trimSlash(import.meta.env?.VITE_DASHBOARD_UI_URL || '')
  const embedUrl = buildStreamlitEmbedUrl(rawDashboardUrl)

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = 'Sarkop — Dashboard Penjualan & Asisten AI'
    }
  }, [])

  return (
    <div className="sarkop-embed-shell">
      <header className="expo-header sarkop-embed-header">
        <div className="expo-header__left">
          <button
            type="button"
            className="expo-tool-btn"
            onClick={() => onNavigate?.('/')}
            title="Kembali ke Portal Sarkop"
          >
            <BackArrowIcon />
            <span>Portal</span>
          </button>
          <div className="expo-brand">
            <img
              className="sarkop-brand-mark"
              src={sarkopIcon}
              alt=""
              aria-hidden="true"
              width="26"
              height="26"
            />
            <h1 className="expo-brand__title">SARKOP · DASHBOARD &amp; AI</h1>
          </div>
        </div>

        <div className="expo-header__right">
          {rawDashboardUrl && (
            <a
              className="expo-tool-btn sarkop-portal__link-btn"
              href={rawDashboardUrl}
              target="_blank"
              rel="noreferrer"
              title="Buka Dashboard Streamlit di tab penuh"
            >
              <span>Buka Tab Baru</span>
              <ExternalArrowIcon />
            </a>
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

      <main className="sarkop-embed-body">
        {embedUrl ? (
          <iframe
            className="sarkop-embed-frame"
            src={embedUrl}
            title="Sarkop Dashboard Penjualan & Asisten AI"
            allow="clipboard-read; clipboard-write"
          />
        ) : (
          <div className="sarkop-embed-empty">
            <div className="sarkop-portal__card sarkop-portal__card--accent">
              <div className="sarkop-portal__card-top">
                <span className="sarkop-portal__tag">Konfigurasi ENV</span>
              </div>
              <h2 className="sarkop-portal__card-title">
                URL Dashboard Streamlit belum diatur
              </h2>
              <p className="sarkop-portal__card-desc">
                Isi environment variable{' '}
                <code>VITE_DASHBOARD_UI_URL</code> (mis. URL Streamlit Cloud)
                lalu deploy ulang frontend agar Dashboard &amp; Asisten AI tampil
                di sini.
              </p>
              <div className="sarkop-portal__card-footer">
                <code className="sarkop-portal__url">VITE_DASHBOARD_UI_URL</code>
                <button
                  type="button"
                  className="expo-tool-btn sarkop-btn-brand"
                  onClick={() => onNavigate?.('/')}
                >
                  <span>Kembali ke Portal</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
