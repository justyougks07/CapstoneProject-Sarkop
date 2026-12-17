import { DEFAULT_STORE_TIMEZONE } from '../utils/dateTime.js'
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient.js'
import {
  canTransitionItemStatus,
  deriveVerifiedMap,
  getBillKey,
  getNextItemStatus,
  getTransitionStepsToDone,
  getUncheckTransitionSteps,
  STATUS_FLOW,
} from '../utils/kdsLogic.js'

export const isRepositoryConfigured = isSupabaseConfigured
export const REPOSITORY_MODE_LABEL = 'Supabase Realtime (pos_transaction_items)'
export const UNAUTHORIZED_UPDATE_MESSAGE =
  'Tidak punya izin mengubah status. Pastikan login dengan akun checker.'

export class SessionExpiredError extends Error {
  constructor(message = 'Sesi Anda telah kedaluwarsa. Silakan masuk kembali.') {
    super(message)
    this.name = 'SessionExpiredError'
  }
}

export function isSessionExpiredError(err) {
  if (!err) return false
  if (err instanceof SessionExpiredError || err.name === 'SessionExpiredError') {
    return true
  }
  const msg = String(err.message || '').toLowerCase()
  return (
    msg.includes('jwt expired') ||
    msg.includes('invalid jwt') ||
    msg.includes('session_not_found') ||
    msg.includes('auth session missing') ||
    err.status === 401
  )
}

const CODE_CHUNK_SIZE = 100
const PAGE_SIZE = 1000
const RECONNECT_DELAY_MS = 4000

function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export async function fetchActiveStores(client = supabase) {
  if (!client) return []

  const { data, error } = await client
    .from('stores')
    .select('id, name, time_zone, utc_offset, is_default, active')
    .eq('active', true)
    .order('is_default', { ascending: false })
    .order('name', { ascending: true })

  if (error) {
    if (isSessionExpiredError(error)) {
      throw new SessionExpiredError()
    }
    throw new Error(`Gagal membaca daftar cabang (stores): ${error.message}`)
  }

  return (data || []).map((row) => ({
    ...row,
    time_zone: isValidTimeZone(row.time_zone)
      ? row.time_zone
      : DEFAULT_STORE_TIMEZONE,
  }))
}

export async function fetchStoreTimezone(storeId = null, client = supabase) {
  if (!client) return null

  try {
    if (storeId) {
      const { data, error } = await client
        .from('stores')
        .select('id, time_zone')
        .eq('id', storeId)
        .maybeSingle()

      if (error || !data?.time_zone) return null
      return isValidTimeZone(data.time_zone) ? data.time_zone : null
    }

    const { data, error } = await client
      .from('stores')
      .select('id, time_zone, is_default, active')
      .eq('active', true)
      .order('is_default', { ascending: false })
      .limit(10)

    if (error || !Array.isArray(data) || data.length === 0) return null
    const preferred = data.find((s) => s.is_default && isValidTimeZone(s.time_zone))
    if (preferred) return preferred.time_zone
    const firstValid = data.find((s) => isValidTimeZone(s.time_zone))
    return firstValid ? firstValid.time_zone : null
  } catch {
    return null
  }
}

async function selectByCodes(table, storeId, codes, client = supabase) {
  const out = []

  for (let i = 0; i < codes.length; i += CODE_CHUNK_SIZE) {
    const batch = codes.slice(i, i + CODE_CHUNK_SIZE)

    for (let from = 0; ; from += PAGE_SIZE) {
      let q = client.from(table).select('*')

      if (storeId) {
        q = q.eq('store_id', storeId)
      }

      q = q
        .in('transaction_code', batch)
        .order('transaction_code')
        .order('line_number')

      if (table === 'pos_item_status_events') {
        q = q.order('id')
      }

      const { data, error } = await q.range(from, from + PAGE_SIZE - 1)
      if (error) {
        if (isSessionExpiredError(error)) {
          throw new SessionExpiredError()
        }
        throw new Error(`Gagal membaca ${table}: ${error.message}`)
      }
      if (!data || data.length === 0) break
      out.push(...data)
      if (data.length < PAGE_SIZE) break
    }
  }

  return out
}

