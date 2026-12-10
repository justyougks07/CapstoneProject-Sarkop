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
  buildBills,
  computeBillStats,
  filterBillsByStatus,
  STATUS_DALAM_PROSES,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import {
  formatElapsedSla,
  getElapsedSeconds,
  SLA_TARGET_SECONDS,
} from '../utils/sla.js'
import { createSimulatedOrder, SIM_STORE_ID } from '../utils/simOrders.js'
import { playCompletedChime, playNewOrderChime } from '../utils/sound.js'

const RGL_POSITIONS_STORAGE_KEY = 'sarkop.kds.rglPositions'
const GRID_ROW_HEIGHT = 4
const GRID_MARGIN = [14, 14]
const GRID_UNIT_STEP = GRID_ROW_HEIGHT + GRID_MARGIN[1]

function pxToGridH(px) {
  return Math.max(6, Math.ceil((px + GRID_MARGIN[1]) / GRID_UNIT_STEP))
}

function estimateBillHeightPx(bill) {
  const cancelledRows = bill.cancelledItems?.length
    ? 44 + bill.cancelledItems.length * 26
    : 0
  return 132 + bill.items.length * 64 + cancelledRows
}

function loadSavedGridPositions() {
  try {
    const raw = localStorage.getItem(RGL_POSITIONS_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    if (
      parsed &&
      typeof parsed.cols === 'number' &&
      parsed.items &&
      typeof parsed.items === 'object'
    ) {
      return parsed
    }
    return { cols: 0, items: {} }
  } catch {
    return { cols: 0, items: {} }
  }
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
  const [savedGridPositions, setSavedGridPositions] = useState(
    loadSavedGridPositions
  )
  const [heightsByKey, setHeightsByKey] = useState({})
  const [draggedBillKey, setDraggedBillKey] = useState(null)

  const {
    width: containerWidth,
    containerRef,
    mounted: gridMounted,
  } = useContainerWidth()

  useEffect(() => {
    return () => {
      document.body.classList.remove('expo-no-select')
    }
  }, [])

  // State lokal khusus pesanan simulasi (tetap in-memory, tidak menulis ke Supabase)
  const [simTransactions, setSimTransactions] = useState([])
  const [simItems, setSimItems] = useState([])
  const [simVerifiedMap, setSimVerifiedMap] = useState(() => new Map())
  const simCounterRef = useRef(0)

  const {
    businessDate,
    storeTimeZone,
    nowMs,
    bills: liveBills,
    events,
    eventDurations,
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

  const handleAddSimulatedOrder = useCallback(() => {
    simCounterRef.current += 1
    const { transaction, items } = createSimulatedOrder(
      simCounterRef.current,
      businessDate
    )
    setSimTransactions((prev) => [...prev, transaction])
    setSimItems((prev) => [...prev, ...items])
  }, [businessDate])

  const simBills = useMemo(
    () =>
      buildBills({
        transactions: simTransactions,
        items: simItems,
        verifiedMap: simVerifiedMap,
        nowMs,
      }),
    [simTransactions, simItems, simVerifiedMap, nowMs]
  )

  // Gabungkan pesanan live Supabase + pesanan simulasi lokal dengan urutan yang konsisten
  const bills = useMemo(() => {
    if (simBills.length === 0) return liveBills
    return [...liveBills, ...simBills].sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === STATUS_DALAM_PROSES ? -1 : 1
      }
      if (a.status === STATUS_DALAM_PROSES) {
        if (a.occurredAtMs !== b.occurredAtMs) {
          return a.occurredAtMs - b.occurredAtMs
        }
        return String(a.transactionCode).localeCompare(String(b.transactionCode))
      }
      return (
        (b.verificationCompletedAtMs ?? b.occurredAtMs) -
        (a.verificationCompletedAtMs ?? a.occurredAtMs)
      )
    })
  }, [liveBills, simBills])

  const stats = useMemo(() => computeBillStats(bills), [bills])

  const uniqueStoreCount = useMemo(() => {
    const realIds = new Set(
      bills.filter((b) => b.storeId !== SIM_STORE_ID).map((b) => b.storeId)
    )
    return realIds.size
  }, [bills])

  const handleToggleItem = useCallback(
    (bill, item) => {
      if (bill.storeId === SIM_STORE_ID) {
        if (bill.status === STATUS_SELESAI) return
        setSimVerifiedMap((prev) => {
          const next = new Map(prev)
          if (item.isVerified) {
            next.delete(item.itemKey)
          } else {
            next.set(item.itemKey, new Date().toISOString())
          }
          return next
        })
        return
      }
      toggleItemVerification(bill, item)
    },
    [toggleItemVerification]
  )

  const handleCompleteItem = useCallback(
    (bill, item) => {
      if (bill.storeId === SIM_STORE_ID) {
        if (bill.status === STATUS_SELESAI) return
        setSimVerifiedMap((prev) => {
          if (prev.has(item.itemKey)) return prev
          const next = new Map(prev)
          next.set(item.itemKey, new Date().toISOString())
          return next
        })
        return
      }
      completeItem(bill, item)
    },
    [completeItem]
  )

  const handleUndoCompleteItem = useCallback(
    (bill, item) => {
      if (bill.storeId === SIM_STORE_ID) {
        setSimVerifiedMap((prev) => {
          if (!prev.has(item.itemKey)) return prev
          const next = new Map(prev)
          next.delete(item.itemKey)
          return next
        })
        return
      }
      undoItemCompletion(bill, item)
    },
    [undoItemCompletion]
  )

  const handleCompleteBill = useCallback(
    (bill) => {
      if (bill.storeId === SIM_STORE_ID) {
        if (bill.status === STATUS_SELESAI) return
        const nowIso = new Date().toISOString()
        setSimVerifiedMap((prev) => {
          const next = new Map(prev)
          for (const item of bill.items) {
            if (!item.isVerified) {
              next.set(item.itemKey, nowIso)
            }
          }
          return next
        })
        return
      }
      completeBill(bill)
    },
    [completeBill]
  )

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

  // Pintasan keyboard KDS Bump Bar (1-3 Filter, N Simulasi, D Tema, B Rekap, R Riwayat, Esc Reset)
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const tag = event.target?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return

      const key = event.key.toLowerCase()
      if (key === 'n') {
        event.preventDefault()
        handleAddSimulatedOrder()
      } else if (key === 'd') {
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
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [toggleTheme, handleAddSimulatedOrder])

  const visibleBills = useMemo(
    () => filterBillsByStatus(bills, activeFilter),
    [bills, activeFilter]
  )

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

  // Susun layout grid dengan react-grid-layout + verticalCompactor (tanpa celah kosong)
  const gridLayout = useMemo(() => {
    const colBottoms = new Array(columnCount).fill(0)
    const canReuseSaved = savedGridPositions.cols === columnCount
    const rawItems = []
    const unplaced = []

    for (const bill of visibleBills) {
      const h = pxToGridH(
        heightsByKey[bill.billKey] ?? estimateBillHeightPx(bill)
      )
      const saved = canReuseSaved ? savedGridPositions.items[bill.billKey] : null

      if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
        const clampedX = Math.max(0, Math.min(columnCount - 1, saved.x))
        const clampedY = Math.max(0, saved.y)
        colBottoms[clampedX] = Math.max(colBottoms[clampedX], clampedY + h)
        rawItems.push({
          i: bill.billKey,
          x: clampedX,
          y: clampedY,
          w: 1,
          h,
        })
      } else {
        unplaced.push({ bill, h })
      }
    }

    for (const { bill, h } of unplaced) {
      let bestCol = 0
      for (let c = 1; c < columnCount; c++) {
        if (colBottoms[c] < colBottoms[bestCol]) {
          bestCol = c
        }
      }
      rawItems.push({
        i: bill.billKey,
        x: bestCol,
        y: colBottoms[bestCol],
        w: 1,
        h,
      })
      colBottoms[bestCol] += h
    }

    return verticalCompactor.compact(rawItems, columnCount)
  }, [visibleBills, columnCount, heightsByKey, savedGridPositions])

  const handleRglDragStart = useCallback((_layout, oldItem, newItem) => {
    const activeKey = newItem?.i || oldItem?.i || null
    setDraggedBillKey(activeKey)
    window.getSelection?.()?.removeAllRanges?.()
    document.body.classList.add('expo-no-select')
  }, [])

  const handleRglDragStop = useCallback(
    (finalLayout) => {
      setDraggedBillKey(null)
      document.body.classList.remove('expo-no-select')
      const nextItems = {}
      for (const item of finalLayout) {
        nextItems[item.i] = { x: item.x, y: item.y }
      }
      setSavedGridPositions((prev) => {
        const baseItems = prev.cols === columnCount ? prev.items : {}
        const nextSaved = {
          cols: columnCount,
          items: { ...baseItems, ...nextItems },
        }
        try {
          localStorage.setItem(
            RGL_POSITIONS_STORAGE_KEY,
            JSON.stringify(nextSaved)
          )
        } catch {
          // Abaikan kegagalan storage kuota
        }
        return nextSaved
      })
    },
    [columnCount]
  )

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
        onAddSimulatedOrder={handleAddSimulatedOrder}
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
                <p className="expo-empty__desc">
                  {bills.length === 0
                    ? `TANGGAL BISNIS ${businessDate} · KLIK + SIMULASI ATAU TEKAN N`
                    : `TANGGAL BISNIS ${businessDate}`}
                </p>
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
                  {visibleBills.map((bill) => {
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
                            showStoreTag={
                              uniqueStoreCount > 1 &&
                              bill.storeId !== SIM_STORE_ID
                            }
                            pendingItemKeys={pendingItemKeys}
                            isBillPending={pendingBillKeys.has(bill.billKey)}
                            onToggleItem={handleToggleItem}
                            onAdvanceItemNext={advanceItemNext}
                            onCompleteItem={handleCompleteItem}
                            onUndoCompleteItem={handleUndoCompleteItem}
                            onCompleteBill={handleCompleteBill}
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
            <kbd className="expo-kbd">N</kbd>
            <span>Simulasi</span>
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
