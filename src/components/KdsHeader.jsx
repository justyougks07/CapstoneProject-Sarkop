import { memo, useEffect, useMemo, useRef, useState } from 'react'
import StatusFilters from './StatusFilters.jsx'
import StatsRow from './StatsRow.jsx'
import { useLiveClock } from '../hooks/useLiveClock.js'
import {
  formatDigitalClock,
  formatSessionTimestamp,
} from '../utils/dateTime.js'
import {
  CARD_SIZE_COMPACT,
  CARD_SIZE_COMFORTABLE,
  CARD_SIZE_LARGE,
  CLICK_MODE_INSTANT,
  CLICK_MODE_STEP,
} from '../hooks/useKdsPreferences.js'
import {
  SESSION_SCOPE_ALL_TODAY,
  SESSION_SCOPE_SINCE_OPEN,
} from '../utils/displaySession.js'
import { STATUS_DALAM_PROSES } from '../utils/kdsLogic.js'
import {
  formatElapsedSla,
  getElapsedSeconds,
  SLA_TARGET_SECONDS,
} from '../utils/sla.js'

const LiveDigitalClock = memo(function LiveDigitalClock({ storeTimeZone }) {
  const nowMs = useLiveClock(true)
  return (
    <span className="expo-clock" aria-label="Jam dapur">
      {formatDigitalClock(nowMs, storeTimeZone)}
    </span>
  )
})

export const LiveStatsStrip = memo(function LiveStatsStrip({ bills, stats }) {
  const hasActiveBills = stats.dalamProses > 0
  const nowMs = useLiveClock(hasActiveBills)

  const { lateCount, avgLabel } = useMemo(() => {
    let late = 0
    let totalSeconds = 0
    let counted = 0

    for (const bill of bills) {
      const elapsed = getElapsedSeconds(bill, nowMs)
      if (bill.status === STATUS_DALAM_PROSES && elapsed >= SLA_TARGET_SECONDS) {
        late++
      }
      if (bill.occurredAtMs) {
        totalSeconds += elapsed
        counted++
      }
    }

    const avg =
      counted > 0
        ? formatElapsedSla(Math.round(totalSeconds / counted))
        : '--:--'
    return { lateCount: late, avgLabel: avg }
  }, [bills, nowMs])

  return <StatsRow stats={stats} lateCount={lateCount} avgLabel={avgLabel} />
})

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

function FullscreenIcon({ isFullscreen }) {
  if (isFullscreen) {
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
        <polyline points="4 14 10 14 10 20" />
        <polyline points="20 10 14 10 14 4" />
        <line x1="14" y1="10" x2="21" y2="3" />
        <line x1="3" y1="21" x2="10" y2="14" />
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
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" y1="3" x2="14" y2="10" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  )
}

function TutorialIcon() {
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
      <path d="M22 10v6M2 10l10-5 10 5-10 5z" />
      <path d="M6 12v5c3 3 9 3 12 0v-5" />
    </svg>
  )
}

