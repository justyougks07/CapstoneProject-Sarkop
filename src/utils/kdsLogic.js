import { parseTimestampMs } from './dateTime.js'

export const STATUS_DALAM_PROSES = 'Dalam Proses'
export const STATUS_SELESAI = 'Selesai'
export const FINALIZATION_COUNTDOWN_SECONDS = 30

export const STATUS_FLOW = {
  ongoing: ['preparing', 'cancelled'],
  pending: ['preparing', 'cancelled'],
  preparing: ['cooking', 'ready', 'cancelled'],
  cooking: ['ready', 'cancelled'],
  ready: ['done', 'cooking'],
  done: ['ready'],
  cancelled: ['pending'],
}

export const ITEM_STATUS_LABELS = {
  ongoing: 'Antrean',
  pending: 'Antrean',
  preparing: 'Disiapkan',
  cooking: 'Dimasak',
  ready: 'Siap Saji',
  done: 'Selesai',
  cancelled: 'Batal',
}

/**
 * Mengembalikan target tahap berikutnya untuk aksi "next" (1 tahap) sesuai STATUS_FLOW.
 * Status terminal ('done', 'cancelled') mengembalikan null agar diabaikan oleh "next".
 */
export function getNextItemStatus(fromStatus) {
  const normalized = fromStatus || 'pending'
  if (normalized === 'done' || normalized === 'cancelled') return null
  return STATUS_FLOW[normalized]?.[0] ?? null
}

/**
 * Memeriksa apakah transisi fromStatus -> toStatus diizinkan oleh STATUS_FLOW.
 */
export function canTransitionItemStatus(fromStatus, toStatus) {
  const normalized = fromStatus || 'pending'
  return Boolean(STATUS_FLOW[normalized]?.includes(toStatus))
}

/**
 * Menghitung durasi (detik) perpindahan antar-event pos_item_status_events
 * berdasarkan event sebelumnya dengan id terbesar pada (store_id, transaction_code, line_number).
 */
export function computeEventDurations(events = []) {
  const byItem = new Map()
  for (const ev of events) {
    if (!ev || ev.id == null || ev.line_number == null) continue
    const iKey = getItemKey(ev.store_id, ev.transaction_code, ev.line_number)
    if (!byItem.has(iKey)) byItem.set(iKey, [])
    byItem.get(iKey).push(ev)
  }

  const durationMap = new Map()
  for (const list of byItem.values()) {
    list.sort((a, b) => Number(a.id) - Number(b.id))
    for (let idx = 1; idx < list.length; idx++) {
      const prev = list[idx - 1]
      const curr = list[idx]
      const prevMs = parseTimestampMs(prev.changed_at)
      const currMs = parseTimestampMs(curr.changed_at)
      if (prevMs !== null && currMs !== null) {
        durationMap.set(
          String(curr.id),
          Math.max(0, Math.round((currMs - prevMs) / 1000))
        )
      }
    }
  }
  return durationMap
}

/**
 * Mengembalikan urutan langkah transisi valid dari status saat ini menuju 'done'
 * tanpa melanggar STATUS_FLOW.
 */
export function getTransitionStepsToDone(fromStatus) {
  const normalized = fromStatus || 'pending'
  if (normalized === 'done') return []
  if (normalized === 'ongoing' || normalized === 'pending') {
    return ['preparing', 'ready', 'done']
  }
  if (normalized === 'preparing' || normalized === 'cooking') {
    return ['ready', 'done']
  }
  if (normalized === 'ready') {
    return ['done']
  }
  throw new Error(
    `Transisi status dari "${normalized}" ke "done" tidak diizinkan oleh STATUS_FLOW.`
  )
}

/**
 * Mengembalikan urutan langkah transisi valid untuk membatalkan centang ('done' -> 'ready').
 */
