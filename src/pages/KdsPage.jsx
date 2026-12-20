import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import GridLayout, { useContainerWidth } from 'react-grid-layout'
import { fastVerticalCompactor } from 'react-grid-layout/extras'
import 'react-grid-layout/css/styles.css'
import 'react-resizable/css/styles.css'
import KdsHeader from '../components/KdsHeader.jsx'
import KdsFooter from '../components/KdsFooter.jsx'
import BillCard from '../components/BillCard.jsx'
import AllDaySummary from '../components/AllDaySummary.jsx'
import HistoryDrawer from '../components/HistoryDrawer.jsx'
import ItemHoldMenu from '../components/ItemHoldMenu.jsx'
import TutorialBanner from '../components/TutorialBanner.jsx'
import TutorialCoach from '../components/TutorialCoach.jsx'
import { useDisplaySession } from '../hooks/useDisplaySession.js'
import { useEtaEstimates } from '../hooks/useEtaEstimates.js'
import { useKdsOrders } from '../hooks/useKdsOrders.js'
import {
  CLICK_MODE_STEP,
  useKdsPreferences,
} from '../hooks/useKdsPreferences.js'
import { useTutorialOrders } from '../hooks/useTutorialOrders.js'
import { useTheme } from '../hooks/useTheme.js'
import { formatSessionTimestamp } from '../utils/dateTime.js'
import {
  filterBillsByDisplaySession,
  filterEventsBySessionBills,
  SESSION_SCOPE_ALL_TODAY,
  SESSION_SCOPE_SINCE_OPEN,
} from '../utils/displaySession.js'
import {
  buildSequentialGridItems,
  compareBillsByOrderTime,
  computeBillStats,
  DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD,
  filterBillsByStatus,
  sortBillsByOrderTime,
  STATUS_DALAM_PROSES,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import {
  playCompletedChime,
  playNewOrderChime,
  unlockAudioContext,
} from '../utils/sound.js'

const EMPTY_PENDING_SET = new Set()

function requestFullscreenSafe() {
  try {
    if (typeof document === 'undefined') return
    if (document.fullscreenElement) return
    const el = document.documentElement
    const fn =
      el?.requestFullscreen ||
      el?.webkitRequestFullscreen ||
      el?.msRequestFullscreen
    if (typeof fn === 'function') {
      const res = fn.call(el)
      if (res && typeof res.catch === 'function') {
        res.catch(() => {})
      }
    }
  } catch {
    // Abaikan bila browser menolak Fullscreen API
  }
}

function exitFullscreenSafe() {
  try {
    if (typeof document === 'undefined') return
    if (!document.fullscreenElement) return
    const fn =
      document.exitFullscreen ||
      document.webkitExitFullscreen ||
      document.msExitFullscreen
    if (typeof fn === 'function') {
      const res = fn.call(document)
      if (res && typeof res.catch === 'function') {
        res.catch(() => {})
      }
    }
  } catch {
    // Abaikan bila browser menolak keluar fullscreen
  }
}

const GRID_ROW_HEIGHT = 4

function pxToGridH(px, marginY) {
  const unitStep = GRID_ROW_HEIGHT + marginY
  return Math.max(6, Math.ceil((px + marginY) / unitStep))
}

function estimateBillHeightPx(bill, sizeConfig) {
  const rowCount = bill.displayGroups?.length || bill.items?.length || 1
  const guestExtra = bill.customerName || bill.tableNumber ? sizeConfig.guestExtraPx : 0
  return sizeConfig.baseHeightPx + guestExtra + rowCount * sizeConfig.rowHeightPx
}

const MeasuredBillTile = memo(function MeasuredBillTile({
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

export default function KdsPage({
  userEmail,
  onSignOut,
  onSessionExpired,
  onNavigateCustomer,
}) {
  const { theme, toggleTheme } = useTheme()
  const {
    itemClickMode,
    cardSize,
    cardSizeConfig,
    setItemClickMode,
    setCardSize,
  } = useKdsPreferences()
  const {
    displaySession,
    openSession,
    closeSession,
    resumeLastSession,
    setSessionScope,
  } = useDisplaySession()
  const [activeFilter, setActiveFilter] = useState(STATUS_DALAM_PROSES)
  const [summaryOpen, setSummaryOpen] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [sessionPanelOpen, setSessionPanelOpen] = useState(false)
  const [prefsPanelOpen, setPrefsPanelOpen] = useState(false)
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [highlightedItemName, setHighlightedItemName] = useState(null)
  const [manualOrder, setManualOrder] = useState([])
  const [heightsByKey, setHeightsByKey] = useState({})
  const [draggedBillKey, setDraggedBillKey] = useState(null)
  const [holdTarget, setHoldTarget] = useState(null) // { billKey, groupKey }
  const [tutorialActive, setTutorialActive] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(() =>
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false
  )

  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const syncFs = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', syncFs)
    document.addEventListener('webkitfullscreenchange', syncFs)
    return () => {
      document.removeEventListener('fullscreenchange', syncFs)
      document.removeEventListener('webkitfullscreenchange', syncFs)
    }
  }, [])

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
    stores,
    activeStore,
    selectStore,
    businessDate,
    storeTimeZone,
    bills,
    events,
    eventDurations,
    loading,
    errorMessage,
    rlsWarning,
    connectionStatus,
    pendingItemKeys,
    pendingBillKeys,
    isConfigured,
    advanceItemUnitNext,
    completeItemUnit,
    undoItemUnitCompletion,
    setGroupUnitsStatus,
    completeBillWithEvents,
  } = useKdsOrders({ onSessionExpired })

  const sessionBills = useMemo(
    () => filterBillsByDisplaySession(bills, displaySession),
    [bills, displaySession]
  )

  const sessionStats = useMemo(
    () => computeBillStats(sessionBills),
    [sessionBills]
  )

  const sessionEvents = useMemo(
    () => filterEventsBySessionBills(events, sessionBills),
    [events, sessionBills]
  )

  const sessionUniqueStoreCount = useMemo(() => {
    const ids = new Set(sessionBills.map((b) => b.storeId))
    return ids.size
  }, [sessionBills])

  const tutorial = useTutorialOrders({
    active: tutorialActive,
    storeTimeZone,
  })

  const effectiveBills = tutorialActive ? tutorial.bills : sessionBills
  const effectiveEvents = tutorialActive ? tutorial.events : sessionEvents
  const etaEstimates = useEtaEstimates(effectiveBills, {
    events: effectiveEvents,
  })
  const effectiveEventDurations = tutorialActive
    ? tutorial.eventDurations
    : eventDurations
  const effectiveStats = tutorialActive ? tutorial.stats : sessionStats
  const effectiveUniqueStoreCount = tutorialActive
    ? 1
    : sessionUniqueStoreCount
  const effectiveLoading = tutorialActive ? false : loading
  const isBoardVisible = tutorialActive || displaySession.isOpen
  const effectivePendingItemKeys = tutorialActive
    ? EMPTY_PENDING_SET
    : pendingItemKeys
  const effectivePendingBillKeys = tutorialActive
    ? EMPTY_PENDING_SET
    : pendingBillKeys
  const effectiveAdvanceItemUnitNext = tutorialActive
    ? tutorial.advanceItemUnitNext
    : advanceItemUnitNext
  const effectiveCompleteItemUnit = tutorialActive
    ? tutorial.completeItemUnit
    : completeItemUnit
  const effectiveUndoItemUnitCompletion = tutorialActive
    ? tutorial.undoItemUnitCompletion
    : undoItemUnitCompletion
  const effectiveSetGroupUnitsStatus = tutorialActive
    ? tutorial.setGroupUnitsStatus
    : setGroupUnitsStatus
  const effectiveCompleteBillWithEvents = tutorialActive
    ? tutorial.completeBillWithEvents
    : completeBillWithEvents
  // Saat Mode Tutorial aktif, selalu gunakan mode klik bertahap agar langkah walkthrough tidak terganggu
  const effectiveItemClickMode = tutorialActive ? CLICK_MODE_STEP : itemClickMode

  const handleToggleTutorial = useCallback(() => {
    setTutorialActive((prev) => {
      const next = !prev
      setHoldTarget(null)
      setHighlightedItemName(null)
      setManualOrder([])
      setSessionPanelOpen(false)
      setPrefsPanelOpen(false)
      if (next) {
        unlockAudioContext()
        tutorial.resetTutorial()
        setActiveFilter(STATUS_DALAM_PROSES)
      }
      return next
    })
  }, [tutorial])

  const handleExitTutorial = useCallback(() => {
    setTutorialActive(false)
    setHoldTarget(null)
    setHighlightedItemName(null)
    setManualOrder([])
  }, [])

  const handleSpawnTutorialOrder = useCallback(() => {
    unlockAudioContext()
    tutorial.spawnDummyOrder()
    if (soundEnabled) {
      playNewOrderChime()
    }
  }, [tutorial, soundEnabled])

  const handleOpenSession = useCallback(
    (scope = SESSION_SCOPE_SINCE_OPEN) => {
      unlockAudioContext()
      requestFullscreenSafe()
      setManualOrder([])
      setHighlightedItemName(null)
      openSession({ scope, businessDate })
    },
    [openSession, businessDate]
  )

  const handleCloseSession = useCallback(() => {
    exitFullscreenSafe()
    setManualOrder([])
    setHighlightedItemName(null)
    setHoldTarget(null)
    closeSession({ summary: sessionStats })
  }, [closeSession, sessionStats])

  const handleResumeLastSession = useCallback(() => {
    unlockAudioContext()
    requestFullscreenSafe()
    setManualOrder([])
    setHighlightedItemName(null)
    resumeLastSession()
  }, [resumeLastSession])

  const handleToggleFullscreen = useCallback(() => {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      exitFullscreenSafe()
    } else {
      requestFullscreenSafe()
    }
  }, [])

  const handleHoldItemGroup = useCallback((bill, group) => {
    setHoldTarget({ billKey: bill.billKey, groupKey: group.groupKey })
  }, [])

  const handleCloseHoldMenu = useCallback(() => {
    setHoldTarget(null)
  }, [])

  const handleChangeSessionScope = useCallback(
    (nextScope) => {
      setManualOrder([])
      setSessionScope(nextScope)
    },
    [setSessionScope]
  )

  // Audio feedback saat ada pesanan baru atau bill mencapai Selesai pada sesi aktif / mode tutorial
  const sessionSignature = tutorialActive
    ? 'tutorial'
    : `${displaySession.isOpen ? '1' : '0'}:${displaySession.sessionId || ''}:${displaySession.scope}`
  const prevBillStatusRef = useRef(null)
  const prevSessionSignatureRef = useRef(sessionSignature)
  useEffect(() => {
    if (prevSessionSignatureRef.current !== sessionSignature) {
      prevSessionSignatureRef.current = sessionSignature
      prevBillStatusRef.current = null
    }

    if (effectiveLoading || !isBoardVisible) return
    const nextMap = new Map(effectiveBills.map((b) => [b.billKey, b.status]))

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

      if (hasNewOrder && !tutorialActive) {
        playNewOrderChime()
      } else if (hasNewlyCompleted) {
        playCompletedChime()
      }
    }

    prevBillStatusRef.current = nextMap
  }, [
    effectiveBills,
    effectiveLoading,
    soundEnabled,
    isBoardVisible,
    sessionSignature,
    tutorialActive,
  ])

  // Pintasan keyboard KDS Bump Bar (1-3 Filter, S Sesi, D Tema, B Rekap, R Riwayat, Esc Reset)
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const tag = event.target?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return

      const key = event.key.toLowerCase()
      if (key === 's') {
        event.preventDefault()
        setPrefsPanelOpen(false)
        setSessionPanelOpen((prev) => !prev)
      } else if (key === 'p') {
        event.preventDefault()
        setSessionPanelOpen(false)
        setPrefsPanelOpen((prev) => !prev)
      } else if (key === 'd') {
        event.preventDefault()
        toggleTheme()
      } else if (key === 'b') {
        event.preventDefault()
        setSummaryOpen((prev) => !prev)
      } else if (key === 'r') {
        event.preventDefault()
        setHistoryOpen((prev) => !prev)
      } else if (key === 'f') {
        event.preventDefault()
        handleToggleFullscreen()
      } else if (key === '1') {
        setActiveFilter('Semua')
      } else if (key === '2') {
        setActiveFilter(STATUS_DALAM_PROSES)
      } else if (key === '3') {
        setActiveFilter(STATUS_SELESAI)
      } else if (key === 'escape') {
        setHoldTarget(null)
        setSessionPanelOpen(false)
        setPrefsPanelOpen(false)
        setHighlightedItemName(null)
        setHistoryOpen(false)
        setActiveFilter(STATUS_DALAM_PROSES)
        setManualOrder([])
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [toggleTheme, handleToggleFullscreen])

  const visibleBills = useMemo(
    () => filterBillsByStatus(effectiveBills, activeFilter),
    [effectiveBills, activeFilter]
  )

  const orderedVisibleBills = useMemo(() => {
    const timeSorted = sortBillsByOrderTime(visibleBills)
    if (manualOrder.length === 0) return timeSorted
    const orderMap = new Map(manualOrder.map((key, idx) => [key, idx]))
    return [...timeSorted].sort((a, b) => {
      const idxA = orderMap.has(a.billKey)
        ? orderMap.get(a.billKey)
        : Number.MAX_SAFE_INTEGER
      const idxB = orderMap.has(b.billKey)
        ? orderMap.get(b.billKey)
        : Number.MAX_SAFE_INTEGER
      if (idxA !== idxB) return idxA - idxB
      return compareBillsByOrderTime(a, b)
    })
  }, [visibleBills, manualOrder])

  const gridMargin = useMemo(
    () => [cardSizeConfig.margin, cardSizeConfig.margin],
    [cardSizeConfig.margin]
  )

  const columnCount = useMemo(() => {
    const usable = Math.max(0, containerWidth || 0)
    const gap = cardSizeConfig.margin
    const minW = cardSizeConfig.minWidthPx
    return Math.max(
      1,
      Math.min(cardSizeConfig.maxCols, Math.floor((usable + gap) / (minW + gap)))
    )
  }, [containerWidth, cardSizeConfig])

  // Batch pengukuran tinggi ResizeObserver per frame agar mount ratusan kartu hanya memicu 1 render
  const pendingHeightsRef = useRef(new Map())
  const heightRafRef = useRef(null)
  const marginYRef = useRef(cardSizeConfig.margin)

  useEffect(() => {
    marginYRef.current = cardSizeConfig.margin
  }, [cardSizeConfig.margin])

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
      const marginY = marginYRef.current

      setHeightsByKey((prev) => {
        let next = prev
        for (const [key, height] of entries) {
          const prevPx = next[key]
          if (
            prevPx == null ||
            pxToGridH(prevPx, marginY) !== pxToGridH(height, marginY)
          ) {
            if (next === prev) next = { ...prev }
            next[key] = height
          }
        }
        return next
      })
    })
  }, [])

  // Susun layout grid rapat vertikal tanpa gap dengan threshold prioritas kiri-ke-kanan sesuai waktu
  const gridLayout = useMemo(
    () =>
      buildSequentialGridItems(
        orderedVisibleBills,
        columnCount,
        (bill) =>
          pxToGridH(
            heightsByKey[bill.billKey] ??
              estimateBillHeightPx(bill, cardSizeConfig),
            cardSizeConfig.margin
          ),
        DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD
      ),
    [orderedVisibleBills, columnCount, heightsByKey, cardSizeConfig]
  )

  const handleRglDragStart = useCallback((_layout, oldItem, newItem) => {
    const activeKey = newItem?.i || oldItem?.i || null
    setDraggedBillKey(activeKey)
    window.getSelection?.()?.removeAllRanges?.()
    document.body.classList.add('expo-no-select')
  }, [])

  const handleRglDragStop = useCallback((finalLayout, oldItem, newItem) => {
    setDraggedBillKey(null)
    document.body.classList.remove('expo-no-select')
    const activeKey = newItem?.i || oldItem?.i
    const finalItem = activeKey
      ? finalLayout.find((item) => item.i === activeKey)
      : newItem
    if (
      oldItem &&
      finalItem &&
      (oldItem.x !== finalItem.x || oldItem.y !== finalItem.y)
    ) {
      const sorted = [...finalLayout].sort((a, b) => a.y - b.y || a.x - b.x)
      setManualOrder(sorted.map((item) => item.i))
    }
  }, [])

  const completedBills = useMemo(
    () => effectiveBills.filter((bill) => bill.status === STATUS_SELESAI),
    [effectiveBills]
  )

  const activeHoldContext = useMemo(() => {
    if (!holdTarget) return null
    const bill = effectiveBills.find((b) => b.billKey === holdTarget.billKey)
    if (!bill) return null
    const group = (bill.displayGroups || []).find(
      (g) => g.groupKey === holdTarget.groupKey
    )
    if (!group) return null
    return { bill, group }
  }, [holdTarget, effectiveBills])

  const handleToggleHighlight = useCallback((itemName) => {
    setHighlightedItemName((prev) => (prev === itemName ? null : itemName))
  }, [])

  const handleToggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev
      if (next) {
        unlockAudioContext()
        playNewOrderChime()
      }
      return next
    })
  }, [])

  const handleToggleSummary = useCallback(() => {
    setSummaryOpen((prev) => !prev)
  }, [])

  const handleOpenHistory = useCallback(() => {
    setHistoryOpen(true)
  }, [])

  const handleCloseHistory = useCallback(() => {
    setHistoryOpen(false)
  }, [])

  const handleToggleSessionPanel = useCallback(() => {
    setPrefsPanelOpen(false)
    setSessionPanelOpen((prev) => !prev)
  }, [])

  const handleCloseSessionPanel = useCallback(() => {
    setSessionPanelOpen(false)
  }, [])

  const handleTogglePrefsPanel = useCallback(() => {
    setSessionPanelOpen(false)
    setPrefsPanelOpen((prev) => !prev)
  }, [])

  const handleClosePrefsPanel = useCallback(() => {
    setPrefsPanelOpen(false)
  }, [])

  const sessionOpenedLabel = displaySession.isOpen
    ? formatSessionTimestamp(
        displaySession.openedAt,
        storeTimeZone,
        businessDate
      )
    : null
  const lastClosedSession = displaySession.lastClosedSession
  const lastClosedRangeLabel = lastClosedSession
    ? `${formatSessionTimestamp(
        lastClosedSession.openedAt,
        storeTimeZone,
        businessDate
      )} – ${formatSessionTimestamp(
        lastClosedSession.closedAt,
        storeTimeZone,
        businessDate
      )}`
    : null

  return (
    <div className="expo-shell">
      <KdsHeader
        connectionStatus={connectionStatus}
        stores={stores}
        activeStore={activeStore}
        onSelectStore={selectStore}
        storeTimeZone={storeTimeZone}
        businessDate={businessDate}
        activeFilter={activeFilter}
        onChangeFilter={setActiveFilter}
        stats={effectiveStats}
        totalTodayBills={bills.length}
        summaryOpen={summaryOpen}
        onToggleSummary={handleToggleSummary}
        onOpenHistory={handleOpenHistory}
        displaySession={displaySession}
        sessionPanelOpen={sessionPanelOpen}
        onToggleSessionPanel={handleToggleSessionPanel}
        onCloseSessionPanel={handleCloseSessionPanel}
        onOpenSession={handleOpenSession}
        onCloseSession={handleCloseSession}
        onResumeLastSession={handleResumeLastSession}
        onChangeSessionScope={handleChangeSessionScope}
        userEmail={userEmail}
        onSignOut={onSignOut}
      />

      <div className="expo-workspace">
        <main
          className="expo-board"
          aria-label="Papan tiket pesanan dapur"
        >
          {tutorialActive && (
            <TutorialBanner
              currentStepIndex={tutorial.currentStepIndex}
              totalSteps={tutorial.totalSteps}
              isFinished={tutorial.isFinished}
              onSpawnOrder={handleSpawnTutorialOrder}
              onReset={tutorial.resetTutorial}
              onExit={handleExitTutorial}
            />
          )}

          {!tutorialActive && !isConfigured && (
            <div className="expo-banner expo-banner--warning" role="alert">
              <strong>Konfigurasi Supabase belum diisi.</strong> Lengkapi{' '}
              <code>VITE_SUPABASE_URL</code> dan{' '}
              <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> di file{' '}
              <code>.env</code> (lihat <code>.env.example</code>) lalu mulai
              ulang server dev.
            </div>
          )}

          {!tutorialActive && errorMessage && (
            <div className="expo-banner expo-banner--error" role="alert">
              {errorMessage}
            </div>
          )}

          {!tutorialActive && !errorMessage && rlsWarning && (
            <div className="expo-banner expo-banner--warning" role="status">
              {rlsWarning}
            </div>
          )}

          {isBoardVisible && highlightedItemName && (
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

          <div
            ref={containerRef}
            className="expo-rgl-wrap"
            data-card-size={cardSize}
          >
            {!isBoardVisible ? (
              <section
                className="expo-empty expo-session-gate"
                aria-label="Sesi tampilan dapur ditutup"
              >
                <span className="expo-session-pill expo-session-pill--closed">
                  SESI TUTUP
                </span>
                <p className="expo-empty__title">
                  Sesi tampilan dapur belum dibuka
                </p>
                <p className="expo-session-gate__body">
                  Buka sesi untuk menampilkan antrean pesanan di layar ini.
                  Sesi tetap aktif meskipun halaman di-refresh, dan hanya
                  ditutup secara manual melalui tombol Tutup Sesi.
                </p>
                <p className="expo-empty__desc">
                  TANGGAL BISNIS {businessDate} ·{' '}
                  {loading
                    ? 'MEMUAT DATA HARI INI'
                    : `${bills.length} PESANAN TERCATAT HARI INI`}
                </p>

                <div className="expo-session-gate__actions">
                  <button
                    type="button"
                    className="expo-tool-btn expo-tool-btn--primary"
                    onClick={() => handleOpenSession(SESSION_SCOPE_SINCE_OPEN)}
                  >
                    Buka Sesi Baru (Mulai Sekarang)
                  </button>
                  <button
                    type="button"
                    className="expo-tool-btn"
                    onClick={() => handleOpenSession(SESSION_SCOPE_ALL_TODAY)}
                  >
                    Buka Sesi (Semua Hari Ini · {bills.length})
                  </button>
                  <button
                    type="button"
                    className="expo-tool-btn"
                    onClick={handleToggleTutorial}
                  >
                    Coba Tutorial (Data Dummy)
                  </button>
                </div>

                {lastClosedSession && (
                  <div className="expo-session-gate__last">
                    <div className="expo-session-gate__last-info">
                      <strong>
                        Sesi #{lastClosedSession.sessionNumber} terakhir
                      </strong>
                      <span>
                        {lastClosedRangeLabel}
                        {lastClosedSession.summary
                          ? ` · ${lastClosedSession.summary.total} bill (${lastClosedSession.summary.selesai} selesai)`
                          : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="expo-tool-btn"
                      onClick={handleResumeLastSession}
                    >
                      Lanjutkan Sesi #{lastClosedSession.sessionNumber}
                    </button>
                  </div>
                )}
              </section>
            ) : effectiveLoading ? (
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
                  {tutorialActive
                    ? `Semua bill dummy sudah tidak di filter "${activeFilter}"`
                    : sessionBills.length === 0
                      ? displaySession.scope === SESSION_SCOPE_SINCE_OPEN
                        ? `Menunggu pesanan baru pada Sesi #${displaySession.sessionNumber}`
                        : 'Belum ada pesanan masuk'
                      : `Tidak ada bill dengan status "${activeFilter}"`}
                </p>
                <p className="expo-empty__desc">
                  {tutorialActive
                    ? 'KLIK "+ PESANAN DUMMY" ATAU "RESET" DI BANNER TUTORIAL'
                    : sessionBills.length === 0 &&
                        displaySession.scope === SESSION_SCOPE_SINCE_OPEN
                      ? `SESI DIBUKA ${sessionOpenedLabel} · ${bills.length} PESANAN SEBELUMNYA DISEMBUNYIKAN`
                      : `TANGGAL BISNIS ${businessDate}`}
                </p>
                {!tutorialActive &&
                  sessionBills.length === 0 &&
                  displaySession.scope === SESSION_SCOPE_SINCE_OPEN &&
                  bills.length > 0 && (
                    <button
                      type="button"
                      className="expo-tool-btn expo-empty__action"
                      onClick={() =>
                        handleChangeSessionScope(SESSION_SCOPE_ALL_TODAY)
                      }
                    >
                      Tampilkan Semua Hari Ini ({bills.length})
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
                    margin: gridMargin,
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
                  compactor={fastVerticalCompactor}
                  onDragStart={handleRglDragStart}
                  onDragStop={handleRglDragStop}
                >
                  {orderedVisibleBills.map((bill) => {
                    const matchesHighlight = highlightedItemName
                      ? bill.items.some(
                          (item) => item.item_name === highlightedItemName
                        )
                      : false
                    const hasBillPendingItem =
                      effectivePendingItemKeys.size > 0 &&
                      bill.items.some((item) =>
                        effectivePendingItemKeys.has(item.itemKey)
                      )

                    return (
                      <div key={bill.billKey} className="expo-rgl-item">
                        <MeasuredBillTile
                          billKey={bill.billKey}
                          onMeasureHeight={handleMeasureHeight}
                        >
                          <BillCard
                            bill={bill}
                            mlEstimate={etaEstimates.get(bill.billKey) ?? null}
                            storeTimeZone={storeTimeZone}
                            showStoreTag={effectiveUniqueStoreCount > 1}
                            pendingItemKeys={
                              hasBillPendingItem
                                ? effectivePendingItemKeys
                                : EMPTY_PENDING_SET
                            }
                            isBillPending={effectivePendingBillKeys.has(
                              bill.billKey
                            )}
                            itemClickMode={effectiveItemClickMode}
                            onAdvanceItemUnitNext={effectiveAdvanceItemUnitNext}
                            onCompleteItemUnit={effectiveCompleteItemUnit}
                            onUndoItemUnitCompletion={
                              effectiveUndoItemUnitCompletion
                            }
                            onHoldItemGroup={handleHoldItemGroup}
                            onCompleteBill={effectiveCompleteBillWithEvents}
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
          bills={effectiveBills}
          isOpen={summaryOpen}
          storeTimeZone={storeTimeZone}
          highlightedItemName={highlightedItemName}
          onSelectItem={handleToggleHighlight}
        />
      </div>

      <KdsFooter
        bills={effectiveBills}
        stats={effectiveStats}
        businessDate={businessDate}
        tutorialActive={tutorialActive}
        onToggleTutorial={handleToggleTutorial}
        soundEnabled={soundEnabled}
        onToggleSound={handleToggleSound}
        theme={theme}
        onToggleTheme={toggleTheme}
        isFullscreen={isFullscreen}
        onToggleFullscreen={handleToggleFullscreen}
        itemClickMode={itemClickMode}
        onChangeItemClickMode={setItemClickMode}
        cardSize={cardSize}
        onChangeCardSize={setCardSize}
        prefsPanelOpen={prefsPanelOpen}
        onTogglePrefsPanel={handleTogglePrefsPanel}
        onClosePrefsPanel={handleClosePrefsPanel}
        onNavigateCustomer={
          onNavigateCustomer
            ? () => onNavigateCustomer(activeStore?.id || null)
            : undefined
        }
      />

      <HistoryDrawer
        isOpen={historyOpen}
        onClose={handleCloseHistory}
        completedBills={completedBills}
        storeTimeZone={storeTimeZone}
        events={effectiveEvents}
        eventDurations={effectiveEventDurations}
      />

      {activeHoldContext && (
        <ItemHoldMenu
          key={`${activeHoldContext.bill.billKey}::${activeHoldContext.group.groupKey}`}
          bill={activeHoldContext.bill}
          group={activeHoldContext.group}
          storeTimeZone={storeTimeZone}
          eventDurations={effectiveEventDurations}
          onClose={handleCloseHoldMenu}
          onSetGroupStatus={effectiveSetGroupUnitsStatus}
          onCompleteBill={effectiveCompleteBillWithEvents}
        />
      )}

      {tutorialActive && (
        <TutorialCoach
          currentStepIndex={tutorial.currentStepIndex}
          isFinished={tutorial.isFinished}
          dismissedCoach={tutorial.dismissedCoach}
          holdMenuOpen={Boolean(activeHoldContext)}
          onPrevStep={tutorial.prevStep}
          onSkipStep={tutorial.skipStep}
          onReset={tutorial.resetTutorial}
          onDismissFreePlay={tutorial.dismissFreePlay}
          onExit={handleExitTutorial}
        />
      )}
    </div>
  )
}