function SlidersIcon() {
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
      <line x1="4" y1="21" x2="4" y2="14" />
      <line x1="4" y1="10" x2="4" y2="3" />
      <line x1="12" y1="21" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12" y2="3" />
      <line x1="20" y1="21" x2="20" y2="16" />
      <line x1="20" y1="12" x2="20" y2="3" />
      <line x1="1" y1="14" x2="7" y2="14" />
      <line x1="9" y1="8" x2="15" y2="8" />
      <line x1="17" y1="16" x2="23" y2="16" />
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

const KdsHeader = memo(function KdsHeader({
  connectionStatus,
  stores = [],
  activeStore = null,
  onSelectStore,
  storeTimeZone,
  businessDate,
  activeFilter,
  onChangeFilter,
  stats,
  totalTodayBills = 0,
  soundEnabled,
  onToggleSound,
  theme,
  onToggleTheme,
  isFullscreen = false,
  onToggleFullscreen,
  tutorialActive = false,
  onToggleTutorial,
  summaryOpen,
  onToggleSummary,
  onOpenHistory,
  displaySession,
  sessionPanelOpen = false,
  onToggleSessionPanel,
  onCloseSessionPanel,
  onOpenSession,
  onCloseSession,
  onResumeLastSession,
  onChangeSessionScope,
  itemClickMode = CLICK_MODE_STEP,
  onChangeItemClickMode,
  cardSize = CARD_SIZE_COMFORTABLE,
  onChangeCardSize,
  prefsPanelOpen = false,
  onTogglePrefsPanel,
  onClosePrefsPanel,
  userEmail,
  onSignOut,
}) {
  const [confirmingClose, setConfirmingClose] = useState(false)
  const sessionMenuRef = useRef(null)
  const prefsMenuRef = useRef(null)

  useEffect(() => {
    if (!sessionPanelOpen) return undefined
    const handlePointerDown = (event) => {
      if (
        sessionMenuRef.current &&
        !sessionMenuRef.current.contains(event.target)
      ) {
        setConfirmingClose(false)
        onCloseSessionPanel?.()
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => document.removeEventListener('mousedown', handlePointerDown)
  }, [sessionPanelOpen, onCloseSessionPanel])

  useEffect(() => {
    if (!prefsPanelOpen) return undefined
    const handlePointerDown = (event) => {
      if (
        prefsMenuRef.current &&
        !prefsMenuRef.current.contains(event.target)
      ) {
        onClosePrefsPanel?.()
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => document.removeEventListener('mousedown', handlePointerDown)
  }, [prefsPanelOpen, onClosePrefsPanel])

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

  const isSessionOpen = Boolean(displaySession?.isOpen)
  const openedLabel = isSessionOpen
    ? formatSessionTimestamp(
        displaySession.openedAt,
        storeTimeZone,
        businessDate
      )
    : null
  const hiddenOlderCount =
    isSessionOpen && displaySession.scope === SESSION_SCOPE_SINCE_OPEN
      ? Math.max(0, totalTodayBills - stats.total)
      : 0
  const lastClosed = displaySession?.lastClosedSession || null
  const lastOpenedLabel = lastClosed
    ? formatSessionTimestamp(lastClosed.openedAt, storeTimeZone, businessDate)
    : null

  const handleToggleMenu = () => {
    setConfirmingClose(false)
    onToggleSessionPanel?.()
  }

  const handleRequestClose = () => {
    if (stats.dalamProses > 0 && !confirmingClose) {
      setConfirmingClose(true)
      return
    }
    setConfirmingClose(false)
    onCloseSession?.()
    onCloseSessionPanel?.()
  }

  const handleOpenWithScope = (scope) => {
    setConfirmingClose(false)
    onOpenSession?.(scope)
    onCloseSessionPanel?.()
  }

  const handleResume = () => {
    setConfirmingClose(false)
    onResumeLastSession?.()
    onCloseSessionPanel?.()
  }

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
            <h1 className="expo-brand__title">SARKOP · KITCHEN</h1>
          </div>

          <LiveDigitalClock storeTimeZone={storeTimeZone} />

          {stores.length > 1 ? (
            <select
              className="expo-store-select"
              aria-label="Pilih cabang aktif"
              value={activeStore?.id || ''}
              onChange={(e) => onSelectStore?.(e.target.value)}
            >
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          ) : activeStore?.name ? (
            <span className="expo-store-pill" title={storeTimeZone}>
              {activeStore.name}
            </span>
          ) : null}

          <StatusFilters
            activeFilter={activeFilter}
            onChangeFilter={onChangeFilter}
            stats={stats}
          />
        </div>

        <div className="expo-header__right">
          {displaySession && (
            <div className="expo-session-menu" ref={sessionMenuRef}>
              <button
                type="button"
                className={`expo-tool-btn expo-session-btn ${
                  isSessionOpen
                    ? 'expo-session-btn--open'
                    : 'expo-session-btn--closed'
                } ${sessionPanelOpen ? 'expo-tool-btn--active' : ''}`}
                onClick={handleToggleMenu}
                aria-expanded={sessionPanelOpen}
                aria-haspopup="dialog"
                title="Kelola sesi tampilan data dapur (S)"
              >
                <span
                  className={`expo-session-dot ${
                    isSessionOpen
                      ? 'expo-session-dot--open'
                      : 'expo-session-dot--closed'
                  }`}
                  aria-hidden="true"
                />
                <span>
                  {isSessionOpen
                    ? `Sesi #${displaySession.sessionNumber}`
                    : 'Sesi Tutup'}
                </span>
                {isSessionOpen && (
                  <span className="expo-tool-badge">
                    {displaySession.scope === SESSION_SCOPE_ALL_TODAY
                      ? 'Semua'
                      : openedLabel}
                  </span>
                )}
              </button>

              {sessionPanelOpen && (
                <div
                  className="expo-session-popover"
                  role="dialog"
                  aria-label="Manajemen sesi tampilan dapur"
                >
                  {isSessionOpen ? (
                    <>
                      <div className="expo-session-popover__head">
                        <div>
                          <div className="expo-session-popover__title">
                            Sesi #{displaySession.sessionNumber} Aktif
                          </div>
                          <div className="expo-session-popover__meta">
                            Dibuka {openedLabel} · Tetap aktif saat refresh
                          </div>
                        </div>
                        <span className="expo-session-pill expo-session-pill--open">
                          TERBUKA
                        </span>
                      </div>

                      <div className="expo-session-popover__section">
                        <span className="expo-session-popover__label">
                          Cakupan Tampilan Data
                        </span>
                        <div
                          className="expo-segmented expo-session-scope-toggle"
                          role="group"
                          aria-label="Cakupan data sesi"
                        >
                          <button
                            type="button"
                            className={`expo-seg-btn ${
                              displaySession.scope === SESSION_SCOPE_SINCE_OPEN
                                ? 'expo-seg-btn--active'
                                : ''
                            }`}
                            onClick={() =>
                              onChangeSessionScope?.(SESSION_SCOPE_SINCE_OPEN)
                            }
                          >
                            <span>Sejak Buka</span>
                          </button>
                          <button
                            type="button"
                            className={`expo-seg-btn ${
                              displaySession.scope === SESSION_SCOPE_ALL_TODAY
                                ? 'expo-seg-btn--active'
                                : ''
                            }`}
                            onClick={() =>
                              onChangeSessionScope?.(SESSION_SCOPE_ALL_TODAY)
                            }
                          >
                            <span>Semua Hari Ini</span>
                            <span className="expo-seg-btn__count">
                              {totalTodayBills}
                            </span>
                          </button>
                        </div>
                        <p className="expo-session-popover__hint">
                          {displaySession.scope === SESSION_SCOPE_SINCE_OPEN
                            ? hiddenOlderCount > 0
                              ? `Menampilkan ${stats.total} bill sejak ${openedLabel}. ${hiddenOlderCount} bill sebelumnya disembunyikan.`
                              : `Menampilkan ${stats.total} bill yang masuk sejak ${openedLabel}.`
                            : `Menampilkan seluruh ${stats.total} bill pada tanggal bisnis ${businessDate}.`}
                        </p>
                      </div>

                      {confirmingClose ? (
                        <div className="expo-session-confirm">
                          <p className="expo-session-confirm__text">
                            Masih ada <strong>{stats.dalamProses} bill</strong>{' '}
                            dalam proses. Tutup sesi tampilan sekarang?
                          </p>
                          <div className="expo-session-confirm__actions">
                            <button
                              type="button"
                              className="expo-tool-btn"
                              onClick={() => setConfirmingClose(false)}
                            >
                              Batal
                            </button>
                            <button
                              type="button"
                              className="expo-tool-btn expo-tool-btn--danger"
                              onClick={handleRequestClose}
                            >
                              Ya, Tutup Sesi
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="expo-session-popover__footer">
                          <button
                            type="button"
                            className="expo-tool-btn expo-tool-btn--danger expo-session-full-btn"
                            onClick={handleRequestClose}
                          >
                            Tutup Sesi
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="expo-session-popover__head">
                        <div>
                          <div className="expo-session-popover__title">
                            Sesi Tampilan Ditutup
                          </div>
                          <div className="expo-session-popover__meta">
                            Data tidak ditampilkan sampai sesi dibuka
                          </div>
                        </div>
                        <span className="expo-session-pill expo-session-pill--closed">
                          TUTUP
                        </span>
                      </div>

                      <div className="expo-session-popover__actions">
                        <button
                          type="button"
                          className="expo-tool-btn expo-tool-btn--primary expo-session-full-btn"
                          onClick={() =>
                            handleOpenWithScope(SESSION_SCOPE_SINCE_OPEN)
                          }
                        >
                          Buka Sesi Baru (Mulai Sekarang)
                        </button>
                        <button
                          type="button"
                          className="expo-tool-btn expo-session-full-btn"
                          onClick={() =>
                            handleOpenWithScope(SESSION_SCOPE_ALL_TODAY)
                          }
                        >
                          Buka Sesi (Semua Hari Ini · {totalTodayBills})
                        </button>
                        {lastClosed && (
                          <button
                            type="button"
                            className="expo-tool-btn expo-session-full-btn"
                            onClick={handleResume}
                          >
                            Lanjutkan Sesi #{lastClosed.sessionNumber} (
                            {lastOpenedLabel})
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {onTogglePrefsPanel && (
            <div className="expo-session-menu" ref={prefsMenuRef}>
              <button
                type="button"
                className={`expo-tool-btn ${
                  prefsPanelOpen ? 'expo-tool-btn--active' : ''
                }`}
                onClick={onTogglePrefsPanel}
                aria-expanded={prefsPanelOpen}
                aria-haspopup="dialog"
                title="Personalisasi klik checklist & ukuran kartu bill (P)"
              >
                <SlidersIcon />
                <span>Personalisasi</span>
                {itemClickMode === CLICK_MODE_INSTANT && (
                  <span className="expo-tool-badge expo-tool-badge--instant">
                    1× Selesai
                  </span>
                )}
              </button>

              {prefsPanelOpen && (
                <div
                  className="expo-session-popover expo-prefs-popover"
                  role="dialog"
                  aria-label="Pengaturan personalisasi KDS"
                >
                  <div className="expo-session-popover__head">
                    <div>
                      <div className="expo-session-popover__title">
                        Personalisasi Dapur
                      </div>
                      <div className="expo-session-popover__meta">
                        Tersimpan otomatis di perangkat ini
                      </div>
                    </div>
                  </div>

                  <div className="expo-session-popover__section">
                    <span className="expo-session-popover__label">
                      Aksi Klik Checklist Menu
                    </span>
                    <div
                      className="expo-segmented expo-session-scope-toggle"
                      role="group"
                      aria-label="Pilih mode klik checklist menu"
                    >
                      <button
                        type="button"
                        className={`expo-seg-btn ${
                          itemClickMode === CLICK_MODE_STEP
                            ? 'expo-seg-btn--active'
                            : ''
                        }`}
                        aria-pressed={itemClickMode === CLICK_MODE_STEP}
                        onClick={() => onChangeItemClickMode?.(CLICK_MODE_STEP)}
                      >
                        <span>Bertahap</span>
                      </button>
                      <button
                        type="button"
                        className={`expo-seg-btn ${
                          itemClickMode === CLICK_MODE_INSTANT
                            ? 'expo-seg-btn--active'
                            : ''
                        }`}
                        aria-pressed={itemClickMode === CLICK_MODE_INSTANT}
                        onClick={() =>
                          onChangeItemClickMode?.(CLICK_MODE_INSTANT)
                        }
                      >
                        <span>Langsung Selesai</span>
                      </button>
                    </div>
                    <p className="expo-session-popover__hint">
                      {itemClickMode === CLICK_MODE_INSTANT
                        ? '1× klik langsung menandai item Selesai. Klik lagi saat countdown atau geser kiri untuk batal.'
                        : 'Klik menaikkan 1 tahap status (Antrean → Diproses → Dimasak → Siap → Selesai). Geser kanan untuk langsung selesai.'}
                    </p>
                  </div>

                  <div className="expo-session-popover__section">
                    <span className="expo-session-popover__label">
                      Ukuran Kartu Bill
                    </span>
                    <div
                      className="expo-segmented expo-prefs-size-toggle"
                      role="group"
                      aria-label="Pilih ukuran kartu bill"
                    >
                      <button
                        type="button"
                        className={`expo-seg-btn ${
                          cardSize === CARD_SIZE_COMPACT
                            ? 'expo-seg-btn--active'
                            : ''
                        }`}
                        aria-pressed={cardSize === CARD_SIZE_COMPACT}
                        onClick={() => onChangeCardSize?.(CARD_SIZE_COMPACT)}
                      >
                        <span>Standar</span>
                      </button>
                      <button
                        type="button"
                        className={`expo-seg-btn ${
                          cardSize === CARD_SIZE_COMFORTABLE
                            ? 'expo-seg-btn--active'
                            : ''
                        }`}
                        aria-pressed={cardSize === CARD_SIZE_COMFORTABLE}
                        onClick={() =>
                          onChangeCardSize?.(CARD_SIZE_COMFORTABLE)
                        }
                      >
                        <span>Besar</span>
                      </button>
                      <button
                        type="button"
                        className={`expo-seg-btn ${
                          cardSize === CARD_SIZE_LARGE
                            ? 'expo-seg-btn--active'
                            : ''
                        }`}
                        aria-pressed={cardSize === CARD_SIZE_LARGE}
                        onClick={() => onChangeCardSize?.(CARD_SIZE_LARGE)}
                      >
                        <span>Ekstra</span>
                      </button>
                    </div>
                    <p className="expo-session-popover__hint">
                      Atur lebar kartu, ukuran teks menu, dan tinggi baris
                      checklist agar nyaman dilihat dari dapur.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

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

          {onToggleTutorial && (
            <button
              type="button"
              className={`expo-tool-btn ${
                tutorialActive ? 'expo-tool-btn--tutorial-active' : ''
              }`}
              onClick={onToggleTutorial}
              aria-pressed={tutorialActive}
              title={
                tutorialActive
                  ? 'Keluar dari Mode Tutorial Data Dummy'
                  : 'Coba Mode Tutorial dengan data dummy (tanpa ubah database)'
              }
            >
              <TutorialIcon />
              <span>{tutorialActive ? 'Mode Tutorial' : 'Tutorial'}</span>
            </button>
          )}

          {onToggleFullscreen && (
            <button
              type="button"
              className={`expo-tool-btn expo-tool-btn--icon ${
                isFullscreen ? 'expo-tool-btn--active' : ''
              }`}
              onClick={onToggleFullscreen}
              title={
                isFullscreen
                  ? 'Keluar Layar Penuh (F)'
                  : 'Mode Layar Penuh (F)'
              }
              aria-label={
                isFullscreen ? 'Keluar layar penuh' : 'Masuk layar penuh'
              }
              aria-pressed={isFullscreen}
            >
              <FullscreenIcon isFullscreen={isFullscreen} />
            </button>
          )}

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
    </>
  )
})

export default KdsHeader
