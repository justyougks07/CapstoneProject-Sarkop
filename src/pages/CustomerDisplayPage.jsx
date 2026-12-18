import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import GridLayout, { useContainerWidth } from 'react-grid-layout'
import { fastVerticalCompactor } from 'react-grid-layout/extras'
import 'react-grid-layout/css/styles.css'
import 'react-resizable/css/styles.css'
import { LiveStatsStrip, ThemeIcon } from '../components/KdsHeader.jsx'
import CustomerBillCard from '../components/CustomerBillCard.jsx'
import CustomerProductionSidebar from '../components/CustomerProductionSidebar.jsx'
import HistoryDrawer from '../components/HistoryDrawer.jsx'
import { useKdsOrders } from '../hooks/useKdsOrders.js'
import { useLiveClock } from '../hooks/useLiveClock.js'
import { useTheme } from '../hooks/useTheme.js'
import {
  buildSequentialGridItems,
  computeBillStats,
  DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD,
  filterBillsByStatus,
  sortBillsByOrderTime,
  STATUS_DALAM_PROSES,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import {
  createCustomerDummyDataset,
  filterBillsByTableNumber,
  formatMobileTableDisplay,
  getCompletedHideCountdown,
  normalizeTableInput,
} from '../utils/customerEstimate.js'

const GRID_ROW_HEIGHT = 4
const GRID_MARGIN = [14, 14]
const GRID_UNIT_STEP = GRID_ROW_HEIGHT + GRID_MARGIN[1]
const MOBILE_MEDIA_QUERY = '(max-width: 768px)'
const MOBILE_TABLE_STORAGE_KEY = 'sarkop.customer.mobileTable'

const CUSTOMER_FILTER_OPTIONS = [
  { key: 'Semua', label: 'Semua Menu' },
  { key: STATUS_DALAM_PROSES, label: 'Sedang Diproses' },
  { key: STATUS_SELESAI, label: 'Estimasi Selesai' },
]

function pxToGridH(px) {
  return Math.max(5, Math.ceil((px + GRID_MARGIN[1]) / GRID_UNIT_STEP))
}

function estimateCustomerBillHeightPx(bill) {
  const rowCount = bill.displayGroups?.length || bill.items?.length || 1
  const guestExtra =
    bill.customerName ||
    bill.customer_name ||
    bill.tableNumber ||
    bill.table_number
      ? 36
      : 0
  const doneExtra = bill.status === STATUS_SELESAI ? 56 : 0
  return 68 + guestExtra + doneExtra + rowCount * 54
}

const MeasuredCustomerTile = memo(function MeasuredCustomerTile({
  billKey,
  onMeasureHeight,
  children,
}) {
  const innerRef = useRef(null)

  useEffect(() => {
    const el = innerRef.current
    if (!el) return undefined

    const report = () => {
      const height = el.getBoundingClientRect().height
      if (height > 0) {
        onMeasureHeight(billKey, height)
      }
    }

    report()
    if (typeof ResizeObserver === 'undefined') return undefined

    const observer = new ResizeObserver(() => report())
    observer.observe(el)
    return () => observer.disconnect()
  }, [billKey, onMeasureHeight])

  return (
    <div ref={innerRef} className="expo-rgl-card-measure">
      {children}
    </div>
  )
})

function TicketEmptyIcon() {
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
      <path d="M5 4h14v16l-2.5-1.5L14 20l-2-1.5L10 20l-2.5-1.5L5 20V4Z" />
      <line x1="9" y1="9" x2="15" y2="9" />
      <line x1="9" y1="13" x2="13" y2="13" />
    </svg>
  )
}

function TablePinIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="5" width="18" height="4" rx="1.5" />
      <path d="M6 9v10" />
      <path d="M18 9v10" />
      <path d="M9 14h6" />
    </svg>
  )
}

function hasDemoQueryParam() {
  if (typeof window === 'undefined') return false
  try {
    const params = new URLSearchParams(window.location.search)
    return params.get('demo') === '1' || params.get('demo') === 'true'
  } catch {
    return false
  }
}

