export const DEFAULT_STORE_TIMEZONE =
  import.meta.env?.VITE_STORE_TIMEZONE || 'Asia/Makassar'

/**
 * Mengubah timestamp ISO / PostgreSQL (mis. "2026-12-08 00:22:49+00")
 * menjadi epoch milliseconds secara aman lintas browser.
 */
export function parseTimestampMs(value) {
  if (!value) return null
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  const normalized = String(value).trim().replace(' ', 'T')
  const ms = Date.parse(normalized)
  return Number.isNaN(ms) ? null : ms
}

/**
 * Mendapatkan tanggal bisnis hari ini (YYYY-MM-DD) berdasarkan zona waktu toko.
 */
export function getTodayBusinessDate(
  nowDate = new Date(),
  timeZone = DEFAULT_STORE_TIMEZONE
) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  return formatter.format(nowDate)
}

/**
 * Memformat waktu transaksi untuk tampilan kartu KDS & Customer Display (HH:mm).
 */
export function formatOrderTime(
  timestamp,
  timeZone = DEFAULT_STORE_TIMEZONE
) {
  const ms = parseTimestampMs(timestamp)
  if (ms === null) return '--:--'
  return new Intl.DateTimeFormat('id-ID', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ms))
}

/**
 * Memformat sisa detik countdown menjadi MM:SS (contoh: 00:30, 00:29, 00:05).
 */
export function formatCountdown(remainingSeconds) {
  const safe = Math.max(0, Math.floor(remainingSeconds))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}
