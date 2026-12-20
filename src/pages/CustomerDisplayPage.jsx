import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import GridLayout, { useContainerWidth } from 'react-grid-layout'
import { fastVerticalCompactor } from 'react-grid-layout/extras'
import 'react-grid-layout/css/styles.css'
import 'react-resizable/css/styles.css'
import { ThemeIcon } from '../components/KdsHeader.jsx'
import CustomerBillCard from '../components/CustomerBillCard.jsx'
import { useEtaEstimates } from '../hooks/useEtaEstimates.js'
import { useKdsOrders } from '../hooks/useKdsOrders.js'
import { useLiveClock } from '../hooks/useLiveClock.js'
import { useTheme } from '../hooks/useTheme.js'
import {
  buildSequentialGridItems,
  computeBillStats,
  DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD,
  sortBillsByOrderTime,
  STATUS_SELESAI,
} from '../utils/kdsLogic.js'
import {
  createCustomerDummyDataset,
  filterBillsByTableNumber,
  formatMobileTableDisplay,
  getCompletedHideCountdown,
  normalizeTableInput,
} from '../utils/customerEstimate.js'
import { buildCustomerUrl } from '../utils/routeAccess.js'

const GRID_ROW_HEIGHT = 4
const GRID_MARGIN = [14, 14]
const GRID_UNIT_STEP = GRID_ROW_HEIGHT + GRID_MARGIN[1]
const MOBILE_MEDIA_QUERY = '(max-width: 768px)'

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

