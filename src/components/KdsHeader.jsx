function ChefHatIcon() {
  return (
    <svg
      className="kds-header__icon-svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 13.87A4 4 0 0 1 7.41 6a5.11 5.11 0 0 1 1.05-1.54 5 5 0 0 1 7.08 0A5.11 5.11 0 0 1 16.59 6 4 4 0 0 1 18 13.87V21H6Z" />
      <line x1="6" y1="17" x2="18" y2="17" />
    </svg>
  )
}

export default function KdsHeader({ connectionStatus }) {
  const isOnline = connectionStatus === 'ONLINE'
  const statusLabel = isOnline
    ? 'ONLINE'
    : connectionStatus === 'CONNECTING'
      ? 'MENYAMBUNG'
      : 'OFFLINE'

  const statusModifier = isOnline
    ? 'kds-status-pill--online'
    : connectionStatus === 'CONNECTING'
      ? 'kds-status-pill--connecting'
      : 'kds-status-pill--offline'

  return (
    <header className="kds-header">
      <div className="kds-header__brand">
        <div className="kds-header__icon-box" aria-hidden="true">
          <ChefHatIcon />
        </div>
        <div>
          <h1 className="kds-header__title">SARKOP KITCHEN</h1>
          <p className="kds-header__subtitle">Kitchen Display System</p>
        </div>
      </div>

      <div className={`kds-status-pill ${statusModifier}`} role="status">
        <span className="kds-status-pill__dot" aria-hidden="true" />
        <span>{statusLabel}</span>
      </div>
    </header>
  )
}
