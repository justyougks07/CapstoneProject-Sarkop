import { memo, useMemo, useState } from 'react'
import { formatOrderTime } from '../utils/dateTime.js'
import {
  buildSmartQueueItems,
  formatQuantity,
  ITEM_STATUS_LABELS,
  STATUS_DALAM_PROSES,
} from '../utils/kdsLogic.js'

const REKAP_MODE_STORAGE_KEY = 'sarkop.kds.rekapMode'

function loadRekapMode() {
  try {
    const saved = localStorage.getItem(REKAP_MODE_STORAGE_KEY)
    return saved === 'smart_queue' ? 'smart_queue' : 'summary'
  } catch {
    return 'summary'
  }
}

const AllDaySummary = memo(function AllDaySummary({
  bills,
  isOpen,
  storeTimeZone,
  highlightedItemName,
  onSelectItem,
}) {
  const [mode, setMode] = useState(loadRekapMode)

  const handleChangeMode = (nextMode) => {
    setMode(nextMode)
    try {
      localStorage.setItem(REKAP_MODE_STORAGE_KEY, nextMode)
    } catch {
      // Abaikan error penyimpanan kuota localStorage
    }
  }

  const { groups, totalRemainingPortions } = useMemo(() => {
    const groupMap = new Map()
    let totalPortions = 0

    for (const bill of bills) {
      if (bill.status !== STATUS_DALAM_PROSES) continue

      const rows =
        Array.isArray(bill.displayGroups) && bill.displayGroups.length > 0
          ? bill.displayGroups
          : bill.items.map((item) => ({
              category: item.category,
              item_name: item.item_name,
              qty: item.netQuantity,
              isVerified: item.isVerified,
            }))

      for (const entry of rows) {
        if (entry.isVerified) continue

        const category =
          typeof entry.category === 'string' && entry.category.trim().length > 0
            ? entry.category.trim()
            : 'UMUM'
        const name = entry.item_name || 'Item'

        if (!groupMap.has(category)) {
          groupMap.set(category, new Map())
        }
        const itemMap = groupMap.get(category)
        itemMap.set(name, (itemMap.get(name) || 0) + entry.qty)
        totalPortions += entry.qty
      }
    }

    const sortedGroups = [...groupMap.entries()]
      .map(([category, itemMap]) => {
        const items = [...itemMap.entries()]
          .map(([name, qty]) => ({ name, qty }))
          .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name))
        const maxQty = items.length > 0 ? items[0].qty : 1
        return { category, items, maxQty }
      })
      .sort((a, b) => a.category.localeCompare(b.category))

    return {
      groups: sortedGroups,
      totalRemainingPortions: totalPortions,
    }
  }, [bills])

  const smartQueueItems = useMemo(
    () => (isOpen && mode === 'smart_queue' ? buildSmartQueueItems(bills) : []),
    [bills, isOpen, mode]
  )

  return (
    <aside
      className={`expo-summary ${!isOpen ? 'expo-summary--collapsed' : ''}`}
      aria-label="Rekap produksi item aktif"
      aria-hidden={!isOpen}
    >
      <div className="expo-summary__inner">
        <div className="expo-summary__head">
          <h2 className="expo-summary__title">Rekap Produksi</h2>
          <div className="expo-summary__head-right">
            {highlightedItemName && (
              <button
                type="button"
                className="expo-highlight-bar__btn"
                onClick={() => onSelectItem(highlightedItemName)}
              >
                Reset
              </button>
            )}
            <span className="expo-summary__total">
              {formatQuantity(totalRemainingPortions)} porsi
            </span>
          </div>
        </div>

        <div
          className="expo-summary__mode-bar"
          role="tablist"
          aria-label="Mode tampilan rekap"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'summary'}
            className={`expo-summary__mode-btn ${
              mode === 'summary' ? 'expo-summary__mode-btn--active' : ''
            }`}
            onClick={() => handleChangeMode('summary')}
          >
            Per Menu
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'smart_queue'}
            className={`expo-summary__mode-btn ${
              mode === 'smart_queue' ? 'expo-summary__mode-btn--active' : ''
            }`}
            onClick={() => handleChangeMode('smart_queue')}
          >
            Antrian Pintar
          </button>
        </div>

        <div className="expo-summary__body">
          {mode === 'smart_queue' ? (
            smartQueueItems.length === 0 ? (
              <div className="expo-summary__empty">
                Tidak ada antrian item aktif
              </div>
            ) : (
              <div className="expo-summary-group">
                <div className="expo-summary-group__label">
                  Urutan Waktu Masuk · Line
                </div>
                {smartQueueItems.map((entry, idx) => {
                  const isActive = highlightedItemName === entry.name
                  const orderTime = formatOrderTime(
                    entry.occurredAt,
                    storeTimeZone
                  )

                  return (
                    <button
                      key={entry.itemKey}
                      type="button"
                      className={`expo-summary-row expo-summary-queue-row ${
                        isActive ? 'expo-summary-row--active' : ''
                      }`}
                      aria-pressed={isActive}
                      onClick={() => onSelectItem(entry.name)}
                    >
                      <span className="expo-summary-queue__rank">
                        {idx + 1}
                      </span>
                      <span className="expo-summary-queue__main">
                        <span className="expo-summary-row__name">
                          {entry.name}
                        </span>
                        <span className="expo-summary-queue__meta">
                          #{entry.receiptNumber} · {orderTime} ·{' '}
                          <span
                            className={`expo-summary-status expo-summary-status--${entry.status || 'pending'}`}
                          >
                            {ITEM_STATUS_LABELS[entry.status] || 'Antrean'}
                          </span>
                        </span>
                      </span>
                      <span className="expo-summary-row__qty">
                        {formatQuantity(entry.qty)}×
                      </span>
                    </button>
                  )
                })}
              </div>
            )
          ) : groups.length === 0 ? (
            <div className="expo-summary__empty">
              Tidak ada porsi aktif yang perlu disiapkan
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.category} className="expo-summary-group">
                <div className="expo-summary-group__label">
                  {group.category}
                </div>
                {group.items.map((entry) => {
                  const isActive = highlightedItemName === entry.name
                  const widthPct = Math.round((entry.qty / group.maxQty) * 100)

                  return (
                    <button
                      key={`${group.category}::${entry.name}`}
                      type="button"
                      className={`expo-summary-row ${
                        isActive ? 'expo-summary-row--active' : ''
                      }`}
                      aria-pressed={isActive}
                      onClick={() => onSelectItem(entry.name)}
                    >
                      <span
                        className="expo-summary-row__bar"
                        style={{ width: `${widthPct}%` }}
                        aria-hidden="true"
                      />
                      <span className="expo-summary-row__name">
                        {entry.name}
                      </span>
                      <span className="expo-summary-row__qty">
                        {formatQuantity(entry.qty)}×
                      </span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </aside>
  )
})

export default AllDaySummary
