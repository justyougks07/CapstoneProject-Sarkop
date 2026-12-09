export default function StatsRow({ stats, lateCount = 0, avgLabel = '--:--' }) {
  return (
    <section className="expo-kpi-strip" aria-label="Metrik operasional dapur">
      <div className="expo-kpi">
        <span className="expo-kpi__label">Total</span>
        <strong className="expo-kpi__value">{stats.total}</strong>
      </div>
      <div className="expo-kpi">
        <span className="expo-kpi__label">Proses</span>
        <strong className="expo-kpi__value expo-kpi__value--process">
          {stats.dalamProses}
        </strong>
      </div>
      <div className="expo-kpi">
        <span className="expo-kpi__label">Terlambat</span>
        <strong className="expo-kpi__value expo-kpi__value--late">
          {lateCount}
        </strong>
      </div>
      <div className="expo-kpi">
        <span className="expo-kpi__label">Selesai</span>
        <strong className="expo-kpi__value expo-kpi__value--done">
          {stats.selesai}
        </strong>
      </div>

      <span className="expo-kpi-divider" aria-hidden="true" />

      <div className="expo-kpi">
        <span className="expo-kpi__label">Avg</span>
        <strong className="expo-kpi__value">{avgLabel}</strong>
      </div>
    </section>
  )
}