export async function fetchDailyOrders({
  businessDate,
  storeId = null,
  includeEvents = true,
  client = supabase,
}) {
  if (!client) {
    return {
      transactions: [],
      items: [],
      events: [],
      verifiedMap: new Map(),
    }
  }

  const transactions = []
  for (let from = 0; ; from += PAGE_SIZE) {
    let txQuery = client
      .from('pos_transactions')
      .select('*')
      .eq('business_date', businessDate)
      .order('occurred_at', { ascending: false })
      .order('store_id')
      .order('transaction_code')

    if (storeId) {
      txQuery = txQuery.eq('store_id', storeId)
    }

    const { data, error } = await txQuery.range(from, from + PAGE_SIZE - 1)
    if (error) {
      if (isSessionExpiredError(error)) {
        throw new SessionExpiredError()
      }
      throw new Error(`Gagal membaca pos_transactions: ${error.message}`)
    }
    if (!data || data.length === 0) break
    transactions.push(...data)
    if (data.length < PAGE_SIZE) break
  }

  if (transactions.length === 0) {
    return {
      transactions: [],
      items: [],
      events: [],
      verifiedMap: new Map(),
    }
  }

  const validBillKeys = new Set(
    transactions.map((tx) => getBillKey(tx.store_id, tx.transaction_code))
  )
  const uniqueTxCodes = [
    ...new Set(transactions.map((tx) => tx.transaction_code)),
  ]

  const [rawItems, rawEvents] = await Promise.all([
    selectByCodes('pos_transaction_items', storeId, uniqueTxCodes, client),
    includeEvents
      ? selectByCodes('pos_item_status_events', storeId, uniqueTxCodes, client)
      : Promise.resolve([]),
  ])

  const items = rawItems.filter(
    (row) =>
      row &&
      row.line_number != null &&
      validBillKeys.has(getBillKey(row.store_id, row.transaction_code))
  )

  const events = rawEvents
    .filter(
      (row) =>
        row &&
        row.line_number != null &&
        validBillKeys.has(getBillKey(row.store_id, row.transaction_code))
    )
    .sort((a, b) => Number(b.id) - Number(a.id))

  return {
    transactions,
    items,
    events,
    verifiedMap: deriveVerifiedMap(items),
  }
}

export async function probeRealtimeReadAccess(
  storeId = null,
  { includeEvents = true, client = supabase } = {}
) {
  if (!client) {
    return { ok: false, message: 'Supabase belum dikonfigurasi.', warning: null }
  }

  const tables = includeEvents
    ? ['pos_transactions', 'pos_transaction_items', 'pos_item_status_events']
    : ['pos_transactions', 'pos_transaction_items']

  const blocked = []
  let txCount = null

  for (const table of tables) {
    let q = client.from(table).select('transaction_code').limit(1)
    if (storeId) {
      q = q.eq('store_id', storeId)
    }
    const { data, error } = await q
    if (error) {
      if (isSessionExpiredError(error)) {
        return { ok: false, sessionExpired: true, message: null, warning: null }
      }
      blocked.push(`${table} (${error.message})`)
    } else if (table === 'pos_transactions') {
      txCount = data?.length ?? 0
    }
  }

  if (blocked.length > 0) {
    return {
      ok: false,
      message: `Akses baca Supabase ditolak (periksa GRANT SELECT & RLS policy): ${blocked.join('; ')}`,
      warning: null,
    }
  }

  if (txCount === 0) {
    return {
      ok: true,
      message: null,
      warning:
        'Probe SELECT limit(1) pada pos_transactions mengembalikan 0 baris. Jika seharusnya ada pesanan, periksa RLS SELECT policy.',
    }
  }

  return { ok: true, message: null, warning: null }
}

async function getLastEventId(client, storeId, transactionCode, lineNumber) {
  const { data, error } = await client
    .from('pos_item_status_events')
    .select('id')
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)
    .eq('line_number', lineNumber)
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) {
    if (isSessionExpiredError(error)) {
      throw new SessionExpiredError()
    }
    throw new Error(
      `Gagal membaca pos_item_status_events: ${error.message}`
    )
  }

  return data?.id ?? null
}