export function getUncheckTransitionSteps(fromStatus) {
  const normalized = fromStatus || 'pending'
  if (normalized === 'ready') return []
  if (normalized === 'done') return ['ready']
  throw new Error(
    `Transisi uncheck dari "${normalized}" ke "ready" tidak diizinkan oleh STATUS_FLOW.`
  )
}

/**
 * Menurunkan verifiedMap (Map<itemKey, doneAtIso>) dari item berstatus 'done'.
 */
export function deriveVerifiedMap(items = []) {
  const map = new Map()
  for (const item of items) {
    if (!item || item.line_number == null) continue
    if (item.status === 'done' && item.done_at) {
      map.set(
        getItemKey(item.store_id, item.transaction_code, item.line_number),
        item.done_at
      )
    }
  }
  return map
}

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
 * - verifiedMap: Map<itemKey, doneAtIsoString> (opsional, diturunkan dari item status = 'done'
 *   atau state lokal untuk pesanan simulasi)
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
  const cancelledByBill = new Map()

  for (const rawItem of items) {
    if (!rawItem || rawItem.line_number == null) continue

    const bKey = getBillKey(rawItem.store_id, rawItem.transaction_code)
    const iKey = getItemKey(
      rawItem.store_id,
      rawItem.transaction_code,
      rawItem.line_number
    )
    const netQty = getNetQuantity(rawItem)

    // Item berstatus 'cancelled' dilewati (bukan item aktif)
    if (rawItem.status === 'cancelled') {
      if (netQty > 0) {
        if (!cancelledByBill.has(bKey)) cancelledByBill.set(bKey, [])
        cancelledByBill.get(bKey).push({
          ...rawItem,
          itemKey: iKey,
          billKey: bKey,
          netQuantity: netQty,
          isVerified: false,
        })
      }
      continue
    }

    // Item yang seluruhnya diretur tidak perlu diverifikasi dapur/checker
    if (netQty <= 0) continue

    const hasStatusField = rawItem.status != null
    const verifiedAt = hasStatusField
      ? rawItem.status === 'done'
        ? rawItem.done_at ?? verifiedMap.get(iKey) ?? null
        : null
      : verifiedMap.get(iKey) ?? null
    const verifiedAtMs = parseTimestampMs(verifiedAt)
    const isVerified = hasStatusField
      ? rawItem.status === 'done'
      : verifiedAtMs !== null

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
    const cancelledItems = (cancelledByBill.get(bKey) || []).sort(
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
      const doneTimestamps = verifiedItems
        .map((item) => item.verifiedAtMs)
        .filter((ms) => ms !== null)

      if (doneTimestamps.length > 0) {
        verificationCompletedAtMs = Math.max(...doneTimestamps)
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
      } else {
        status = STATUS_SELESAI
        remainingSeconds = 0
        isCountingDown = false
      }
    }

    bills.push({
      billKey: bKey,
      storeId: tx.store_id,
      transactionCode: tx.transaction_code,
      receiptNumber: tx.receipt_number,
      businessDate: tx.business_date,
      occurredAt: tx.occurred_at,
      occurredAtMs: parseTimestampMs(tx.occurred_at) ?? 0,
      items: billItems,
      cancelledItems,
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
      return compareBillsByOrderTime(a, b)
    }
    const compDiff =
      (b.verificationCompletedAtMs ?? b.occurredAtMs) -
      (a.verificationCompletedAtMs ?? a.occurredAtMs)
    if (compDiff !== 0) return compDiff
    return compareBillsByOrderTime(a, b)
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
 * Pembanding kronologis bill berdasarkan waktu pesanan masuk (terlama dulu),
 * lalu nomor struk (numerik), kode transaksi, dan billKey sebagai tie-breaker deterministik.
 */
export function compareBillsByOrderTime(a, b) {
  const timeA = a?.occurredAtMs ?? 0
  const timeB = b?.occurredAtMs ?? 0
  if (timeA !== timeB) {
    return timeA - timeB
  }

  const receiptA = Number(a?.receiptNumber)
  const receiptB = Number(b?.receiptNumber)
  if (
    Number.isFinite(receiptA) &&
    Number.isFinite(receiptB) &&
    receiptA !== receiptB
  ) {
    return receiptA - receiptB
  }

  const txCmp = String(a?.transactionCode ?? '').localeCompare(
    String(b?.transactionCode ?? '')
  )
  if (txCmp !== 0) return txCmp
  return String(a?.billKey ?? '').localeCompare(String(b?.billKey ?? ''))
}

/**
 * Mengurutkan daftar bill secara kronologis berdasarkan waktu pesanan masuk (terlama -> terbaru).
 */
export function sortBillsByOrderTime(bills = []) {
  return [...bills].sort(compareBillsByOrderTime)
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

/**
 * Menyusun antrian pintar untuk panel Rekap Produksi:
 * mengurutkan item aktif yang belum selesai berdasarkan occurred_at (terlama dulu) lalu line_number.
 */
export function buildSmartQueueItems(bills) {
  const queue = []

  for (const bill of bills) {
    if (bill.status !== STATUS_DALAM_PROSES) continue

    for (const item of bill.items) {
      if (item.isVerified) continue
      const lineNumber = item.line_number != null ? Number(item.line_number) : 0

      queue.push({
        itemKey: item.itemKey,
        billKey: bill.billKey,
        receiptNumber: bill.receiptNumber,
        transactionCode: bill.transactionCode,
        occurredAt: bill.occurredAt,
        occurredAtMs: bill.occurredAtMs ?? 0,
        lineNumber,
        name: item.item_name || 'Item',
        qty: item.netQuantity,
        status: item.status || 'pending',
      })
    }
  }

  queue.sort((a, b) => {
    if (a.occurredAtMs !== b.occurredAtMs) {
      return a.occurredAtMs - b.occurredAtMs
    }
    if (a.lineNumber !== b.lineNumber) {
      return a.lineNumber - b.lineNumber
    }
    const txCmp = String(a.transactionCode).localeCompare(
      String(b.transactionCode)
    )
    if (txCmp !== 0) return txCmp
    return String(a.billKey).localeCompare(String(b.billKey))
  })

  return queue
}

// Toleransi selisih tinggi kolom (6 unit grid ≈ 108px / ~2 baris item) agar beda tipis
// tetap memprioritaskan penempatan di kolom paling kiri sesuai urutan waktu.
export const DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD = 6

/**
 * Menyusun koordinat grid rapat secara vertikal tanpa celah (masonry) sambil
 * menjaga urutan waktu dari kiri ke kanan:
 * - Cari posisi kosong paling atas (minHeight) di antara semua kolom.
 * - Pilih kolom paling kiri yang memenuhi colHeight <= minHeight + leftPriorityThreshold.
 * - Jika selisih tinggi masih tipis (<= threshold), kartu tetap di kolom paling kiri;
 *   jika kolom kiri jauh lebih panjang (> threshold), kartu mengisi kolom teratas yang kosong.
 */
export function buildSequentialGridItems(
  bills,
  columnCount,
  getHeightUnits,
  leftPriorityThreshold = DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD
) {
  const cols = Math.max(1, Number(columnCount) || 1)
  const threshold = Math.max(0, Number(leftPriorityThreshold) || 0)
  const colHeights = new Array(cols).fill(0)

  return bills.map((bill) => {
    let minHeight = colHeights[0]
    for (let c = 1; c < cols; c++) {
      if (colHeights[c] < minHeight) {
        minHeight = colHeights[c]
      }
    }

    const maxAllowedY = minHeight + threshold
    let bestCol = 0
    for (let c = 0; c < cols; c++) {
      if (colHeights[c] <= maxAllowedY) {
        bestCol = c
        break
      }
    }

    const h = Math.max(1, Number(getHeightUnits(bill)) || 1)
    const y = colHeights[bestCol]
    colHeights[bestCol] = y + h

    return {
      i: bill.billKey,
      x: bestCol,
      y,
      w: 1,
      h,
    }
  })
}
