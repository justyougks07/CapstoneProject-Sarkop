import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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

export default function KdsPage() {
  const { theme, toggleTheme } = useTheme()
  const [activeFilter, setActiveFilter] = useState('Semua')
  const [activeStation, setActiveStation] = useState('Semua')
  const [summaryOpen, setSummaryOpen] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [highlightedItemName, setHighlightedItemName] = useState(null)

  // State lokal khusus pesanan simulasi (tidak menyentuh Supabase Core/Non-Core)
  const [simTransactions, setSimTransactions] = useState([])
  const [simItems, setSimItems] = useState([])
  const [simVerifiedMap, setSimVerifiedMap] = useState(() => new Map())
  const simCounterRef = useRef(0)

  const {
    businessDate,
    setBusinessDate,
    availableDates,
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
    setItemStatus,
    advanceBillNext,
  } = useKdsOrders()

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
        return a.occurredAtMs - b.occurredAtMs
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
        setActiveFilter('Semua')
        setActiveStation('Semua')
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [toggleTheme, handleAddSimulatedOrder])

  const availableStations = useMemo(() => {
    const set = new Set()
    for (const bill of bills) {
      for (const item of bill.items) {
        if (typeof item.category === 'string' && item.category.trim()) {
          set.add(item.category.trim())
        }
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [bills])

  const effectiveStation =
    activeStation === 'Semua' || availableStations.includes(activeStation)
      ? activeStation
      : 'Semua'

  const visibleBills = useMemo(() => {
    const byStatus = filterBillsByStatus(bills, activeFilter)
    if (effectiveStation === 'Semua') return byStatus
    return byStatus.filter((bill) =>
      bill.items.some(
        (item) =>
          typeof item.category === 'string' &&
          item.category.trim() === effectiveStation
      )
    )
  }, [bills, activeFilter, effectiveStation])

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
        businessDate={businessDate}
        onChangeBusinessDate={setBusinessDate}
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
      />

      <div className="expo-workspace">
        <main className="expo-board" aria-label="Papan tiket pesanan dapur">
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
                Menyorot tiket dengan menu:{' '}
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

          {availableStations.length > 1 && (
            <div className="expo-station-bar" aria-label="Filter station kategori">
              <button
                type="button"
                className={`expo-station-pill ${
                  effectiveStation === 'Semua'
                    ? 'expo-station-pill--active'
                    : ''
                }`}
                onClick={() => setActiveStation('Semua')}
              >
                Semua Station
              </button>
              {availableStations.map((station) => (
                <button
                  key={station}
                  type="button"
                  className={`expo-station-pill ${
                    effectiveStation === station
                      ? 'expo-station-pill--active'
                      : ''
                  }`}
                  onClick={() => setActiveStation(station)}
                >
                  {station}
                </button>
              ))}
            </div>
          )}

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
                  : `Tidak ada bill untuk filter "${activeFilter}"${
                      effectiveStation !== 'Semua'
                        ? ` · ${effectiveStation}`
                        : ''
                    }`}
              </p>
              <p className="expo-empty__desc">
                {bills.length === 0
                  ? `TANGGAL BISNIS ${businessDate} · KLIK + SIMULASI ATAU TEKAN N`
                  : `TANGGAL BISNIS ${businessDate}`}
              </p>
              {bills.length === 0 && availableDates.length > 0 && (
                <div className="expo-quick-dates">
                  {availableDates.slice(0, 5).map((date) => (
                    <button
                      key={date}
                      type="button"
                      className="expo-tool-btn"
                      onClick={() => setBusinessDate(date)}
                    >
                      Muat Data {date}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <section className="expo-grid" aria-label="Daftar bill pesanan">
              {visibleBills.map((bill) => {
                const matchesHighlight = highlightedItemName
                  ? bill.items.some(
                      (item) => item.item_name === highlightedItemName
                    )
                  : false

                return (
                  <BillCard
                    key={bill.billKey}
                    bill={bill}
                    nowMs={nowMs}
                    storeTimeZone={storeTimeZone}
                    showStoreTag={
                      uniqueStoreCount > 1 && bill.storeId !== SIM_STORE_ID
                    }
                    pendingItemKeys={pendingItemKeys}
                    isBillPending={pendingBillKeys.has(bill.billKey)}
                    onToggleItem={handleToggleItem}
                    onAdvanceItemNext={advanceItemNext}
                    onSetItemStatus={setItemStatus}
                    onAdvanceBillNext={advanceBillNext}
                    isHighlighted={
                      Boolean(highlightedItemName) && matchesHighlight
                    }
                    isDimmed={Boolean(highlightedItemName) && !matchesHighlight}
                  />
                )
              })}
            </section>
          )}
        </main>

        <AllDaySummary
          bills={bills}
          isOpen={summaryOpen}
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
