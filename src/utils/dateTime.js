export function getRuntimeTimeZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (tz) return tz
  } catch {
    // Abaikan bila runtime tidak menyediakan resolvedOptions().timeZone
  }
  return 'UTC'
}

// Fallback sementara dari zona waktu perangkat sebelum tabel public.stores dari Supabase selesai dimuat
export const DEFAULT_STORE_TIMEZONE = getRuntimeTimeZone()

const businessDateFormatters = new Map()
const orderTimeFormatters = new Map()
const dayMonthFormatters = new Map()
const digitalClockFormatters = new Map()

function getCachedFormatter(cache, timeZone, factory) {
  let formatter = cache.get(timeZone)
  if (!formatter) {
    formatter = factory(timeZone)
    cache.set(timeZone, formatter)
  }
  return formatter
}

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
  const formatter = getCachedFormatter(
    businessDateFormatters,
    timeZone,
    (tz) =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
  )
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
  const formatter = getCachedFormatter(
    orderTimeFormatters,
    timeZone,
    (tz) =>
      new Intl.DateTimeFormat('id-ID', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
  )
  return formatter.format(new Date(ms)).replace(/\./g, ':')
}

/**
 * Memformat jam digital 24 jam (HH:mm:ss) dengan formatter ter-cache per zona waktu.
 */
export function formatDigitalClock(
  nowMs,
  timeZone = DEFAULT_STORE_TIMEZONE
) {
  const formatter = getCachedFormatter(
    digitalClockFormatters,
    timeZone,
    (tz) =>
      new Intl.DateTimeFormat('id-ID', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
  )
  return formatter.format(new Date(nowMs)).replace(/\./g, ':')
}

/**
 * Memformat waktu buka/tutup sesi tampilan (HH:mm jika hari sama, DD/MM HH:mm jika lintas hari).
 */
export function formatSessionTimestamp(
  timestamp,
  timeZone = DEFAULT_STORE_TIMEZONE,
  currentBusinessDate = null
) {
  const ms = parseTimestampMs(timestamp)
  if (ms === null) return '--:--'
  const dateObj = new Date(ms)
  const timePart = formatOrderTime(ms, timeZone)
  if (!currentBusinessDate) return timePart

  const sessionDate = getTodayBusinessDate(dateObj, timeZone)
  if (sessionDate === currentBusinessDate) {
    return timePart
  }

  const dayMonthFormatter = getCachedFormatter(
    dayMonthFormatters,
    timeZone,
    (tz) =>
      new Intl.DateTimeFormat('id-ID', {
        timeZone: tz,
        day: '2-digit',
        month: '2-digit',
      })
  )
  return `${dayMonthFormatter.format(dateObj)} ${timePart}`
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
