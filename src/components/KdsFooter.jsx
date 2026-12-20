import { memo, useEffect, useRef } from 'react'
import { LiveStatsStrip, ThemeIcon } from './KdsHeader.jsx'
import {
  CARD_SIZE_COMPACT,
  CARD_SIZE_COMFORTABLE,
  CARD_SIZE_LARGE,
  CLICK_MODE_INSTANT,
  CLICK_MODE_STEP,
} from '../hooks/useKdsPreferences.js'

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
        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
        <line x1="23" y1="9" x2="17" y2="15" />
        <line x1="17" y1="9" x2="23" y2="15" />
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
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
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

function CustomerScreenIcon() {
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
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  )
}

const KdsFooter = memo(function KdsFooter({
  bills,
  stats,
  businessDate,
  tutorialActive = false,
  onToggleTutorial,
  soundEnabled,
  onToggleSound,
  theme,
  onToggleTheme,
  isFullscreen = false,
  onToggleFullscreen,
  itemClickMode = CLICK_MODE_STEP,
  onChangeItemClickMode,
  cardSize = CARD_SIZE_COMFORTABLE,
  onChangeCardSize,
  prefsPanelOpen = false,
  onTogglePrefsPanel,
  onClosePrefsPanel,
  onNavigateCustomer,
}) {
  const prefsMenuRef = useRef(null)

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

  return (
    <footer
      className="expo-footer"
      aria-label="Statistik operasional dapur dan kontrol utilitas"
    >
      <div className="expo-footer__left">
        <div className="expo-footer__stats">
          <LiveStatsStrip bills={bills} stats={stats} />
        </div>
        <span className="expo-footer__divider" aria-hidden="true" />
        <div className="expo-footer__meta">
          <span>{tutorialActive ? 'MODE TUTORIAL (DUMMY)' : businessDate}</span>
          <span className="expo-footer__target">SLA 12:00</span>
        </div>
      </div>

      <div className="expo-footer__controls">
        {onTogglePrefsPanel && (
          <div className="expo-session-menu" ref={prefsMenuRef}>
            <button
              type="button"
              className={`expo-tool-btn expo-tool-btn--compact ${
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
                  1×
                </span>
              )}
            </button>

            {prefsPanelOpen && (
              <div
                className="expo-session-popover expo-prefs-popover expo-popover--up"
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
          className={`expo-tool-btn expo-tool-btn--compact expo-tool-btn--icon ${
            !soundEnabled ? 'expo-tool-btn--muted' : ''
          }`}
          onClick={onToggleSound}
          title={soundEnabled ? 'Matikan suara bel' : 'Aktifkan suara bel'}
          aria-label={soundEnabled ? 'Matikan suara bel' : 'Aktifkan suara bel'}
          aria-pressed={soundEnabled}
        >
          <SoundIcon muted={!soundEnabled} />
        </button>

        <button
          type="button"
          className="expo-tool-btn expo-tool-btn--compact expo-tool-btn--icon"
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

        {onToggleFullscreen && (
          <button
            type="button"
            className={`expo-tool-btn expo-tool-btn--compact expo-tool-btn--icon ${
              isFullscreen ? 'expo-tool-btn--active' : ''
            }`}
            onClick={onToggleFullscreen}
            title={
              isFullscreen ? 'Keluar Layar Penuh (F)' : 'Mode Layar Penuh (F)'
            }
            aria-label={
              isFullscreen ? 'Keluar layar penuh' : 'Masuk layar penuh'
            }
            aria-pressed={isFullscreen}
          >
            <FullscreenIcon isFullscreen={isFullscreen} />
          </button>
        )}

        {onToggleTutorial && (
          <button
            type="button"
            className={`expo-tool-btn expo-tool-btn--compact ${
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

        {onNavigateCustomer && (
          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--compact"
            onClick={onNavigateCustomer}
            title="Buka halaman Layar Customer (/customer)"
          >
            <CustomerScreenIcon />
            <span>Customer</span>
          </button>
        )}
      </div>
    </footer>
  )
})

export default KdsFooter
