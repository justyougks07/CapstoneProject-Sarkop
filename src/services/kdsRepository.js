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

export async function fetchRecentBusinessDates(storeId = null, maxDates = 10) {
  if (!supabase) return []
  const dates = []
  let cursor = null

  try {
    for (let i = 0; i < maxDates; i++) {
      let q = supabase
        .from('pos_transactions')
        .select('business_date')
        .order('business_date', { ascending: false })
        .limit(1)

      if (storeId) {
        q = q.eq('store_id', storeId)
      }
      if (cursor) {
        q = q.lt('business_date', cursor)
      }

      const { data, error } = await q
      if (error || !data || data.length === 0) break
      const d = String(data[0].business_date || '').slice(0, 10)
      if (!d) break
      dates.push(d)
      cursor = d
    }
  } catch {
    return dates
  }

  return dates
}

export async function fetchStoreTimezone(storeId = null) {
  if (!supabase) return null

  try {
    if (storeId) {
      const { data, error } = await supabase
        .from('stores')
        .select('id, time_zone')
        .eq('id', storeId)
        .maybeSingle()

      if (error || !data?.time_zone) return null
      return isValidTimeZone(data.time_zone) ? data.time_zone : null
    }

    const { data, error } = await supabase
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

async function selectByCodes(table, storeId, codes) {
  const out = []

  for (let i = 0; i < codes.length; i += CODE_CHUNK_SIZE) {
    const batch = codes.slice(i, i + CODE_CHUNK_SIZE)

    for (let from = 0; ; from += PAGE_SIZE) {
      let q = supabase.from(table).select('*')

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
        throw new Error(`Gagal membaca ${table}: ${error.message}`)
      }
      if (!data || data.length === 0) break
      out.push(...data)
      if (data.length < PAGE_SIZE) break
    }
  }

  return out
}

export async function fetchDailyOrders({ businessDate, storeId = null }) {
  if (!supabase) {
    return {
      transactions: [],
      items: [],
      events: [],
      verifiedMap: new Map(),
    }
  }

  const transactions = []
  for (let from = 0; ; from += PAGE_SIZE) {
    let txQuery = supabase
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
    selectByCodes('pos_transaction_items', storeId, uniqueTxCodes),
    selectByCodes('pos_item_status_events', storeId, uniqueTxCodes),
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

export async function probeRealtimeReadAccess(storeId = null) {
  if (!supabase) {
    return { ok: false, message: 'Supabase belum dikonfigurasi.', warning: null }
  }

  const tables = [
    'pos_transactions',
    'pos_transaction_items',
    'pos_item_status_events',
  ]

  const blocked = []
  let txCount = null

  for (const table of tables) {
    let q = supabase.from(table).select('transaction_code').limit(1)
    if (storeId) {
      q = q.eq('store_id', storeId)
    }
    const { data, error } = await q
    if (error) {
      blocked.push(`${table} (${error.message})`)
    } else if (table === 'pos_transactions') {
      txCount = data?.length ?? 0
    }
  }

  if (blocked.length > 0) {
    return {
      ok: false,
      message: `Akses baca Supabase ditolak (periksa GRANT SELECT & RLS policy untuk role anon): ${blocked.join('; ')}`,
      warning: null,
    }
  }

  if (txCount === 0) {
    return {
      ok: true,
      message: null,
      warning:
        'Probe SELECT limit(1) pada pos_transactions mengembalikan 0 baris. Jika seharusnya ada pesanan, periksa RLS SELECT policy untuk role anon.',
    }
  }

  return { ok: true, message: null, warning: null }
}

async function getLastEventId(storeId, transactionCode, lineNumber) {
  const { data, error } = await supabase
    .from('pos_item_status_events')
    .select('id')
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)
    .eq('line_number', lineNumber)
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) {
    throw new Error(
      `Gagal membaca pos_item_status_events: ${error.message}`
    )
  }

  return data?.id ?? null
}

async function executeSingleStep(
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
    storeId,
    transactionCode,
    lineNumber
  )

  const nowIso = new Date().toISOString()
  const nextDoneAt = toStatus === 'done' ? nowIso : null

  const { data: updatedRows, error: updateError } = await supabase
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
    throw new Error(
      `Gagal memperbarui status item (${currentStatus} -> ${toStatus}): ${updateError.message}`
    )
  }

  if (!updatedRows || updatedRows.length === 0) {
    throw new Error(
      'UPDATE pos_transaction_items tidak mengubah baris (periksa RLS policy UPDATE untuk role anon).'
    )
  }

  const afterEventId = await getLastEventId(
    storeId,
    transactionCode,
    lineNumber
  )

  if (String(afterEventId) === String(beforeEventId)) {
    const { error: insertEventError } = await supabase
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
      throw new Error(
        `Gagal mencatat pos_item_status_events (${currentStatus} -> ${toStatus}): ${insertEventError.message}`
      )
    }
  }

  return {
    line_number: lineNumber,
    status: updatedRows[0]?.status || toStatus,
    done_at: updatedRows[0]?.done_at ?? nextDoneAt,
  }
}