async function executeSingleStep(
  client,
  storeId,
  transactionCode,
  lineNumber,
  currentStatus,
  toStatus
) {
  const allowedTargets = STATUS_FLOW[currentStatus] || []
  if (!allowedTargets.includes(toStatus)) {
    throw new Error(
      `Transisi status dari "${currentStatus}" ke "${toStatus}" melanggar STATUS_FLOW.`
    )
  }

  const beforeEventId = await getLastEventId(
    client,
    storeId,
    transactionCode,
    lineNumber
  )

  const nowIso = new Date().toISOString()
  const nextDoneAt = toStatus === 'done' ? nowIso : null

  const { data: updatedRows, error: updateError } = await client
    .from('pos_transaction_items')
    .update({
      status: toStatus,
      done_at: nextDoneAt,
    })
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)
    .eq('line_number', lineNumber)
    .select('line_number, status, done_at')

  if (updateError) {
    if (isSessionExpiredError(updateError)) {
      throw new SessionExpiredError()
    }
    throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
  }

  if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
    throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
  }

  const afterEventId = await getLastEventId(
    client,
    storeId,
    transactionCode,
    lineNumber
  )

  if (String(afterEventId) === String(beforeEventId)) {
    const { error: insertEventError } = await client
      .from('pos_item_status_events')
      .insert({
        store_id: storeId,
        transaction_code: transactionCode,
        line_number: lineNumber,
        from_status: currentStatus,
        to_status: toStatus,
        changed_at: nowIso,
      })

    if (insertEventError) {
      if (isSessionExpiredError(insertEventError)) {
        throw new SessionExpiredError()
      }
      throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
    }
  }

  return {
    status: updatedRows[0]?.status || toStatus,
    done_at: updatedRows[0]?.done_at ?? nextDoneAt,
  }
}

export async function applyItemStatusTransition(
  item,
  getStepsFn,
  client = supabase
) {
  if (!client) {
    throw new Error('Supabase belum dikonfigurasi.')
  }
  if (!item?.store_id || !item?.transaction_code || item?.line_number == null) {
    throw new Error(
      'Identitas item tidak lengkap (store_id, transaction_code, line_number).'
    )
  }

  const storeId = item.store_id
  const transactionCode = item.transaction_code
  const lineNumber = item.line_number

  const { data: currentRow, error: fetchError } = await client
    .from('pos_transaction_items')
    .select('line_number, status, done_at')
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)
    .eq('line_number', lineNumber)
    .single()

  if (fetchError) {
    if (isSessionExpiredError(fetchError)) {
      throw new SessionExpiredError()
    }
    throw new Error(
      `Gagal membaca status item saat ini: ${fetchError.message}`
    )
  }

  let currentStatus = currentRow?.status || 'pending'
  let currentDoneAt = currentRow?.done_at ?? null
  const steps = getStepsFn(currentStatus)

  if (steps.length === 0) {
    return { status: currentStatus, done_at: currentDoneAt }
  }

  for (const toStatus of steps) {
    const res = await executeSingleStep(
      client,
      storeId,
      transactionCode,
      lineNumber,
      currentStatus,
      toStatus
    )
    currentStatus = res.status
    currentDoneAt = res.done_at
  }

  return { status: currentStatus, done_at: currentDoneAt }
}

/**
 * Memindahkan status 1 unit item melalui tabel pos_item_status_events dan
 * menyinkronkan status agregat (status & done_at) pada pos_transaction_items.
 */
