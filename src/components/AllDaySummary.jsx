import { useMemo } from 'react'
import { formatQuantity, STATUS_DALAM_PROSES } from '../utils/kdsLogic.js'

export default function AllDaySummary({
  bills,
  isOpen,
  highlightedItemName,
  onSelectItem,
}) {
  const { groups, totalRemainingPortions } = useMemo(() => {
    const groupMap = new Map()
    let totalPortions = 0

    for (const bill of bills) {
      if (bill.status !== STATUS_DALAM_PROSES) continue

      for (const item of bill.items) {
        if (item.isVerified) continue

        const category =
          typeof item.category === 'string' && item.category.trim().length > 0
            ? item.category.trim()
            : 'UMUM'
        const name = item.item_name || 'Item'

        if (!groupMap.has(category)) {
          groupMap.set(category, new Map())
        }
        const itemMap = groupMap.get(category)
        itemMap.set(name, (itemMap.get(name) || 0) + item.netQuantity)
        totalPortions += item.netQuantity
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

  return (
    <aside
      className={`expo-summary ${!isOpen ? 'expo-summary--collapsed' : ''}`}
      aria-label="Rekap produksi item aktif"
      aria-hidden={!isOpen}
    >
      <div className="expo-summary__inner">
        <div className="expo-summary__head">
          <h2 className="expo-summary__title">Rekap Produksi</h2>
          <span className="expo-summary__total">
            {formatQuantity(totalRemainingPortions)} porsi
          </span>
        </div>

        <div className="expo-summary__body">
          {groups.length === 0 ? (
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
}
