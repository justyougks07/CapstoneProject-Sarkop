import { STATUS_DALAM_PROSES, STATUS_SELESAI } from '../utils/kdsLogic.js'

const FILTER_OPTIONS = [
  { key: 'Semua', label: 'Semua' },
  { key: STATUS_DALAM_PROSES, label: STATUS_DALAM_PROSES },
  { key: STATUS_SELESAI, label: STATUS_SELESAI },
]

export default function StatusFilters({ activeFilter, onChangeFilter, stats }) {
  const getCount = (key) => {
    if (key === STATUS_DALAM_PROSES) return stats.dalamProses
    if (key === STATUS_SELESAI) return stats.selesai
    return stats.total
  }

  return (
    <div className="kds-filters" role="group" aria-label="Filter status pesanan">
      {FILTER_OPTIONS.map((option) => {
        const isActive = activeFilter === option.key
        return (
          <button
            key={option.key}
            type="button"
            className={`kds-filter-btn ${isActive ? 'kds-filter-btn--active' : ''}`}
            aria-pressed={isActive}
            onClick={() => onChangeFilter(option.key)}
          >
            <span>{option.label}</span>
            <span className="kds-filter-btn__count">{getCount(option.key)}</span>
          </button>
        )
      })}
    </div>
  )
}