function readInitialMobileTable() {
  if (typeof window === 'undefined') return ''
  try {
    const params = new URLSearchParams(window.location.search)
    const fromQuery = params.get('meja') || params.get('table') || ''
    if (normalizeTableInput(fromQuery)) {
      return fromQuery.trim()
    }
    const saved = window.sessionStorage?.getItem(MOBILE_TABLE_STORAGE_KEY) || ''
    return normalizeTableInput(saved) ? saved.trim() : ''
  } catch {
    return ''
  }
}

function saveMobileTable(value) {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return
    if (value) {
      window.sessionStorage.setItem(MOBILE_TABLE_STORAGE_KEY, value)
    } else {
      window.sessionStorage.removeItem(MOBILE_TABLE_STORAGE_KEY)
    }
  } catch {
    // Abaikan kegagalan sessionStorage
  }
}

function useIsMobileViewport() {
  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false
    }
    return window.matchMedia(MOBILE_MEDIA_QUERY).matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined
    }
    const mql = window.matchMedia(MOBILE_MEDIA_QUERY)
    const handleChange = (event) => setIsMobile(event.matches)
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleChange)
      return () => mql.removeEventListener('change', handleChange)
    }
    mql.addListener(handleChange)
    return () => mql.removeListener(handleChange)
  }, [])

  return isMobile
}

