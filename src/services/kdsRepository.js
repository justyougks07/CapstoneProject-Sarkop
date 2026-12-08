import { createClient } from '@supabase/supabase-js'
import {
  assertSafeFrontendKey,
  isSupabaseConfigured,
  supabase,
} from '../lib/supabaseClient.js'
import { getBillKey, getItemKey } from '../utils/kdsLogic.js'

/**
 * Mode Branch 2 (Default / sesuai agent.md):
 * Menggunakan tabel terpisah `pesanan_selesai` untuk menyimpan item terverifikasi.
 * Mendukung 1 proyek Supabase (VITE_SUPABASE_URL/KEY) ATAU 2 proyek terpisah
 * (VITE_CORE_SUPABASE_* & VITE_NONCORE_SUPABASE_*) tanpa mengubah kode UI.
 */
const coreUrl = import.meta.env.VITE_CORE_SUPABASE_URL
const coreKey = import.meta.env.VITE_CORE_SUPABASE_PUBLISHABLE_KEY
const nonCoreUrl = import.meta.env.VITE_NONCORE_SUPABASE_URL
const nonCoreKey = import.meta.env.VITE_NONCORE_SUPABASE_PUBLISHABLE_KEY

assertSafeFrontendKey(coreKey, 'VITE_CORE_SUPABASE_PUBLISHABLE_KEY')
assertSafeFrontendKey(nonCoreKey, 'VITE_NONCORE_SUPABASE_PUBLISHABLE_KEY')

const coreClient =
  coreUrl && coreKey ? createClient(coreUrl, coreKey) : supabase
const nonCoreClient =
  nonCoreUrl && nonCoreKey ? createClient(nonCoreUrl, nonCoreKey) : supabase

export const isRepositoryConfigured = Boolean(coreClient && nonCoreClient)
export const REPOSITORY_MODE_LABEL = 'Tabel Tracking Terpisah (pesanan_selesai)'

const CHUNK_SIZE = 200

function chunkArray(arr, size) {
  const chunks = []
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size))
  }
  return chunks
}

export async function fetchDailyOrders({ businessDate, storeId = null }) {
  if (!coreClient || !nonCoreClient) {
    return { transactions: [], items: [], verifiedMap: new Map() }
  }

  let txQuery = coreClient
    .from('pos_transactions')
    .select('*')
    .eq('business_date', businessDate)
    .order('occurred_at', { ascending: true })

  if (storeId) {
    txQuery = txQuery.eq('store_id', storeId)
  }

  const { data: transactions, error: txError } = await txQuery
  if (txError) {
    throw new Error(`Gagal membaca pos_transactions: ${txError.message}`)
  }

  if (!transactions || transactions.length === 0) {
    return { transactions: [], items: [], verifiedMap: new Map() }
  }

  const validBillKeys = new Set(
    transactions.map((tx) => getBillKey(tx.store_id, tx.transaction_code))
  )
  const uniqueTxCodes = [
    ...new Set(transactions.map((tx) => tx.transaction_code)),
  ]
  const codeChunks = chunkArray(uniqueTxCodes, CHUNK_SIZE)

  const allItems = []
  const allVerified = []

  for (const chunk of codeChunks) {
    let itemsQuery = coreClient
      .from('pos_transaction_items')
      .select('*')
      .in('transaction_code', chunk)

    let verifiedQuery = nonCoreClient
      .from('pesanan_selesai')
      .select('store_id, transaction_code, line_number, occurred_at')
      .in('transaction_code', chunk)

    if (storeId) {
      itemsQuery = itemsQuery.eq('store_id', storeId)
      verifiedQuery = verifiedQuery.eq('store_id', storeId)
    }

    const [itemsRes, verifiedRes] = await Promise.all([
      itemsQuery,
      verifiedQuery,
    ])

    if (itemsRes.error) {
      throw new Error(
        `Gagal membaca pos_transaction_items: ${itemsRes.error.message}`
      )
    }
    if (verifiedRes.error) {
      throw new Error(
        `Gagal membaca pesanan_selesai: ${verifiedRes.error.message}`
      )
    }

    for (const row of itemsRes.data || []) {
      if (validBillKeys.has(getBillKey(row.store_id, row.transaction_code))) {
        allItems.push(row)
      }
    }

    for (const row of verifiedRes.data || []) {
      if (validBillKeys.has(getBillKey(row.store_id, row.transaction_code))) {
        allVerified.push(row)
      }
    }
  }

  const verifiedMap = new Map()
  for (const row of allVerified) {
    const key = getItemKey(row.store_id, row.transaction_code, row.line_number)
    verifiedMap.set(key, row.occurred_at)
  }

  return {
    transactions,
    items: allItems,
    verifiedMap,
  }
}

