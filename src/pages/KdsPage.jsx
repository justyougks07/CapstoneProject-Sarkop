import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import GridLayout, { useContainerWidth, verticalCompactor } from 'react-grid-layout'
import 'react-grid-layout/css/styles.css'
import 'react-resizable/css/styles.css'
import KdsHeader from '../components/KdsHeader.jsx'
import BillCard from '../components/BillCard.jsx'
import AllDaySummary from '../components/AllDaySummary.jsx'
import HistoryDrawer from '../components/HistoryDrawer.jsx'
import { useKdsOrders } from '../hooks/useKdsOrders.js'
import { useTheme } from '../hooks/useTheme.js'
import {
  buildSequentialGridItems,
  filterBillsByStatus,
  STATUS_DALAM_PROSES,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import {
  formatElapsedSla,
  getElapsedSeconds,
  SLA_TARGET_SECONDS,
} from '../utils/sla.js'
import { playCompletedChime, playNewOrderChime } from '../utils/sound.js'

const GRID_ROW_HEIGHT = 4
const GRID_MARGIN = [14, 14]
const GRID_UNIT_STEP = GRID_ROW_HEIGHT + GRID_MARGIN[1]

function pxToGridH(px) {
  return Math.max(6, Math.ceil((px + GRID_MARGIN[1]) / GRID_UNIT_STEP))
}

function estimateBillHeightPx(bill) {
  return 120 + bill.items.length * 52
}

function MeasuredBillTile({ billKey, onMeasureHeight, children }) {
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
}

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

export default function KdsPage({ userEmail, onSignOut, onSessionExpired }) {
  const { theme, toggleTheme } = useTheme()
  const [activeFilter, setActiveFilter] = useState(STATUS_DALAM_PROSES)
  const [summaryOpen, setSummaryOpen] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [highlightedItemName, setHighlightedItemName] = useState(null)
  const [manualOrder, setManualOrder] = useState([])
  const [heightsByKey, setHeightsByKey] = useState({})
  const [draggedBillKey, setDraggedBillKey] = useState(null)

  const {
    width: containerWidth,
    containerRef,
    mounted: gridMounted,
  } = useContainerWidth()

  useEffect(() => {
    try {
      localStorage.removeItem('sarkop.kds.rglPositions')
      localStorage.removeItem('sarkop.kds.billOrder')
    } catch {
      // Abaikan kegagalan storage
    }
    return () => {
      document.body.classList.remove('expo-no-select')
    }
  }, [])

  const {
    businessDate,
    storeTimeZone,
    nowMs,
    bills,
    events,
    eventDurations,
    stats,
    uniqueStoreCount,
    loading,
    errorMessage,
    rlsWarning,
    connectionStatus,
    pendingItemKeys,
    pendingBillKeys,
    isConfigured,
    toggleItemVerification,
    advanceItemNext,
    completeItem,
    undoItemCompletion,
    completeBill,
  } = useKdsOrders({ onSessionExpired })

  // Audio feedback saat ada pesanan baru atau bill mencapai Selesai (setelah snapshot awal)
  const prevBillStatusRef = useRef(null)
  useEffect(() => {
    if (loading) return
    const nextMap = new Map(bills.map((b) => [b.billKey, b.status]))

    if (prevBillStatusRef.current !== null && soundEnabled) {
      let hasNewOrder = false
      let hasNewlyCompleted = false

      for (const [key, status] of nextMap.entries()) {
        const prevStatus = prevBillStatusRef.current.get(key)
        if (!prevStatus) {
          hasNewOrder = true
        } else if (prevStatus !== STATUS_SELESAI && status === STATUS_SELESAI) {
          hasNewlyCompleted = true
        }
      }

      if (hasNewOrder) {
        playNewOrderChime()
      } else if (hasNewlyCompleted) {
        playCompletedChime()
      }
    }

    prevBillStatusRef.current = nextMap
  }, [bills, loading, soundEnabled])

  // Pintasan keyboard KDS Bump Bar (1-3 Filter, D Tema, B Rekap, R Riwayat, Esc Reset)
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const tag = event.target?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return

      const key = event.key.toLowerCase()
      if (key === 'd') {
        event.preventDefault()
        toggleTheme()
      } else if (key === 'b') {
        event.preventDefault()
        setSummaryOpen((prev) => !prev)
      } else if (key === 'r') {
        event.preventDefault()
        setHistoryOpen((prev) => !prev)
      } else if (key === '1') {
        setActiveFilter('Semua')
      } else if (key === '2') {
        setActiveFilter(STATUS_DALAM_PROSES)
      } else if (key === '3') {
        setActiveFilter(STATUS_SELESAI)
      } else if (key === 'escape') {
        setHighlightedItemName(null)
        setHistoryOpen(false)
        setActiveFilter(STATUS_DALAM_PROSES)
        setManualOrder([])
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [toggleTheme])

  const visibleBills = useMemo(
    () => filterBillsByStatus(bills, activeFilter),
    [bills, activeFilter]
  )

  const orderedVisibleBills = useMemo(() => {
    if (manualOrder.length === 0) return visibleBills
    const orderMap = new Map(manualOrder.map((key, idx) => [key, idx]))
    return [...visibleBills].sort((a, b) => {
      const idxA = orderMap.has(a.billKey)
        ? orderMap.get(a.billKey)
        : Number.MAX_SAFE_INTEGER
      const idxB = orderMap.has(b.billKey)
        ? orderMap.get(b.billKey)
        : Number.MAX_SAFE_INTEGER
      if (idxA !== idxB) return idxA - idxB
      return 0
    })
  }, [visibleBills, manualOrder])

  const columnCount = useMemo(() => {
    const usable = Math.max(0, containerWidth || 0)
    return Math.max(1, Math.min(4, Math.floor((usable + 14) / (260 + 14))))
  }, [containerWidth])

  const handleMeasureHeight = useCallback((billKey, pxHeight) => {
    setHeightsByKey((prev) => {
      const prevPx = prev[billKey]
      if (prevPx != null && pxToGridH(prevPx) === pxToGridH(pxHeight)) {
        return prev
      }
      return { ...prev, [billKey]: pxHeight }
    })
  }, [])

  // Susun layout grid berurutan kiri-ke-kanan sesuai urutan pesanan masuk + verticalCompactor
  const gridLayout = useMemo(() => {
    const rawItems = buildSequentialGridItems(
      orderedVisibleBills,
      columnCount,
      (bill) => pxToGridH(heightsByKey[bill.billKey] ?? estimateBillHeightPx(bill))
    )
    return verticalCompactor.compact(rawItems, columnCount)
  }, [orderedVisibleBills, columnCount, heightsByKey])

  const handleRglDragStart = useCallback((_layout, oldItem, newItem) => {
    const activeKey = newItem?.i || oldItem?.i || null
    setDraggedBillKey(activeKey)
    window.getSelection?.()?.removeAllRanges?.()
    document.body.classList.add('expo-no-select')
  }, [])

  const handleRglDragStop = useCallback((finalLayout, oldItem, newItem) => {
    setDraggedBillKey(null)
    document.body.classList.remove('expo-no-select')
    if (oldItem && newItem && (oldItem.x !== newItem.x || oldItem.y !== newItem.y)) {
      const sorted = [...finalLayout].sort((a, b) => a.y - b.y || a.x - b.x)
      setManualOrder(sorted.map((item) => item.i))
    }
  }, [])

  const completedBills = useMemo(
    () => bills.filter((bill) => bill.status === STATUS_SELESAI),
    [bills]
  )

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

  const handleToggleHighlight = (itemName) => {
    setHighlightedItemName((prev) => (prev === itemName ? null : itemName))
  }

  return (
    <div className="expo-shell">
      <KdsHeader
        connectionStatus={connectionStatus}
        nowMs={nowMs}
        storeTimeZone={storeTimeZone}
        activeFilter={activeFilter}
        onChangeFilter={setActiveFilter}
        stats={stats}
        lateCount={lateCount}
        avgLabel={avgLabel}
        soundEnabled={soundEnabled}
        onToggleSound={() => setSoundEnabled((prev) => !prev)}
        theme={theme}
        onToggleTheme={toggleTheme}
        summaryOpen={summaryOpen}
        onToggleSummary={() => setSummaryOpen((prev) => !prev)}
        onOpenHistory={() => setHistoryOpen(true)}
        userEmail={userEmail}
        onSignOut={onSignOut}
      />

      <div className="expo-workspace">
        <main
          className="expo-board"
          aria-label="Papan tiket pesanan dapur"
        >
          {!isConfigured && (
            <div className="expo-banner expo-banner--warning" role="alert">
              <strong>Konfigurasi Supabase belum diisi.</strong> Lengkapi{' '}
              <code>VITE_SUPABASE_URL</code> dan{' '}
              <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> di file{' '}
              <code>.env</code> (lihat <code>.env.example</code>) lalu mulai
              ulang server dev.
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

          {highlightedItemName && (
            <div className="expo-highlight-bar" role="status">
              <span className="expo-highlight-bar__text">
                Highlight:{' '}
                <strong>{highlightedItemName}</strong>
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
            {loading ? (
              <div className="expo-empty">
                <div className="expo-empty__icon">
                  <TicketEmptyIcon />
                </div>
                <p className="expo-empty__title">Memuat antrean pesanan</p>
                <p className="expo-empty__desc">TANGGAL BISNIS {businessDate}</p>
              </div>
            ) : visibleBills.length === 0 ? (
              <div className="expo-empty">
                <div className="expo-empty__icon">
                  <TicketEmptyIcon />
                </div>
                <p className="expo-empty__title">
                  {bills.length === 0
                    ? 'Belum ada pesanan masuk'
                    : `Tidak ada bill dengan status "${activeFilter}"`}
                </p>
                <p className="expo-empty__desc">TANGGAL BISNIS {businessDate}</p>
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
                  dragConfig={{
                    enabled: true,
                    handle: '.expo-drag-handle',
                    bounded: false,
                    threshold: 3,
                    allowMobileScroll: true,
                    enableUserSelectHack: false,
                  }}
                  resizeConfig={{ enabled: false }}
                  compactor={verticalCompactor}
                  onDragStart={handleRglDragStart}
                  onDragStop={handleRglDragStop}
                >
                  {orderedVisibleBills.map((bill) => {
                    const matchesHighlight = highlightedItemName
                      ? bill.items.some(
                          (item) => item.item_name === highlightedItemName
                        )
                      : false

                    return (
                      <div key={bill.billKey} className="expo-rgl-item">
                        <MeasuredBillTile
                          billKey={bill.billKey}
                          onMeasureHeight={handleMeasureHeight}
                        >
                          <BillCard
                            bill={bill}
                            nowMs={nowMs}
                            storeTimeZone={storeTimeZone}
                            showStoreTag={uniqueStoreCount > 1}
                            pendingItemKeys={pendingItemKeys}
                            isBillPending={pendingBillKeys.has(bill.billKey)}
                            onToggleItem={toggleItemVerification}
                            onAdvanceItemNext={advanceItemNext}
                            onCompleteItem={completeItem}
                            onUndoCompleteItem={undoItemCompletion}
                            onCompleteBill={completeBill}
                            showReorderHandle
                            isDragged={draggedBillKey === bill.billKey}
                            highlightedItemName={highlightedItemName}
                            isHighlighted={
                              Boolean(highlightedItemName) && matchesHighlight
                            }
                            isDimmed={
                              Boolean(highlightedItemName) && !matchesHighlight
                            }
                          />
                        </MeasuredBillTile>
                      </div>
                    )
                  })}
                </GridLayout>
              )
            )}
          </div>
        </main>

        <AllDaySummary
          bills={bills}
          isOpen={summaryOpen}
          storeTimeZone={storeTimeZone}
          highlightedItemName={highlightedItemName}
          onSelectItem={handleToggleHighlight}
        />
      </div>

      <footer
        className="expo-footer"
        aria-label="Pintasan keyboard dan target SLA"
      >
        <div className="expo-shortcuts">
          <span className="expo-shortcut">
            <kbd className="expo-kbd">1</kbd>
            <kbd className="expo-kbd">2</kbd>
            <kbd className="expo-kbd">3</kbd>
            <span>Filter</span>
          </span>
          <span className="expo-shortcut">
            <kbd className="expo-kbd">D</kbd>
            <span>Tema</span>
          </span>
          <span className="expo-shortcut">
            <kbd className="expo-kbd">B</kbd>
            <span>Rekap</span>
          </span>
          <span className="expo-shortcut">
            <kbd className="expo-kbd">R</kbd>
            <span>Riwayat</span>
          </span>
          <span className="expo-shortcut">
            <kbd className="expo-kbd">Esc</kbd>
            <span>Reset</span>
          </span>
        </div>

        <div className="expo-footer__right">
          <span>{businessDate}</span>
          <span className="expo-footer__target">SLA TARGET: 12:00</span>
        </div>
      </footer>

      <HistoryDrawer
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        completedBills={completedBills}
        nowMs={nowMs}
        storeTimeZone={storeTimeZone}
        events={events}
        eventDurations={eventDurations}
      />
    </div>
  )
}
