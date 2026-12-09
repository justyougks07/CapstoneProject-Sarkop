import StatusFilters from './StatusFilters.jsx'
import StatsRow from './StatsRow.jsx'
import { DEFAULT_STORE_TIMEZONE } from '../utils/dateTime.js'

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

function SoundIcon({ muted }) {
  if (muted) {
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
        <path d="M11 5 6 9H2v6h4l5 4V5Z" />
        <line x1="22" y1="9" x2="16" y2="15" />
        <line x1="16" y1="9" x2="22" y2="15" />
      </svg>
    )
  }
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
      <path d="M11 5 6 9H2v6h4l5 4V5Z" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  )
}

export function ThemeIcon({ theme }) {
  if (theme === 'dark') {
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
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2" />
        <path d="M12 20v2" />
        <path d="m4.93 4.93 1.41 1.41" />
        <path d="m17.66 17.66 1.41 1.41" />
        <path d="M2 12h2" />
        <path d="M20 12h2" />
        <path d="m6.34 17.66-1.41 1.41" />
        <path d="m19.07 4.93-1.41 1.41" />
      </svg>
    )
  }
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
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  )
}

function PanelRightIcon() {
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
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
    </svg>
  )
}

function HistoryIcon() {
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
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 2" />
    </svg>
  )
}

function PlusIcon() {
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
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  )
}

function LogOutIcon() {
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
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  )
}

export default function KdsHeader({
  connectionStatus,
  nowMs,
  storeTimeZone,
  activeFilter,
  onChangeFilter,
  stats,
  lateCount,
  avgLabel,
  soundEnabled,
  onToggleSound,
  theme,
  onToggleTheme,
  summaryOpen,
  onToggleSummary,
  onOpenHistory,
  onAddSimulatedOrder,
  userEmail,
  onSignOut,
}) {
  const isOnline = connectionStatus === 'ONLINE'
  const dotModifier = isOnline
    ? 'expo-live-dot--online'
    : connectionStatus === 'CONNECTING'
      ? 'expo-live-dot--connecting'
      : 'expo-live-dot--offline'

  const connectionTitle = isOnline
    ? 'Realtime Online'
    : connectionStatus === 'CONNECTING'
      ? 'Menyambung ke Supabase'
      : 'Koneksi Terputus'

  return (
    <>
      <header className="expo-header">
        <div className="expo-header__left">
          <div className="expo-brand" title={connectionTitle}>
            <span
              className={`expo-live-dot ${dotModifier}`}
              role="status"
              aria-label={connectionTitle}
            />
            <h1 className="expo-brand__title">SARKOP · EXPO PASS</h1>
          </div>

          <span className="expo-clock" aria-label="Jam dapur">
            {formatDigitalClock(nowMs, storeTimeZone)}
          </span>

          <StatusFilters
            activeFilter={activeFilter}
            onChangeFilter={onChangeFilter}
            stats={stats}
          />
        </div>

        <div className="expo-header__center">
          <StatsRow stats={stats} lateCount={lateCount} avgLabel={avgLabel} />
        </div>

        <div className="expo-header__right">
          <button
            type="button"
            className={`expo-tool-btn expo-tool-btn--icon ${
              !soundEnabled ? 'expo-tool-btn--muted' : ''
            }`}
            onClick={onToggleSound}
            title={soundEnabled ? 'Matikan suara bel' : 'Aktifkan suara bel'}
            aria-label={
              soundEnabled ? 'Matikan suara bel' : 'Aktifkan suara bel'
            }
            aria-pressed={soundEnabled}
          >
            <SoundIcon muted={!soundEnabled} />
          </button>

          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--icon"
            onClick={onToggleTheme}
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

          <button
            type="button"
            className={`expo-tool-btn ${
              summaryOpen ? 'expo-tool-btn--active' : ''
            }`}
            onClick={onToggleSummary}
            aria-pressed={summaryOpen}
            title="Lipat atau buka panel Rekap Produksi (B)"
          >
            <PanelRightIcon />
            <span>Rekap</span>
          </button>

          <button
            type="button"
            className="expo-tool-btn"
            onClick={onOpenHistory}
            title="Buka riwayat pesanan selesai (R)"
          >
            <HistoryIcon />
            <span>Riwayat</span>
            <span className="expo-tool-badge">{stats.selesai}</span>
          </button>

          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--primary"
            onClick={onAddSimulatedOrder}
            title="Tambah pesanan buatan lokal (N)"
          >
            <PlusIcon />
            <span>Simulasi</span>
          </button>

          {onSignOut && (
            <button
              type="button"
              className="expo-tool-btn"
              onClick={onSignOut}
              title={userEmail ? `Keluar (${userEmail})` : 'Keluar'}
            >
              <LogOutIcon />
              <span>Keluar</span>
            </button>
          )}
        </div>
      </header>

      <div className="expo-subbar">
        <StatsRow stats={stats} lateCount={lateCount} avgLabel={avgLabel} />
      </div>
    </>
  )
}
