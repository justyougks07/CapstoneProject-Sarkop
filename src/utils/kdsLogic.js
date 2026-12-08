import { parseTimestampMs } from './dateTime.js'

export const STATUS_DALAM_PROSES = 'Dalam Proses'
export const STATUS_SELESAI = 'Selesai'
export const FINALIZATION_COUNTDOWN_SECONDS = 30

/**
 * Kunci gabungan unik untuk 1 bill (aman untuk multi-store).
 */
export function getBillKey(storeId, transactionCode) {
  return `${String(storeId)}::${String(transactionCode)}`
}

/**
 * Kunci gabungan unik untuk 1 baris item (aman untuk multi-store).
 */
export function getItemKey(storeId, transactionCode, lineNumber) {
  return `${String(storeId)}::${String(transactionCode)}::${String(lineNumber)}`
}

/**
 * Menghitung jumlah bersih item yang harus disiapkan (quantity - returned_quantity).
 */
export function getNetQuantity(item) {
  const qty = Number(item?.quantity ?? 0)
  const returned = Number(item?.returned_quantity ?? 0)
  const net = qty - returned
  return Number.isFinite(net) ? Math.max(0, net) : 0
}

/**
 * Memformat angka kuantitas secara rapi (mis. 1.000 -> "1", 1.500 -> "1.5").
 */
export function formatQuantity(netQuantity) {
  const rounded = Math.round(netQuantity * 1000) / 1000
  return Number.isInteger(rounded) ? String(rounded) : String(rounded)
}

/**
 * Membangun daftar bill terhitung yang dipakai bersama oleh KDS dan Customer Display.
 *
 * Parameter:
 * - transactions: baris pos_transactions
 * - items: baris pos_transaction_items
 * - verifiedMap: Map<itemKey, verifiedAtIsoString>
 *   (pada Branch 1 berasal dari kolom done_at pada item;
 *    pada Branch 2 berasal dari kolom occurred_at pada tabel pesanan_selesai)
 * - nowMs: timestamp saat ini (Date.now())
 * - countdownSeconds: durasi finalisasi (default 30 detik)
 */
export function buildBills({
  transactions = [],
  items = [],
  verifiedMap = new Map(),
  nowMs = Date.now(),
  countdownSeconds = FINALIZATION_COUNTDOWN_SECONDS,
}) {
  const itemsByBill = new Map()

  for (const rawItem of items) {
    const netQty = getNetQuantity(rawItem)
    // Item yang seluruhnya diretur tidak perlu diverifikasi dapur/checker
    if (netQty <= 0) continue

    const bKey = getBillKey(rawItem.store_id, rawItem.transaction_code)
    const iKey = getItemKey(
      rawItem.store_id,
      rawItem.transaction_code,
      rawItem.line_number
    )

    const verifiedAt = verifiedMap.get(iKey) ?? null
    const verifiedAtMs = parseTimestampMs(verifiedAt)
    const isVerified = verifiedAtMs !== null

    const enrichedItem = {
      ...rawItem,
      itemKey: iKey,
      billKey: bKey,
      netQuantity: netQty,
      verifiedAt,
      verifiedAtMs,
      isVerified,
    }

    if (!itemsByBill.has(bKey)) {
      itemsByBill.set(bKey, [])
    }
    itemsByBill.get(bKey).push(enrichedItem)
  }

  const bills = []

  for (const tx of transactions) {
    const bKey = getBillKey(tx.store_id, tx.transaction_code)
    const billItems = (itemsByBill.get(bKey) || []).sort(
      (a, b) => Number(a.line_number) - Number(b.line_number)
    )

    // Jangan tampilkan transaksi tanpa item aktif
    if (billItems.length === 0) continue

    const totalItems = billItems.length
    const verifiedItems = billItems.filter((item) => item.isVerified)
    const verifiedCount = verifiedItems.length
    const allVerified = verifiedCount === totalItems

    let verificationCompletedAtMs = null
    let remainingSeconds = 0
    let isCountingDown = false
    let status = STATUS_DALAM_PROSES

    if (allVerified) {
      verificationCompletedAtMs = Math.max(
        ...verifiedItems.map((item) => item.verifiedAtMs)
      )
      // Clamp elapsed >= 0 agar perbedaan jam klien vs server tidak menghasilkan > 30 detik
      const elapsedMs = Math.max(0, nowMs - verificationCompletedAtMs)
      const countdownMs = countdownSeconds * 1000

      if (elapsedMs >= countdownMs) {
        status = STATUS_SELESAI
        remainingSeconds = 0
        isCountingDown = false
      } else {
        status = STATUS_DALAM_PROSES
        remainingSeconds = Math.ceil((countdownMs - elapsedMs) / 1000)
        isCountingDown = true
      }
    }

    const tableNote =
      typeof tx.notes === 'string' && tx.notes.trim().length > 0
        ? tx.notes.trim()
        : null

    bills.push({
      billKey: bKey,
      storeId: tx.store_id,
      transactionCode: tx.transaction_code,
      receiptNumber: tx.receipt_number,
      businessDate: tx.business_date,
      occurredAt: tx.occurred_at,
      occurredAtMs: parseTimestampMs(tx.occurred_at) ?? 0,
      tableNote,
      items: billItems,
      totalItems,
      verifiedCount,
      progressPercent: Math.round((verifiedCount / totalItems) * 100),
      allVerified,
      verificationCompletedAtMs,
      remainingSeconds,
      isCountingDown,
      status,
    })
  }

  // Urutkan: Dalam Proses di atas (pesanan terlama diprioritaskan dulu), lalu Selesai (terbaru di atas)
  bills.sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === STATUS_DALAM_PROSES ? -1 : 1
    }
    if (a.status === STATUS_DALAM_PROSES) {
      return a.occurredAtMs - b.occurredAtMs
    }
    return (b.verificationCompletedAtMs ?? b.occurredAtMs) -
      (a.verificationCompletedAtMs ?? a.occurredAtMs)
  })

  return bills
}

/**
 * Menghitung statistik ringkasan untuk 3 kartu statistik KDS.
 */
export function computeBillStats(bills) {
  let dalamProses = 0
  let selesai = 0

  for (const bill of bills) {
    if (bill.status === STATUS_SELESAI) {
      selesai++
    } else {
      dalamProses++
    }
  }

  return {
    total: bills.length,
    dalamProses,
    selesai,
  }
}

/**
 * Menyaring daftar bill berdasarkan filter UI ("Semua" | "Dalam Proses" | "Selesai").
 */
export function filterBillsByStatus(bills, filter) {
  if (filter === STATUS_DALAM_PROSES) {
    return bills.filter((bill) => bill.status === STATUS_DALAM_PROSES)
  }
  if (filter === STATUS_SELESAI) {
    return bills.filter((bill) => bill.status === STATUS_SELESAI)
  }
  return bills
}
