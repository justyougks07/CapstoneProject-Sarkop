export default function StatsRow({ stats }) {
  return (
    <section className="kds-stats" aria-label="Ringkasan statistik pesanan">
      <div className="kds-stat-card">
        <span className="kds-stat-card__label">Total Bill</span>
        <strong className="kds-stat-card__value kds-stat-card__value--total">
          {stats.total}
        </strong>
      </div>

      <div className="kds-stat-card">
        <span className="kds-stat-card__label">Dalam Proses</span>
        <strong className="kds-stat-card__value kds-stat-card__value--process">
          {stats.dalamProses}
        </strong>
      </div>

      <div className="kds-stat-card">
        <span className="kds-stat-card__label">Selesai</span>
        <strong className="kds-stat-card__value kds-stat-card__value--done">
          {stats.selesai}
        </strong>
      </div>
    </section>
  )
}
