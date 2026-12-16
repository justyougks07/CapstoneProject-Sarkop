import { parseTimestampMs } from './dateTime.js'

export const DISPLAY_SESSION_STORAGE_KEY = 'sarkop.kds.displaySession.v1'
export const SESSION_SCOPE_SINCE_OPEN = 'since_open'
export const SESSION_SCOPE_ALL_TODAY = 'all_today'

function normalizeScope(value) {
  return value === SESSION_SCOPE_ALL_TODAY
    ? SESSION_SCOPE_ALL_TODAY
    : SESSION_SCOPE_SINCE_OPEN
}

function normalizeSummary(raw) {
  if (!raw || typeof raw !== 'object') return null
  const total = Number(raw.total)
  const dalamProses = Number(raw.dalamProses)
  const selesai = Number(raw.selesai)
  if (
    !Number.isFinite(total) ||
    !Number.isFinite(dalamProses) ||
    !Number.isFinite(selesai)
  ) {
    return null
  }
  return {
    total: Math.max(0, Math.floor(total)),
    dalamProses: Math.max(0, Math.floor(dalamProses)),
    selesai: Math.max(0, Math.floor(selesai)),
  }
}

function normalizeClosedRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.openedAt !== 'string' || parseTimestampMs(raw.openedAt) === null) {
    return null
  }
  const closedAt =
    typeof raw.closedAt === 'string' && parseTimestampMs(raw.closedAt) !== null
      ? raw.closedAt
      : null
  const sessionNumber = Math.max(1, Math.floor(Number(raw.sessionNumber) || 1))
  const businessDate =
    typeof raw.businessDate === 'string' && raw.businessDate.trim()
      ? raw.businessDate.trim().slice(0, 10)
      : null

  return {
    sessionId:
      typeof raw.sessionId === 'string' && raw.sessionId.trim()
        ? raw.sessionId.trim()
        : `${businessDate || 'session'}-${sessionNumber}`,
    sessionNumber,
    businessDate,
    openedAt: raw.openedAt,
    closedAt,
    scope: normalizeScope(raw.scope),
    summary: normalizeSummary(raw.summary),
  }
}

export function createDefaultDisplaySession() {
  return {
    isOpen: false,
    sessionId: null,
    sessionNumber: 0,
    businessDate: null,
    openedAt: null,
    scope: SESSION_SCOPE_SINCE_OPEN,
    lastClosedSession: null,
  }
}

export function normalizeDisplaySession(raw) {
  if (!raw || typeof raw !== 'object') {
    return createDefaultDisplaySession()
  }

  const lastClosedSession = normalizeClosedRecord(raw.lastClosedSession)
  const isOpen = Boolean(raw.isOpen)
  const openedAt =
    typeof raw.openedAt === 'string' && parseTimestampMs(raw.openedAt) !== null
      ? raw.openedAt
      : null

  if (!isOpen || !openedAt) {
    return {
      ...createDefaultDisplaySession(),
      sessionNumber: Math.max(
        0,
        Math.floor(Number(raw.sessionNumber) || lastClosedSession?.sessionNumber || 0)
      ),
      businessDate:
        typeof raw.businessDate === 'string' && raw.businessDate.trim()
          ? raw.businessDate.trim().slice(0, 10)
          : lastClosedSession?.businessDate ?? null,
      scope: normalizeScope(raw.scope),
      lastClosedSession,
    }
  }

  const sessionNumber = Math.max(1, Math.floor(Number(raw.sessionNumber) || 1))
  const businessDate =
    typeof raw.businessDate === 'string' && raw.businessDate.trim()
      ? raw.businessDate.trim().slice(0, 10)
      : null

  return {
    isOpen: true,
    sessionId:
      typeof raw.sessionId === 'string' && raw.sessionId.trim()
        ? raw.sessionId.trim()
        : `${businessDate || 'session'}-${sessionNumber}`,
    sessionNumber,
    businessDate,
    openedAt,
    scope: normalizeScope(raw.scope),
    lastClosedSession,
  }
}

function getDefaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage
    }
  } catch {
    // Abaikan jika storage diblokir
  }
  return null
}

export function loadDisplaySession(storage = getDefaultStorage()) {
  if (!storage) return createDefaultDisplaySession()
  try {
    const raw = storage.getItem(DISPLAY_SESSION_STORAGE_KEY)
    if (!raw) return createDefaultDisplaySession()
    return normalizeDisplaySession(JSON.parse(raw))
  } catch {
    return createDefaultDisplaySession()
  }
}