export async function verifyOrderItem(item) {
  if (!nonCoreClient) {
    throw new Error('Supabase belum dikonfigurasi.')
  }

  const nowIso = new Date().toISOString()
  const payload = {
    store_id: item.store_id,
    transaction_code: item.transaction_code,
    line_number: item.line_number,
    item_code: item.item_code,
    item_name: item.item_name,
    category: item.category,
    quantity: item.quantity,
    returned_quantity: item.returned_quantity,
    gross_sales: item.gross_sales,
    occurred_at: nowIso,
  }

  // Upsert berdasarkan PK gabungan mencegah duplikasi pada insert berulang
  const { data, error } = await nonCoreClient
    .from('pesanan_selesai')
    .upsert(payload, {
      onConflict: 'store_id,transaction_code,line_number',
    })
    .select('occurred_at')
    .single()

  if (error) {
    throw new Error(`Gagal menyimpan verifikasi item: ${error.message}`)
  }

  return data?.occurred_at || nowIso
}

export async function unverifyOrderItem(item) {
  if (!nonCoreClient) {
    throw new Error('Supabase belum dikonfigurasi.')
  }

  const { error } = await nonCoreClient
    .from('pesanan_selesai')
    .delete()
    .eq('store_id', item.store_id)
    .eq('transaction_code', item.transaction_code)
    .eq('line_number', item.line_number)

  if (error) {
    throw new Error(`Gagal membatalkan verifikasi item: ${error.message}`)
  }
}

export function subscribeToOrderChanges({ onChange, onStatusChange }) {
  if (!coreClient || !nonCoreClient) {
    onStatusChange?.('UNCONFIGURED')
    return () => {}
  }

  const isSameProject = coreClient === nonCoreClient

  const handleStatus = (status) => {
    if (status === 'SUBSCRIBED') {
      onStatusChange?.('ONLINE')
    } else if (
      status === 'CHANNEL_ERROR' ||
      status === 'TIMED_OUT' ||
      status === 'CLOSED'
    ) {
      onStatusChange?.('OFFLINE')
    } else {
      onStatusChange?.('CONNECTING')
    }
  }

  if (isSameProject) {
    const channel = coreClient
      .channel('kds-tracking-table-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_transactions' },
        onChange
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pos_transaction_items' },
        onChange
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'pesanan_selesai' },
        onChange
      )
      .subscribe(handleStatus)

    return () => {
      coreClient.removeChannel(channel)
    }
  }

  // Jika dipisah ke 2 proyek Supabase (Core + Non-Core)
  let coreSubscribed = false
  let nonCoreSubscribed = false

  const emitCombinedStatus = (status) => {
    if (coreSubscribed && nonCoreSubscribed) {
      onStatusChange?.('ONLINE')
    } else if (
      status === 'CHANNEL_ERROR' ||
      status === 'TIMED_OUT' ||
      status === 'CLOSED'
    ) {
      onStatusChange?.('OFFLINE')
    } else {
      onStatusChange?.('CONNECTING')
    }
  }

  const coreChannel = coreClient
    .channel('kds-core-realtime')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'pos_transactions' },
      onChange
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'pos_transaction_items' },
      onChange
    )
    .subscribe((status) => {
      coreSubscribed = status === 'SUBSCRIBED'
      emitCombinedStatus(status)
    })

  const nonCoreChannel = nonCoreClient
    .channel('kds-noncore-realtime')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'pesanan_selesai' },
      onChange
    )
    .subscribe((status) => {
      nonCoreSubscribed = status === 'SUBSCRIBED'
      emitCombinedStatus(status)
    })

  return () => {
    coreClient.removeChannel(coreChannel)
    nonCoreClient.removeChannel(nonCoreChannel)
  }
}

export { isSupabaseConfigured }
