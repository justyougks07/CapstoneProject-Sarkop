import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import GridLayout, { useContainerWidth } from 'react-grid-layout'
import { fastVerticalCompactor } from 'react-grid-layout/extras'
import 'react-grid-layout/css/styles.css'
import 'react-resizable/css/styles.css'
import { LiveStatsStrip } from '../components/KdsHeader.jsx'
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
  getCompletedHideCountdown,
} from '../utils/customerEstimate.js'

const GRID_ROW_HEIGHT = 4
const GRID_MARGIN = [14, 14]
const GRID_UNIT_STEP = GRID_ROW_HEIGHT + GRID_MARGIN[1]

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

function hasDemoQueryParam() {
  if (typeof window === 'undefined') return false
  try {
    const params = new URLSearchParams(window.location.search)
    return params.get('demo') === '1' || params.get('demo') === 'true'
  } catch {
    return false
  }
}

export default function CustomerDisplayPage({
  onSessionExpired,
  initialDemoMode = false,
}) {
  const { toggleTheme } = useTheme()
  const [activeFilter, setActiveFilter] = useState('Semua')
  const [summaryOpen, setSummaryOpen] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [highlightedItemName, setHighlightedItemName] = useState(null)
  const [heightsByKey, setHeightsByKey] = useState({})
  const [demoMode, setDemoMode] = useState(
    () => Boolean(initialDemoMode) || hasDemoQueryParam()
  )
  const [demoAnchorMs] = useState(() => Date.now())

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

  // Pintasan keyboard Customer Display (1-3 Filter, D Tema, B Rekap, R Riwayat, Esc Reset)
  useEffect(() => {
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
  }, [toggleTheme])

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
