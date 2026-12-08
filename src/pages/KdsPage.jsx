import { useMemo, useState } from 'react'
import KdsHeader from '../components/KdsHeader.jsx'
import StatsRow from '../components/StatsRow.jsx'
import StatusFilters from '../components/StatusFilters.jsx'
import BillCard from '../components/BillCard.jsx'
import { useKdsOrders } from '../hooks/useKdsOrders.js'
import { filterBillsByStatus } from '../utils/kdsLogic.js'

export default function KdsPage() {
  const [activeFilter, setActiveFilter] = useState('Semua')
  const {
    businessDate,
    bills,
    stats,
    uniqueStoreCount,
    loading,
    errorMessage,
    connectionStatus,
    pendingItemKeys,
    isConfigured,
    toggleItemVerification,
  } = useKdsOrders()

  const visibleBills = useMemo(
    () => filterBillsByStatus(bills, activeFilter),
    [bills, activeFilter]
  )

  return (
    <div className="kds-shell">
      <KdsHeader connectionStatus={connectionStatus} />

      <main className="kds-main">
        <StatsRow stats={stats} />

        <StatusFilters
          activeFilter={activeFilter}
          onChangeFilter={setActiveFilter}
          stats={stats}
        />

        {!isConfigured && (
          <div className="kds-banner kds-banner--warning" role="alert">
            <strong>Konfigurasi Supabase belum diisi.</strong> Lengkapi{' '}
            <code>VITE_SUPABASE_URL</code> dan{' '}
            <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> di file <code>.env</code>{' '}
            (lihat <code>.env.example</code>) lalu mulai ulang server dev.
          </div>
        )}

        {errorMessage && (
          <div className="kds-banner kds-banner--error" role="alert">
            {errorMessage}
          </div>
        )}

        {loading ? (
          <div className="kds-empty">
            Memuat pesanan hari ini ({businessDate})...
          </div>
        ) : visibleBills.length === 0 ? (
          <div className="kds-empty">
            {bills.length === 0
              ? `Belum ada pesanan masuk untuk tanggal bisnis ${businessDate}.`
              : `Tidak ada bill dengan status "${activeFilter}".`}
          </div>
        ) : (
          <section
            className="kds-grid"
            aria-label="Daftar bill pesanan dapur"
          >
            {visibleBills.map((bill) => (
              <BillCard
                key={bill.billKey}
                bill={bill}
                showStoreTag={uniqueStoreCount > 1}
                pendingItemKeys={pendingItemKeys}
                onToggleItem={toggleItemVerification}
              />
            ))}
          </section>
        )}
      </main>
    </div>
  )
}