export function saveDisplaySession(session, storage = getDefaultStorage()) {
  const normalized = normalizeDisplaySession(session)
  if (!storage) return normalized
  try {
    storage.setItem(DISPLAY_SESSION_STORAGE_KEY, JSON.stringify(normalized))
  } catch {
    // Abaikan kegagalan kuota/private mode
  }
  return normalized
}

export function openNewDisplaySession(
  prevSession,
  { scope = SESSION_SCOPE_SINCE_OPEN, businessDate = null, nowMs = Date.now() } = {}
) {
  const prev = normalizeDisplaySession(prevSession)
  const cleanDate =
    typeof businessDate === 'string' && businessDate.trim()
      ? businessDate.trim().slice(0, 10)
      : prev.businessDate
  const sameDate = Boolean(cleanDate && prev.businessDate === cleanDate)
  const nextNumber = sameDate ? prev.sessionNumber + 1 : 1
  const openedAt = new Date(nowMs).toISOString()

  return normalizeDisplaySession({
    isOpen: true,
    sessionId: `${cleanDate || 'session'}-${nextNumber}`,
    sessionNumber: nextNumber,
    businessDate: cleanDate,
    openedAt,
    scope: normalizeScope(scope),
    lastClosedSession: prev.lastClosedSession,
  })
}

export function closeDisplaySession(
  prevSession,
  { summary = null, nowMs = Date.now() } = {}
) {
  const prev = normalizeDisplaySession(prevSession)
  if (!prev.isOpen) return prev

  const closedRecord = {
    sessionId: prev.sessionId,
    sessionNumber: prev.sessionNumber,
    businessDate: prev.businessDate,
    openedAt: prev.openedAt,
    closedAt: new Date(nowMs).toISOString(),
    scope: prev.scope,
    summary: normalizeSummary(summary),
  }

  return normalizeDisplaySession({
    isOpen: false,
    sessionId: null,
    sessionNumber: prev.sessionNumber,
    businessDate: prev.businessDate,
    openedAt: null,
    scope: prev.scope,
    lastClosedSession: closedRecord,
  })
}

export function resumeLastDisplaySession(prevSession) {
  const prev = normalizeDisplaySession(prevSession)
  if (prev.isOpen || !prev.lastClosedSession) return prev

  const last = prev.lastClosedSession
  return normalizeDisplaySession({
    isOpen: true,
    sessionId: last.sessionId,
    sessionNumber: last.sessionNumber,
    businessDate: last.businessDate,
    openedAt: last.openedAt,
    scope: last.scope,
    lastClosedSession: null,
  })
}

export function updateDisplaySessionScope(prevSession, nextScope) {
  const prev = normalizeDisplaySession(prevSession)
  return normalizeDisplaySession({
    ...prev,
    scope: normalizeScope(nextScope),
  })
}

/**
 * Menyaring daftar bill agar hanya menampilkan data sesuai sesi tampilan aktif.
 * - Saat sesi tertutup: tidak menampilkan bill (array kosong).
 * - Saat scope 'all_today': menampilkan seluruh bill pada tanggal bisnis.
 * - Saat scope 'since_open': hanya menampilkan bill yang masuk sejak sesi dibuka.
 */
export function filterBillsByDisplaySession(bills = [], displaySession) {
  if (!displaySession?.isOpen) return []
  if (displaySession.scope === SESSION_SCOPE_ALL_TODAY) {
    return bills
  }

  const openedAtMs = parseTimestampMs(displaySession.openedAt)
  if (openedAtMs === null) return bills

  return bills.filter((bill) => {
    const billMs = bill.occurredAtMs || parseTimestampMs(bill.occurredAt) || 0
    return billMs >= openedAtMs
  })
}

/**
 * Menyaring audit events agar selaras dengan bill yang tampil pada sesi aktif.
 */
export function filterEventsBySessionBills(events = [], sessionBills = []) {
  if (!Array.isArray(events) || events.length === 0) return []
  if (!Array.isArray(sessionBills) || sessionBills.length === 0) return []

  const allowedKeys = new Set(sessionBills.map((bill) => bill.billKey))
  return events.filter((ev) => {
    if (!ev?.store_id || !ev?.transaction_code) return false
    return allowedKeys.has(`${String(ev.store_id)}::${String(ev.transaction_code)}`)
  })
}