export async function transitionItemUnitStatus({
  item,
  fromStatus,
  toStatus,
  nextAggregateStatus,
  client = supabase,
}) {
  if (!client) {
    throw new Error('Supabase belum dikonfigurasi.')
  }
  if (!item?.store_id || !item?.transaction_code || item?.line_number == null) {
    throw new Error(
      'Identitas item tidak lengkap (store_id, transaction_code, line_number).'
    )
  }

  const storeId = item.store_id
  const transactionCode = item.transaction_code
  const lineNumber = Number(item.line_number)
  const fromVal = fromStatus || 'pending'
  const toVal = toStatus
  const aggVal = nextAggregateStatus || toVal
  const nowIso = new Date().toISOString()
  const nextDoneAt = aggVal === 'done' ? nowIso : null

  const { data: insertedEvent, error: insertEventError } = await client
    .from('pos_item_status_events')
    .insert({
      store_id: storeId,
      transaction_code: transactionCode,
      line_number: lineNumber,
      from_status: fromVal,
      to_status: toVal,
      changed_at: nowIso,
    })
    .select('*')
    .single()

  if (insertEventError) {
    if (isSessionExpiredError(insertEventError)) {
      throw new SessionExpiredError()
    }
    throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
  }

  const { data: updatedRows, error: updateError } = await client
    .from('pos_transaction_items')
    .update({
      status: aggVal,
      done_at: nextDoneAt,
    })
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)
    .eq('line_number', lineNumber)
    .select('line_number, status, done_at')

  if (updateError) {
    if (isSessionExpiredError(updateError)) {
      throw new SessionExpiredError()
    }
    throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
  }

  if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
    throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
  }

  return {
    event: insertedEvent,
    status: updatedRows[0]?.status || aggVal,
    done_at: updatedRows[0]?.done_at ?? nextDoneAt,
  }
}

/**
 * Memindahkan banyak unit sekaligus dalam 1 batch INSERT event ke pos_item_status_events
 * dan UPDATE status agregat tiap line_number yang terdampak (dipakai oleh menu Hold / Batch).
 *
 * Parameter `entries`: array of
 *   { item, unitTransitions: [{ fromStatus, toStatus }], nextAggregateStatus }
 */
export async function transitionItemsUnitsBatch({
  storeId,
  transactionCode,
  entries = [],
  client = supabase,
}) {
  if (!client) {
    throw new Error('Supabase belum dikonfigurasi.')
  }
  if (!storeId || !transactionCode) {
    throw new Error('Identitas transaksi tidak lengkap.')
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    return { events: [], updatedItems: [] }
  }

  const nowIso = new Date().toISOString()
  const eventPayloads = []

  for (const entry of entries) {
    const lineNumber = Number(entry.item.line_number)
    for (const tr of entry.unitTransitions || []) {
      if (!tr.toStatus || tr.fromStatus === tr.toStatus) continue
      eventPayloads.push({
        store_id: storeId,
        transaction_code: transactionCode,
        line_number: lineNumber,
        from_status: tr.fromStatus || 'pending',
        to_status: tr.toStatus,
        changed_at: nowIso,
      })
    }
  }

  if (eventPayloads.length === 0) {
    return { events: [], updatedItems: [] }
  }

  const { data: insertedEvents, error: insertError } = await client
    .from('pos_item_status_events')
    .insert(eventPayloads)
    .select('*')

  if (insertError) {
    if (isSessionExpiredError(insertError)) {
      throw new SessionExpiredError()
    }
    throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
  }

  const updatedItems = []
  for (const entry of entries) {
    const lineNumber = Number(entry.item.line_number)
    const aggVal = entry.nextAggregateStatus
    const nextDoneAt = aggVal === 'done' ? nowIso : null

    const { data: updatedRows, error: updateError } = await client
      .from('pos_transaction_items')
      .update({
        status: aggVal,
        done_at: nextDoneAt,
      })
      .eq('store_id', storeId)
      .eq('transaction_code', transactionCode)
      .eq('line_number', lineNumber)
      .select('line_number, status, done_at')

    if (updateError) {
      if (isSessionExpiredError(updateError)) {
        throw new SessionExpiredError()
      }
      throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
    }
    if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
      throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
    }

    updatedItems.push({
      itemKey: entry.item.itemKey,
      line_number: lineNumber,
      status: updatedRows[0]?.status || aggVal,
      done_at: updatedRows[0]?.done_at ?? nextDoneAt,
    })
  }

  return {
    events: insertedEvents || [],
    updatedItems,
  }
}

export async function verifyOrderItem(item, client = supabase) {
  return applyItemStatusTransition(item, getTransitionStepsToDone, client)
}