async function applyItemStatusTransition(item, getStepsFn) {
  if (!supabase) {
    throw new Error('Supabase belum dikonfigurasi.')
  }
  if (!item?.store_id || !item?.transaction_code || item?.line_number == null) {
    throw new Error('Identitas item tidak lengkap (store_id, transaction_code, line_number).')
  }

  const storeId = item.store_id
  const transactionCode = item.transaction_code
  const lineNumber = item.line_number

  const { data: currentRow, error: fetchError } = await supabase
    .from('pos_transaction_items')
    .select('line_number, status, done_at')
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)
    .eq('line_number', lineNumber)
    .single()

  if (fetchError) {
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

export async function verifyOrderItem(item) {
  return applyItemStatusTransition(item, getTransitionStepsToDone)
}

export async function unverifyOrderItem(item) {
  return applyItemStatusTransition(item, getUncheckTransitionSteps)
}

export async function advanceOrderItemNext(item) {
  return applyItemStatusTransition(item, (from) => {
    const next = getNextItemStatus(from)
    return next ? [next] : []
  })
}

export async function setOrderItemStatus(item, toStatus) {
  return applyItemStatusTransition(item, (from) => {
    if (from === toStatus) return []
    if (!canTransitionItemStatus(from, toStatus)) {
      throw new Error(
        `Transisi status dari "${from}" ke "${toStatus}" tidak diizinkan oleh STATUS_FLOW.`
      )
    }
    return [toStatus]
  })
}

export async function advanceTransactionItemsNext(storeId, transactionCode) {
  if (!supabase) {
    throw new Error('Supabase belum dikonfigurasi.')
  }
  if (!storeId || !transactionCode) {
    throw new Error('Identitas transaksi tidak lengkap.')
  }

  const { data: rows, error: fetchError } = await supabase
    .from('pos_transaction_items')
    .select('line_number, status, done_at')
    .eq('store_id', storeId)
    .eq('transaction_code', transactionCode)
    .order('line_number', { ascending: true })

  if (fetchError) {
    throw new Error(`Gagal membaca item transaksi: ${fetchError.message}`)
  }

  const updated = []
  for (const row of rows || []) {
    if (row.line_number == null) continue
    const from = row.status || 'pending'
    const next = getNextItemStatus(from)
    if (!next) continue

    const res = await executeSingleStep(
      storeId,
      transactionCode,
      row.line_number,
      from,
      next
    )
    updated.push(res)
  }

  return updated
}

export function subscribeToOrderChanges({
  storeId = null,
  onTransactionChange,
  onItemChange,
  onEventChange,
  onStatusChange,
}) {
  if (!supabase) {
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
      supabase.removeChannel(ch)
    }
  }

  const connect = () => {
    if (disposed) return
    cleanupChannel()
    onStatusChange?.('CONNECTING')

    const channelName = `sarkop-kds-${storeId || 'all'}-${Date.now()}`
    activeChannel = supabase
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
      .on(
        'postgres_changes',
        buildFilterConfig('pos_item_status_events'),
        (payload) => onEventChange?.(payload)
      )
      .subscribe((status, err) => {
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