export default function CustomerDisplayPage({
  onSessionExpired,
  initialDemoMode = false,
}) {
  const { theme, toggleTheme } = useTheme()
  const isMobile = useIsMobileViewport()

  const [activeFilter, setActiveFilter] = useState('Semua')
  const [summaryOpen, setSummaryOpen] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [highlightedItemName, setHighlightedItemName] = useState(null)
  const [heightsByKey, setHeightsByKey] = useState({})
  const [demoMode, setDemoMode] = useState(
    () => Boolean(initialDemoMode) || hasDemoQueryParam()
  )
  const [demoAnchorMs] = useState(() => Date.now())

  // State khusus mode mobile (QR scan): input nomor meja agar pelanggan hanya memantau bill mejanya sendiri
  const [selectedMobileTable, setSelectedMobileTable] = useState(
    readInitialMobileTable
  )
  const [tableInputDraft, setTableInputDraft] = useState(readInitialMobileTable)
  const [tableInputError, setTableInputError] = useState(null)

  const {
    width: containerWidth,
    containerRef,
    mounted: gridMounted,
  } = useContainerWidth()

  const {
    businessDate,
    storeTimeZone,
    bills,
    events,
    eventDurations,
    loading,
    errorMessage,
    rlsWarning,
    connectionStatus,
    isConfigured,
  } = useKdsOrders({ onSessionExpired, includeEvents: true })

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = 'Sarkop — Estimasi Pesanan Customer'
    }
  }, [])

  const useDummyData = demoMode || !isConfigured

  const dummyDataset = useMemo(
    () =>
      useDummyData
        ? createCustomerDummyDataset({
            nowMs: demoAnchorMs,
            storeTimeZone,
          })
        : null,
    [useDummyData, demoAnchorMs, storeTimeZone]
  )

  const effectiveBills = useDummyData ? dummyDataset.bills : bills
  const effectiveEvents = useDummyData ? dummyDataset.events : events
  const effectiveEventDurations = useDummyData ? new Map() : eventDurations
  const effectiveBusinessDate = useDummyData
    ? dummyDataset.businessDate
    : businessDate
  const effectiveLoading = useDummyData ? false : loading
  const effectiveStats = useMemo(
    () => computeBillStats(effectiveBills),
    [effectiveBills]
  )

  // Ticker 1 detik aktif selama ada pesanan selesai untuk menjalankan countdown 1 menit otomatis hilang
  const hasAnyCompletedBill = effectiveStats.selesai > 0
  const doneClockNowMs = useLiveClock(hasAnyCompletedBill)

  // Sembunyikan otomatis pesanan selesai dari layar setelah countdown 1 menit berakhir
  const activeBoardBills = useMemo(
    () =>
      effectiveBills.filter((bill) => {
        if (bill.status !== STATUS_SELESAI) return true
        return !getCompletedHideCountdown(bill, doneClockNowMs).isExpired
      }),
    [effectiveBills, doneClockNowMs]
  )

  // Filter khusus mode mobile: hanya bill yang cocok dengan nomor meja pelanggan
  const mobileAllTableBills = useMemo(
    () =>
      isMobile && selectedMobileTable
        ? filterBillsByTableNumber(effectiveBills, selectedMobileTable)
        : [],
    [isMobile, selectedMobileTable, effectiveBills]
  )

  const mobileActiveTableBills = useMemo(
    () =>
      isMobile && selectedMobileTable
        ? filterBillsByTableNumber(activeBoardBills, selectedMobileTable)
        : [],
    [isMobile, selectedMobileTable, activeBoardBills]
  )

  const mobileCompletedHiddenCount = useMemo(
    () =>
      mobileAllTableBills.filter(
        (bill) =>
          bill.status === STATUS_SELESAI &&
          getCompletedHideCountdown(bill, doneClockNowMs).isExpired
      ).length,
    [mobileAllTableBills, doneClockNowMs]
  )

  const mobileVisibleBills = useMemo(
    () =>
      sortBillsByOrderTime(
        filterBillsByStatus(mobileActiveTableBills, activeFilter)
      ),
    [mobileActiveTableBills, activeFilter]
  )

  const handleSubmitMobileTable = useCallback((rawValue) => {
    const cleaned = String(rawValue ?? '').trim()
    if (!normalizeTableInput(cleaned)) {
      setTableInputError('Masukkan nomor meja terlebih dahulu.')
      return
    }
    setTableInputError(null)
    setSelectedMobileTable(cleaned)
    setTableInputDraft(cleaned)
    setActiveFilter('Semua')
    saveMobileTable(cleaned)
  }, [])

  const handleChangeMobileTable = useCallback(() => {
    setTableInputDraft(selectedMobileTable)
    setTableInputError(null)
    setSelectedMobileTable('')
    saveMobileTable('')
  }, [selectedMobileTable])

  // Pintasan keyboard Customer Display desktop (1-3 Filter, D Tema, B Rekap, R Riwayat, Esc Reset)
  useEffect(() => {
    if (isMobile) return undefined

    const handleKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const tag = event.target?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return

      const key = event.key.toLowerCase()
      if (key === '1') {
        setActiveFilter('Semua')
      } else if (key === '2') {
        setActiveFilter(STATUS_DALAM_PROSES)
      } else if (key === '3') {
        setActiveFilter(STATUS_SELESAI)
      } else if (key === 'd') {
        event.preventDefault()
        toggleTheme()
      } else if (key === 'b') {
        event.preventDefault()
        setSummaryOpen((prev) => !prev)
      } else if (key === 'r') {
        event.preventDefault()
        setHistoryOpen((prev) => !prev)
      } else if (key === 'escape') {
        setHighlightedItemName(null)
        setHistoryOpen(false)
        setActiveFilter('Semua')
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isMobile, toggleTheme])

  const visibleBills = useMemo(
    () => filterBillsByStatus(activeBoardBills, activeFilter),
    [activeBoardBills, activeFilter]
  )

  const orderedVisibleBills = useMemo(
    () => sortBillsByOrderTime(visibleBills),
    [visibleBills]
  )

  const columnCount = useMemo(() => {
    const usable = Math.max(0, containerWidth || 0)
    return Math.max(1, Math.min(4, Math.floor((usable + 14) / (220 + 14))))
  }, [containerWidth])

  // Batch pengukuran tinggi ResizeObserver per frame agar tidak memicu render berulang
  const pendingHeightsRef = useRef(new Map())
  const heightRafRef = useRef(null)

  useEffect(() => {
    const pendingMap = pendingHeightsRef.current
    return () => {
      if (heightRafRef.current !== null) {
        cancelAnimationFrame(heightRafRef.current)
        heightRafRef.current = null
      }
      pendingMap.clear()
    }
  }, [])

  const handleMeasureHeight = useCallback((billKey, pxHeight) => {
    pendingHeightsRef.current.set(billKey, pxHeight)
    if (heightRafRef.current !== null) return

    heightRafRef.current = requestAnimationFrame(() => {
      heightRafRef.current = null
      const batch = pendingHeightsRef.current
      if (batch.size === 0) return

      const entries = [...batch.entries()]
      batch.clear()

      setHeightsByKey((prev) => {
        let next = prev
        for (const [key, height] of entries) {
          const prevPx = next[key]
          if (prevPx == null || pxToGridH(prevPx) !== pxToGridH(height)) {
            if (next === prev) next = { ...prev }
            next[key] = height
          }
        }
        return next
      })
    })
  }, [])

  const gridLayout = useMemo(
    () =>
      buildSequentialGridItems(
        orderedVisibleBills,
        columnCount,
        (bill) =>
          pxToGridH(
            heightsByKey[bill.billKey] ?? estimateCustomerBillHeightPx(bill)
          ),
        DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD
      ),
    [orderedVisibleBills, columnCount, heightsByKey]
  )

  const completedBills = useMemo(
    () => effectiveBills.filter((bill) => bill.status === STATUS_SELESAI),
    [effectiveBills]
  )

  const handleToggleHighlight = useCallback((itemName) => {
    setHighlightedItemName((prev) => (prev === itemName ? null : itemName))
  }, [])

  const handleResetView = useCallback(() => {
    setHighlightedItemName(null)
    setHistoryOpen(false)
    setActiveFilter('Semua')
  }, [])

  const isOnline = useDummyData || connectionStatus === 'ONLINE'
  const dotModifier = isOnline
    ? 'expo-live-dot--online'
    : connectionStatus === 'CONNECTING'
      ? 'expo-live-dot--connecting'
      : 'expo-live-dot--offline'

  const connectionTitle = useDummyData
    ? 'Mode Preview Estimasi Dummy'
    : isOnline
      ? 'Realtime Online'
      : connectionStatus === 'CONNECTING'
        ? 'Menyambung ke Supabase'
        : 'Koneksi Terputus'

  // =========================================================================
  // MODE MOBILE (QR SCAN): Input Nomor Meja & Pantau Hanya Bill Meja Sendiri
  // =========================================================================
  if (isMobile) {
    const formattedSelectedTable = formatMobileTableDisplay(selectedMobileTable)

    return (
      <div className="expo-shell expo-cd-shell expo-cd-mobile-shell">
        <header className="expo-header expo-cd-mobile-header">
          <div className="expo-brand" title={connectionTitle}>
            <span
              className={`expo-live-dot ${dotModifier}`}
              role="status"
              aria-label={connectionTitle}
            />
            <h1 className="expo-brand__title expo-cd-mobile-brand">
              SARKOP · PESANAN
            </h1>
          </div>

          <div className="expo-cd-mobile-header__actions">
            {selectedMobileTable && (
              <>
                <span className="expo-cd-mobile-table-badge">
                  {formattedSelectedTable}
                </span>
                <button
                  type="button"
                  className="expo-tool-btn expo-cd-mobile-switch-btn"
                  onClick={handleChangeMobileTable}
                >
                  Ganti Meja
                </button>
              </>
            )}
            <button
              type="button"
              className="expo-tool-btn expo-tool-btn--icon"
              onClick={toggleTheme}
              aria-label={
                theme === 'light' ? 'Ganti ke mode gelap' : 'Ganti ke mode terang'
              }
              title={
                theme === 'light' ? 'Ganti ke mode gelap' : 'Ganti ke mode terang'
              }
            >
              <ThemeIcon theme={theme} />
            </button>
          </div>
        </header>

        <main
          className="expo-board expo-cd-mobile-board"
          aria-label="Status pesanan meja Anda"
        >
          {!useDummyData && errorMessage && (
            <div className="expo-banner expo-banner--error" role="alert">
              {errorMessage}
            </div>
          )}

          {!selectedMobileTable ? (
            <section
              className="expo-cd-mobile-gate"
              aria-label="Input nomor meja pelanggan"
            >
              <div className="expo-cd-mobile-gate__icon">
                <TablePinIcon />
              </div>

              <div className="expo-cd-mobile-gate__head">
                <h2 className="expo-cd-mobile-gate__title">
                  Masukkan Nomor Meja Anda
                </h2>
                <p className="expo-cd-mobile-gate__desc">
                  Masukkan nomor meja untuk memantau estimasi waktu dan status
                  pesanan khusus untuk meja Anda secara real-time.
                </p>
              </div>

              <form
                className="expo-cd-mobile-gate__form"
                onSubmit={(event) => {
                  event.preventDefault()
                  handleSubmitMobileTable(tableInputDraft)
                }}
                noValidate
              >
                <label className="expo-field">
                  <span className="expo-field__label">Nomor Meja</span>
                  <input
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    autoFocus
                    className="expo-field__input expo-cd-mobile-gate__input"
                    value={tableInputDraft}
                    onChange={(event) => {
                      setTableInputDraft(event.target.value)
                      if (tableInputError) setTableInputError(null)
                    }}
                    placeholder="Contoh: 04, 12, atau Take Away"
                    aria-invalid={Boolean(tableInputError)}
                  />
                </label>

                {tableInputError && (
                  <p className="expo-cd-mobile-gate__error" role="alert">
                    {tableInputError}
                  </p>
                )}

                <button
                  type="submit"
                  className="expo-tool-btn expo-tool-btn--primary expo-cd-mobile-gate__submit"
                >
                  Lihat Status Pesanan
                </button>

                <button
                  type="button"
                  className="expo-tool-btn expo-cd-mobile-gate__alt"
                  onClick={() => handleSubmitMobileTable('Take Away')}
                >
                  Saya Pesan Take Away
                </button>
              </form>

              <p className="expo-cd-mobile-gate__hint">
                Nomor meja tertera pada meja Anda atau pada struk pembayaran.
              </p>
            </section>
          ) : (
            <div className="expo-cd-mobile-content">
              <div className="expo-cd-mobile-summary">
                <div className="expo-cd-mobile-summary__info">
                  <span className="expo-cd-mobile-summary__eyebrow">
                    MONITORING MEJA ANDA
                  </span>
                  <strong className="expo-cd-mobile-summary__title">
                    {formattedSelectedTable}
                  </strong>
                </div>
                <span className="expo-cd-mobile-summary__count">
                  {mobileActiveTableBills.length} pesanan aktif
                </span>
              </div>

              <div
                className="expo-segmented expo-cd-segmented expo-cd-mobile-filters"
                role="group"
                aria-label="Filter status pesanan meja Anda"
              >
                {CUSTOMER_FILTER_OPTIONS.map((option) => {
                  const isActive = activeFilter === option.key
                  return (
                    <button
                      key={option.key}
                      type="button"
                      className={`expo-seg-btn ${
                        isActive ? 'expo-seg-btn--active' : ''
                      }`}
                      aria-pressed={isActive}
                      onClick={() => setActiveFilter(option.key)}
                    >
                      <span>{option.label}</span>
                    </button>
                  )
                })}
              </div>

              {effectiveLoading ? (
                <div className="expo-empty expo-cd-mobile-empty">
                  <div className="expo-empty__icon">
                    <TicketEmptyIcon />
                  </div>
                  <p className="expo-empty__title">
                    Memuat pesanan {formattedSelectedTable}
                  </p>
                  <p className="expo-empty__desc">
                    TANGGAL BISNIS {effectiveBusinessDate}
                  </p>
                </div>
              ) : mobileVisibleBills.length === 0 ? (
                <div className="expo-empty expo-cd-mobile-empty">
                  <div className="expo-empty__icon">
                    <TicketEmptyIcon />
                  </div>
                  <p className="expo-empty__title">
                    {mobileActiveTableBills.length === 0
                      ? mobileCompletedHiddenCount > 0
                        ? `Pesanan ${formattedSelectedTable} sudah selesai`
                        : `Belum ada pesanan aktif untuk ${formattedSelectedTable}`
                      : `Tidak ada pesanan pada filter "${
                          CUSTOMER_FILTER_OPTIONS.find(
                            (o) => o.key === activeFilter
                          )?.label || activeFilter
                        }"`}
                  </p>
                  <p className="expo-empty__desc">
                    {mobileActiveTableBills.length === 0 &&
                    mobileCompletedHiddenCount > 0
                      ? 'TERIMA KASIH, PESANAN SELESAI TELAH OTOMATIS DITUTUP'
                      : 'PASTIKAN NOMOR MEJA SESUAI STRUK ATAU TUNGGU PESANAN MASUK'}
                  </p>
                  <button
                    type="button"
                    className="expo-tool-btn expo-empty__action"
                    onClick={handleChangeMobileTable}
                  >
                    Ganti Nomor Meja
                  </button>
                </div>
              ) : (
                <div className="expo-cd-mobile-list">
                  {mobileVisibleBills.map((bill) => (
                    <CustomerBillCard
                      key={bill.billKey}
                      bill={bill}
                      nowMs={doneClockNowMs}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    )
  }

  // =========================================================================
  // MODE DESKTOP / MONITOR TV: Papan Estimasi Pesanan Customer Lengkap
  // =========================================================================
  return (
    <div className="expo-shell expo-cd-shell">
      <header className="expo-header expo-cd-header">
        <div className="expo-header__left expo-cd-header__left">
          <div className="expo-brand" title={connectionTitle}>
            <span
              className={`expo-live-dot ${dotModifier}`}
              role="status"
              aria-label={connectionTitle}
            />
            <h1 className="expo-brand__title expo-cd-brand__title">
              SARKOP - ESTIMASI PESANAN CUSTOMER
            </h1>
          </div>

          <div
            className="expo-segmented expo-cd-segmented"
            role="group"
            aria-label="Filter status estimasi pesanan"
          >
            {CUSTOMER_FILTER_OPTIONS.map((option) => {
              const isActive = activeFilter === option.key
              return (
                <button
                  key={option.key}
                  type="button"
                  className={`expo-seg-btn ${
                    isActive ? 'expo-seg-btn--active' : ''
                  }`}
                  aria-pressed={isActive}
                  onClick={() => setActiveFilter(option.key)}
                >
                  <span>{option.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="expo-header__right expo-cd-header__right">
          <div className="expo-cd-header-stats">
            <LiveStatsStrip bills={effectiveBills} stats={effectiveStats} />
          </div>
        </div>
      </header>

      <div className="expo-cd-subbar" aria-label="Ringkasan statistik pesanan">
        <LiveStatsStrip bills={effectiveBills} stats={effectiveStats} />
      </div>

      <div className="expo-workspace">
        <main
          className="expo-board"
          aria-label="Papan estimasi pesanan pelanggan"
        >
          {!useDummyData && errorMessage && (
            <div className="expo-banner expo-banner--error" role="alert">
              {errorMessage}
            </div>
          )}

          {!useDummyData && !errorMessage && rlsWarning && (
            <div className="expo-banner expo-banner--warning" role="status">
              {rlsWarning}
            </div>
          )}

          {highlightedItemName && (
            <div className="expo-highlight-bar" role="status">
              <span className="expo-highlight-bar__text">
                Highlight: <strong>{highlightedItemName}</strong>
              </span>
              <button
                type="button"
                className="expo-highlight-bar__btn"
                onClick={() => setHighlightedItemName(null)}
              >
                Reset (Esc)
              </button>
            </div>
          )}

          <div ref={containerRef} className="expo-rgl-wrap">
            {effectiveLoading ? (
              <div className="expo-empty">
                <div className="expo-empty__icon">
                  <TicketEmptyIcon />
                </div>
                <p className="expo-empty__title">Memuat estimasi pesanan</p>
                <p className="expo-empty__desc">
                  TANGGAL BISNIS {effectiveBusinessDate}
                </p>
              </div>
            ) : visibleBills.length === 0 ? (
              <div className="expo-empty">
                <div className="expo-empty__icon">
                  <TicketEmptyIcon />
                </div>
                <p className="expo-empty__title">
                  {activeBoardBills.length === 0
                    ? 'Belum ada pesanan aktif saat ini'
                    : `Tidak ada pesanan pada filter "${
                        CUSTOMER_FILTER_OPTIONS.find(
                          (o) => o.key === activeFilter
                        )?.label || activeFilter
                      }"`}
                </p>
                <p className="expo-empty__desc">
                  TANGGAL BISNIS {effectiveBusinessDate}
                </p>
                {!useDummyData && effectiveBills.length === 0 && (
                  <button
                    type="button"
                    className="expo-tool-btn expo-empty__action"
                    onClick={() => setDemoMode(true)}
                  >
                    Tampilkan Preview Dummy
                  </button>
                )}
              </div>
            ) : (
              gridMounted && (
                <GridLayout
                  className="expo-rgl-layout"
                  width={containerWidth}
                  layout={gridLayout}
                  gridConfig={{
                    cols: columnCount,
                    rowHeight: GRID_ROW_HEIGHT,
                    margin: GRID_MARGIN,
                    containerPadding: [0, 0],
                  }}
                  dragConfig={{ enabled: false }}
                  resizeConfig={{ enabled: false }}
                  compactor={fastVerticalCompactor}
                >
                  {orderedVisibleBills.map((bill) => {
                    const matchesHighlight = highlightedItemName
                      ? bill.items.some(
                          (item) => item.item_name === highlightedItemName
                        )
                      : false

                    return (
                      <div key={bill.billKey} className="expo-rgl-item">
                        <MeasuredCustomerTile
                          billKey={bill.billKey}
                          onMeasureHeight={handleMeasureHeight}
                        >
                          <CustomerBillCard
                            bill={bill}
                            nowMs={doneClockNowMs}
                            highlightedItemName={highlightedItemName}
                            isHighlighted={
                              Boolean(highlightedItemName) && matchesHighlight
                            }
                            isDimmed={
                              Boolean(highlightedItemName) && !matchesHighlight
                            }
                          />
                        </MeasuredCustomerTile>
                      </div>
                    )
                  })}
                </GridLayout>
              )
            )}
          </div>
        </main>

        <CustomerProductionSidebar
          bills={activeBoardBills}
          isOpen={summaryOpen}
          storeTimeZone={storeTimeZone}
          highlightedItemName={highlightedItemName}
          onSelectItem={handleToggleHighlight}
        />
      </div>

      <footer
        className="expo-footer expo-cd-footer"
        aria-label="Pintasan tampilan customer display dan target estimasi"
      >
        <div className="expo-shortcuts">
          <span className="expo-shortcut">
            <button
              type="button"
              className="expo-kbd expo-cd-kbd-btn"
              onClick={() => setActiveFilter('Semua')}
              aria-label="Filter Semua Menu"
            >
              1
            </button>
            <button
              type="button"
              className="expo-kbd expo-cd-kbd-btn"
              onClick={() => setActiveFilter(STATUS_DALAM_PROSES)}
              aria-label="Filter Sedang Diproses"
            >
              2
            </button>
            <button
              type="button"
              className="expo-kbd expo-cd-kbd-btn"
              onClick={() => setActiveFilter(STATUS_SELESAI)}
              aria-label="Filter Estimasi Selesai"
            >
              3
            </button>
            <span>Filter</span>
          </span>

          <button
            type="button"
            className="expo-shortcut expo-cd-shortcut-btn"
            onClick={toggleTheme}
          >
            <span className="expo-kbd">D</span>
            <span>Tema</span>
          </button>

          <button
            type="button"
            className="expo-shortcut expo-cd-shortcut-btn"
            onClick={() => setSummaryOpen((prev) => !prev)}
          >
            <span className="expo-kbd">B</span>
            <span>Rekap</span>
          </button>

          <button
            type="button"
            className="expo-shortcut expo-cd-shortcut-btn"
            onClick={() => setHistoryOpen((prev) => !prev)}
          >
            <span className="expo-kbd">R</span>
            <span>Riwayat</span>
          </button>

          <button
            type="button"
            className="expo-shortcut expo-cd-shortcut-btn"
            onClick={handleResetView}
          >
            <span className="expo-kbd">Esc</span>
            <span>Reset</span>
          </button>
        </div>

        <div className="expo-footer__right">
          {demoMode && isConfigured ? (
            <button
              type="button"
              className="expo-highlight-bar__btn"
              onClick={() => setDemoMode(false)}
            >
              Keluar Preview Dummy
            </button>
          ) : (
            <span>
              {useDummyData
                ? `${effectiveBusinessDate} · PREVIEW DUMMY`
                : effectiveBusinessDate}
            </span>
          )}
          <span className="expo-footer__target">ESTIMASI TARGET: 15:00</span>
        </div>
      </footer>

      <HistoryDrawer
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        completedBills={completedBills}
        storeTimeZone={storeTimeZone}
        events={effectiveEvents}
        eventDurations={effectiveEventDurations}
      />
    </div>
  )
}