export async function completeOrderItemDirectly(item, client = supabase) {
  if (!client) {
    throw new Error('Supabase belum dikonfigurasi.')
  }
  if (!item?.store_id || !item?.transaction_code || item?.line_number == null) {
    throw new Error(
      'Identitas item tidak lengkap (store_id, transaction_code, line_number).'
    )
  }

  const storeId = item.store_id
  const transactionCode = item.transaction_code
  const lineNumber = item.line_number

  const { data: currentRow, error: fetchError } = await client
    .from('pos_transaction_items')
    .select('line_number, status, done_at')
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)
    .eq('line_number', lineNumber)
    .single()

  if (fetchError) {
    if (isSessionExpiredError(fetchError)) {
      throw new SessionExpiredError()
    }
    throw new Error(
      `Gagal membaca status item saat ini: ${fetchError.message}`
    )
  }

  const currentStatus = currentRow?.status || 'pending'
  if (currentStatus === 'done' || currentStatus === 'cancelled') {
    return {
      status: currentStatus,
      done_at: currentRow?.done_at ?? null,
    }
  }

  const updatedRows = await completeTargetRowsDirectly(
    client,
    storeId,
    transactionCode,
    [currentRow]
  )
  return {
    status: updatedRows[0]?.status || 'done',
    done_at: updatedRows[0]?.done_at ?? null,
  }
}

export async function unverifyOrderItem(item, client = supabase) {
  return applyItemStatusTransition(item, getUncheckTransitionSteps, client)
}

export async function advanceOrderItemNext(item, client = supabase) {
  return applyItemStatusTransition(
    item,
    (from) => {
      const next = getNextItemStatus(from)
      return next ? [next] : []
    },
    client
  )
}

export async function setOrderItemStatus(item, toStatus, client = supabase) {
  return applyItemStatusTransition(
    item,
    (from) => {
      if (from === toStatus) return []
      if (!canTransitionItemStatus(from, toStatus)) {
        throw new Error(
          `Transisi status dari "${from}" ke "${toStatus}" tidak diizinkan oleh STATUS_FLOW.`
        )
      }
      return [toStatus]
    },
    client
  )
}

export async function advanceTransactionItemsNext(
  storeId,
  transactionCode,
  client = supabase
) {
  if (!client) {
    throw new Error('Supabase belum dikonfigurasi.')
  }
  if (!storeId || !transactionCode) {
    throw new Error('Identitas transaksi tidak lengkap.')
  }

  const { data: rows, error: fetchError } = await client
    .from('pos_transaction_items')
    .select('line_number, status, done_at')
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)
    .order('line_number', { ascending: true })

  if (fetchError) {
    if (isSessionExpiredError(fetchError)) {
      throw new SessionExpiredError()
    }
    throw new Error(`Gagal membaca item transaksi: ${fetchError.message}`)
  }

  const updated = []
  for (const row of rows || []) {
    if (row.line_number == null) continue
    const from = row.status || 'pending'
    const next = getNextItemStatus(from)
    if (!next) continue

    const res = await executeSingleStep(
      client,
      storeId,
      transactionCode,
      row.line_number,
      from,
      next
    )
    updated.push({
      line_number: row.line_number,
      status: res.status,
      done_at: res.done_at,
    })
  }

  return updated
}

async function completeTargetRowsDirectly(
  client,
  storeId,
  transactionCode,
  targets
) {
  if (targets.length === 0) return []

  const beforeEventIds = new Map()
  for (const row of targets) {
    const evId = await getLastEventId(
      client,
      storeId,
      transactionCode,
      row.line_number
    )
    beforeEventIds.set(Number(row.line_number), evId)
  }

  const nowIso = new Date().toISOString()
  const targetLineNumbers = targets.map((t) => t.line_number)

  let updateQuery = client
    .from('pos_transaction_items')
    .update({
      status: 'done',
      done_at: nowIso,
    })
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)

  updateQuery =
    targetLineNumbers.length === 1
      ? updateQuery.eq('line_number', targetLineNumbers[0])
      : updateQuery.in('line_number', targetLineNumbers)

  const { data: updatedRows, error: updateError } = await updateQuery.select(
    'line_number, status, done_at'
  )

  if (updateError) {
    if (isSessionExpiredError(updateError)) {
      throw new SessionExpiredError()
    }
    throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
  }

  if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
    throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
  }

  const originByLine = new Map(
    targets.map((t) => [Number(t.line_number), t.status || 'pending'])
  )

  for (const row of updatedRows) {
    if (row.line_number == null) continue
    const lineNum = Number(row.line_number)
    const beforeId = beforeEventIds.get(lineNum) ?? null
    const afterId = await getLastEventId(
      client,
      storeId,
      transactionCode,
      row.line_number
    )
    if (String(afterId) === String(beforeId)) {
      const { error: insertEventError } = await client
        .from('pos_item_status_events')
        .insert({
          store_id: storeId,
          transaction_code: transactionCode,
          line_number: row.line_number,
          from_status: originByLine.get(lineNum) || 'pending',
          to_status: 'done',
          changed_at: nowIso,
        })
      if (insertEventError) {
        if (isSessionExpiredError(insertEventError)) {
          throw new SessionExpiredError()
        }
        throw new Error(UNAUTHORIZED_UPDATE_MESSAGE)
      }
    }
  }

  return updatedRows
}

