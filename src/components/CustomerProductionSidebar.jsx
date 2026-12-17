import { memo, useMemo, useState } from 'react'
import { formatOrderTime } from '../utils/dateTime.js'
import {
  buildSmartQueueItems,
  formatQuantity,
  ITEM_STATUS_LABELS,
  STATUS_DALAM_PROSES,
} from '../utils/kdsLogic.js'
import {
  getDummyItemBaseMinutes,
  getDummyItemEstimate,
} from '../utils/customerEstimate.js'

const CUSTOMER_REKAP_MODE_KEY = 'sarkop.customer.rekapMode'
const TOP_CATEGORY_LABEL = 'ESTIMASI WAKTU PER MENU'

function loadCustomerRekapMode() {
  try {
    const saved = localStorage.getItem(CUSTOMER_REKAP_MODE_KEY)
    return saved === 'smart_queue' ? 'smart_queue' : 'summary'
  } catch {
    return 'summary'
  }
}

const CustomerProductionSidebar = memo(function CustomerProductionSidebar({
  bills,
  isOpen,
  storeTimeZone,
  highlightedItemName,
  onSelectItem,
}) {
  const [mode, setMode] = useState(loadCustomerRekapMode)

  const handleChangeMode = (nextMode) => {
    setMode(nextMode)
    try {
      localStorage.setItem(CUSTOMER_REKAP_MODE_KEY, nextMode)
    } catch {
      // Abaikan error penyimpanan localStorage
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

        const rawCategory =
          typeof entry.category === 'string' && entry.category.trim().length > 0
            ? entry.category.trim()
            : TOP_CATEGORY_LABEL
        const name = entry.item_name || 'Item'

        if (!groupMap.has(rawCategory)) {
          groupMap.set(rawCategory, new Map())
        }
        const itemMap = groupMap.get(rawCategory)
        const existing = itemMap.get(name)
        if (existing) {
          existing.qty += entry.qty
        } else {
          itemMap.set(name, {
            name,
            qty: entry.qty,
            baseMinutes: getDummyItemBaseMinutes(name, rawCategory),
          })
        }
        totalPortions += entry.qty
      }
    }

    const sortedGroups = [...groupMap.entries()]
      .map(([category, itemMap]) => {
        const items = [...itemMap.values()].sort(
          (a, b) => b.baseMinutes - a.baseMinutes || a.name.localeCompare(b.name)
        )
        return { category, items }
      })
      .sort((a, b) => {
        const aTop = a.category.toUpperCase() === TOP_CATEGORY_LABEL
        const bTop = b.category.toUpperCase() === TOP_CATEGORY_LABEL
        if (aTop && !bTop) return -1
        if (!aTop && bTop) return 1
        return a.category.localeCompare(b.category)
      })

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
      className={`expo-summary expo-cd-summary ${
        !isOpen ? 'expo-summary--collapsed' : ''
      }`}
      aria-label="Rekap produksi dan estimasi waktu per menu"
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
          aria-label="Mode tampilan rekap estimasi"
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
                  Urutan Antrian · Estimasi
                </div>
                {smartQueueItems.map((entry, idx) => {
                  const isActive = highlightedItemName === entry.name
                  const orderTime = formatOrderTime(
                    entry.occurredAt,
                    storeTimeZone
                  )
                  const est = getDummyItemEstimate({
                    item_name: entry.name,
                    status: entry.status,
                  })

                  return (
                    <button
                      key={entry.itemKey}
                      type="button"
                      className={`expo-summary-row expo-summary-queue-row expo-cd-summary-row ${
                        isActive ? 'expo-summary-row--active' : ''
                      }`}
                      aria-pressed={isActive}
                      onClick={() => onSelectItem(entry.name)}
                    >
                      <span className="expo-summary-queue__rank">
                        {idx + 1}
                      </span>
                      <span className="expo-summary-queue__main">
                        <span className="expo-cd-summary-row__name">
                          {entry.name}
                        </span>
                        <span className="expo-summary-queue__meta">
                          #{entry.receiptNumber}
                          {entry.tableNumber
                            ? ` · ${
                                /^(meja\b|take\s*away\b)/i.test(
                                  String(entry.tableNumber).trim()
                                )
                                  ? String(entry.tableNumber).trim()
                                  : `Meja ${String(entry.tableNumber).trim()}`
                              }`
                            : ''}
                          {entry.customerName ? ` · ${entry.customerName}` : ''} ·{' '}
                          {orderTime} ·{' '}
                          <span
                            className={`expo-summary-status expo-summary-status--${
                              entry.status || 'pending'
                            }`}
                          >
                            {ITEM_STATUS_LABELS[entry.status] || 'Antrean'}
                          </span>
                        </span>
                      </span>
                      <span className="expo-cd-summary-row__eta">
                        {est.timeLabel}
                      </span>
                    </button>
                  )
                })}
              </div>
            )
          ) : groups.length === 0 ? (
            <div className="expo-summary__empty">
              Tidak ada porsi aktif yang sedang diproses
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.category} className="expo-summary-group">
                <div className="expo-summary-group__label">
                  {group.category}
                </div>
                {group.items.map((entry) => {
                  const isActive = highlightedItemName === entry.name

                  return (
                    <button
                      key={`${group.category}::${entry.name}`}
                      type="button"
                      className={`expo-cd-summary-row ${
                        isActive ? 'expo-cd-summary-row--active' : ''
                      }`}
                      aria-pressed={isActive}
                      onClick={() => onSelectItem(entry.name)}
                    >
                      <span className="expo-cd-summary-row__name">
                        {entry.name}
                      </span>
                      <span className="expo-cd-summary-row__eta">
                        ± {entry.baseMinutes} mnt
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

export default CustomerProductionSidebar