function readMobileTableFromUrl() {
  if (typeof window === 'undefined') return ''
  try {
    const params = new URLSearchParams(window.location.search)
    const fromQuery = params.get('meja') || params.get('table') || ''
    return normalizeTableInput(fromQuery) ? fromQuery.trim() : ''
  } catch {
    return ''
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
  guestMode = false,
  storeId = null,
}) {
  const { theme, toggleTheme } = useTheme()
  const isMobileViewport = useIsMobileViewport()
  // Layar mobile atau pelanggan tanpa login: input nomor meja & hanya tampil bill meja sendiri
  const isMobile = isMobileViewport || guestMode

  const [heightsByKey, setHeightsByKey] = useState({})
  const [demoMode] = useState(
    () => Boolean(initialDemoMode) || hasDemoQueryParam()
  )
  const [demoAnchorMs] = useState(() => Date.now())

  // State khusus mode mobile (QR scan): manajemen nomor meja murni lewat URL (?meja=...)
  // agar tombol Back kembali ke form input & scan ulang QR otomatis mengisi ulang.
  const [selectedMobileTable, setSelectedMobileTable] = useState(
    readMobileTableFromUrl
  )
  const [tableInputDraft, setTableInputDraft] = useState(readMobileTableFromUrl)
  const [tableInputError, setTableInputError] = useState(null)

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const handlePopState = () => {
      const nextTable = readMobileTableFromUrl()
      setSelectedMobileTable(nextTable)
      setTableInputDraft(nextTable)
      setTableInputError(null)
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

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
    loading,
    errorMessage,
    connectionStatus,
    isConfigured,
    activeStoreId,
  } = useKdsOrders({
    onSessionExpired,
    includeEvents: !guestMode,
    forcedStoreId: storeId,
  })

  // Staff login yang membuka /customer tanpa store id: path disesuaikan ke store akun login
  useEffect(() => {
    if (guestMode || storeId || !activeStoreId) return
    if (typeof window === 'undefined') return
    try {
      const url = new URL(window.location.href)
      url.pathname = buildCustomerUrl({ storeId: activeStoreId })
      window.history.replaceState(window.history.state, '', url.toString())
    } catch {
      // Abaikan bila history API tidak tersedia
    }
  }, [guestMode, storeId, activeStoreId])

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
  const etaEstimates = useEtaEstimates(effectiveBills, {
    events: effectiveEvents,
  })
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
    () => sortBillsByOrderTime(mobileActiveTableBills),
    [mobileActiveTableBills]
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
    try {
      const url = new URL(window.location.href)
      url.searchParams.delete('table')
      url.searchParams.set('meja', cleaned)
      window.history.pushState({ meja: cleaned }, '', url.toString())
    } catch {
      // Abaikan bila history API tidak tersedia
    }
  }, [])

  // Pintasan keyboard minimal desktop: D untuk ganti tema
  useEffect(() => {
    if (isMobile) return undefined

    const handleKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const tag = event.target?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return

      if (event.key.toLowerCase() === 'd') {
        event.preventDefault()
        toggleTheme()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isMobile, toggleTheme])

  const orderedVisibleBills = useMemo(
    () => sortBillsByOrderTime(activeBoardBills),
    [activeBoardBills]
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
              <span className="expo-cd-mobile-table-badge">
                {formattedSelectedTable}
              </span>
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

              {effectiveLoading ? (
                <div className="expo-empty expo-cd-mobile-empty">
                  <div className="expo-empty__icon">
                    <TicketEmptyIcon />
                  </div>
                  <p className="expo-empty__title">
                    Memuat pesanan {formattedSelectedTable}
                  </p>
                  <p className="expo-empty__desc">{effectiveBusinessDate}</p>
                </div>
              ) : mobileVisibleBills.length === 0 ? (
                <div className="expo-empty expo-cd-mobile-empty">
                  <div className="expo-empty__icon">
                    <TicketEmptyIcon />
                  </div>
                  <p className="expo-empty__title">
                    {mobileCompletedHiddenCount > 0
                      ? `Pesanan ${formattedSelectedTable} sudah selesai`
                      : `Belum ada pesanan aktif untuk ${formattedSelectedTable}`}
                  </p>
                  <p className="expo-empty__desc">
                    {mobileCompletedHiddenCount > 0
                      ? 'TERIMA KASIH, PESANAN SELESAI TELAH OTOMATIS DITUTUP'
                      : 'MENUNGGU PESANAN MASUK UNTUK MEJA INI'}
                  </p>
                </div>
              ) : (
                <div className="expo-cd-mobile-list">
                  {mobileVisibleBills.map((bill) => (
                    <CustomerBillCard
                      key={bill.billKey}
                      bill={bill}
                      nowMs={doneClockNowMs}
                      mlEstimate={etaEstimates.get(bill.billKey) ?? null}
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
  // MODE DESKTOP / MONITOR TV: Papan Status & Estimasi Pesanan Pelanggan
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
              SARKOP · STATUS PESANAN
            </h1>
          </div>
        </div>

        <div className="expo-header__right expo-cd-header__right">
          <span className="expo-cd-mobile-summary__count">
            {effectiveStats.dalamProses} diproses · {effectiveStats.selesai} selesai
          </span>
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

          <div ref={containerRef} className="expo-rgl-wrap">
            {effectiveLoading ? (
              <div className="expo-empty">
                <div className="expo-empty__icon">
                  <TicketEmptyIcon />
                </div>
                <p className="expo-empty__title">Memuat status pesanan</p>
                <p className="expo-empty__desc">{effectiveBusinessDate}</p>
              </div>
            ) : orderedVisibleBills.length === 0 ? (
              <div className="expo-empty">
                <div className="expo-empty__icon">
                  <TicketEmptyIcon />
                </div>
                <p className="expo-empty__title">
                  Belum ada pesanan aktif saat ini
                </p>
                <p className="expo-empty__desc">{effectiveBusinessDate}</p>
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
                  {orderedVisibleBills.map((bill) => (
                    <div key={bill.billKey} className="expo-rgl-item">
                      <MeasuredCustomerTile
                        billKey={bill.billKey}
                        onMeasureHeight={handleMeasureHeight}
                      >
                        <CustomerBillCard
                          bill={bill}
                          nowMs={doneClockNowMs}
                          mlEstimate={etaEstimates.get(bill.billKey) ?? null}
                        />
                      </MeasuredCustomerTile>
                    </div>
                  ))}
                </GridLayout>
              )
            )}
          </div>
        </main>
      </div>
    </div>
  )
}