/**
 * Menyelesaikan seluruh item aktif dalam satu transaksi langsung ke status 'done'
 * dalam satu UPDATE (digunakan saat gesture swipe selesai pada kartu bill).
 */
export async function completeTransactionItemsDirectly(
  storeId,
  transactionCode,
  client = supabase
) {
  if (!client) {
    throw new Error('Supabase belum dikonfigurasi.')
  }
  if (!storeId || !transactionCode) {
    throw new Error('Identitas transaksi tidak lengkap.')
  }

  const { data: rows, error: fetchError } = await client
    .from('pos_transaction_items')
    .select('line_number, status, done_at')
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)
    .order('line_number', { ascending: true })

  if (fetchError) {
    if (isSessionExpiredError(fetchError)) {
      throw new SessionExpiredError()
    }
    throw new Error(`Gagal membaca item transaksi: ${fetchError.message}`)
  }

  const targets = (rows || []).filter(
    (row) =>
      row.line_number != null &&
      row.status !== 'done' &&
      row.status !== 'cancelled'
  )

  return completeTargetRowsDirectly(client, storeId, transactionCode, targets)
}

export function subscribeToOrderChanges({
  storeId = null,
  includeEvents = true,
  onTransactionChange,
  onItemChange,
  onEventChange,
  onStatusChange,
  client = supabase,
}) {
  if (!client) {
    onStatusChange?.('UNCONFIGURED')
    return () => {}
  }

  let disposed = false
  let activeChannel = null
  let reconnectTimer = null

  const buildFilterConfig = (table) => {
    const cfg = {
      event: '*',
      schema: 'public',
      table,
    }
    if (storeId) {
      cfg.filter = `store_id=eq.${storeId}`
    }
    return cfg
  }

  const cleanupChannel = () => {
    if (activeChannel) {
      const ch = activeChannel
      activeChannel = null
      client.removeChannel(ch)
    }
  }

  const connect = () => {
    if (disposed) return
    cleanupChannel()
    onStatusChange?.('CONNECTING')

    const channelName = `sarkop-kds-${storeId || 'all'}-${Date.now()}`
    let ch = client
      .channel(channelName)
      .on(
        'postgres_changes',
        buildFilterConfig('pos_transactions'),
        (payload) => onTransactionChange?.(payload)
      )
      .on(
        'postgres_changes',
        buildFilterConfig('pos_transaction_items'),
        (payload) => onItemChange?.(payload)
      )

    if (includeEvents) {
      ch = ch.on(
        'postgres_changes',
        buildFilterConfig('pos_item_status_events'),
        (payload) => onEventChange?.(payload)
      )
    }

    activeChannel = ch.subscribe((status, err) => {
        if (disposed) return
        if (status === 'SUBSCRIBED') {
          onStatusChange?.('ONLINE')
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          onStatusChange?.('OFFLINE', err)
          if (!reconnectTimer) {
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null
              connect()
            }, RECONNECT_DELAY_MS)
          }
        } else if (status === 'CLOSED') {
          onStatusChange?.('OFFLINE', err)
        } else {
          onStatusChange?.('CONNECTING')
        }
      })
  }

  connect()

  return () => {
    disposed = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    cleanupChannel()
  }
}

export { isSupabaseConfigured }
