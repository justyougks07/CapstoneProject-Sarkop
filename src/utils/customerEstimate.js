import { DEFAULT_STORE_TIMEZONE, getTodayBusinessDate } from './dateTime.js'
import {
  buildBills,
  deriveVerifiedMap,
  FINALIZATION_COUNTDOWN_SECONDS,
  normalizeItemStage,
  STATUS_SELESAI,
} from './kdsLogic.js'
import { getElapsedSeconds, getSlaTier } from './sla.js'

export const CUSTOMER_DUMMY_STORE_ID = 'customer-dummy-store'
export const CUSTOMER_DONE_HIDE_SECONDS = 60

/**
 * Tabel estimasi dummy (dalam menit) berdasarkan nama menu Sarkop.
 * Dipakai sementara sebelum estimasi real dari model/backend tersedia.
 */
const DUMMY_MENU_ESTIMATE_MAP = new Map([
  ['nasi spesial sarkop', 12],
  ['nasi ayam smokey palu', 14],
  ['nasi beef shortplate', 15],
  ['nasi beef shortplate - normal', 14],
  ['nasi telur ahjong', 8],
  ['nasi telur ahjong - double', 15],
  ['nasi goreng rempah beef shortplate', 12],
  ['nasi goreng rempah telur', 10],
  ['nasi kolonial sosis + nugget', 11],
  ['nasi porsi', 9],
  ['indomie kuah rasa soto', 9],
  ['indomie kuah rasa soto special', 14],
  ['indomie kuah rasa soto special special', 14],
  ['indomie goreng spesial', 8],
  ['rokoba cokelat keju susu', 7],
  ['rokoba cokelat keju susu - bakar', 7],
  ['kornet', 5],
  ['sambal sarkop', 1],
  ['air mineral', 2],
  ['sosro', 9],
  ['kosu creamy', 3],
  ['kosu butterscotch', 4],
  ['kosu biscoff', 5],
  ['black apple - kopi apel', 5],
  ['tosu creamy', 13],
  ['susu cokelat milo', 10],
  ['es teh manis', 2],
  ['kopi susu sarkop', 4],
  ['kentang goreng', 6],
  ['mie goreng spesial', 8],
  ['es jeruk segar', 3],
])

function normalizeMenuKey(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

function stableHash(str) {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0
  }
  return hash
}

/**
 * Mengembalikan estimasi dasar dummy (menit) yang deterministik untuk setiap menu.
 */
export function getDummyItemBaseMinutes(itemName, category = '') {
  const key = normalizeMenuKey(itemName)
  if (DUMMY_MENU_ESTIMATE_MAP.has(key)) {
    return DUMMY_MENU_ESTIMATE_MAP.get(key)
  }

  for (const [knownKey, mins] of DUMMY_MENU_ESTIMATE_MAP.entries()) {
    if (key.includes(knownKey) || knownKey.includes(key)) {
      return mins
    }
  }

  const catLower = normalizeMenuKey(category)
  const h = stableHash(`${key}::${catLower}`)

  if (
    catLower.includes('minum') ||
    catLower.includes('drink') ||
    catLower.includes('kopi') ||
    catLower.includes('bev') ||
    key.includes('es ') ||
    key.includes('kopi') ||
    key.includes('kosu') ||
    key.includes('teh') ||
    key.includes('air ') ||
    key.includes('susu')
  ) {
    return 2 + (h % 4) // 2 - 5 menit
  }

  if (
    catLower.includes('indomie') ||
    catLower.includes('mie') ||
    key.includes('indomie') ||
    key.includes('mie ')
  ) {
    return 7 + (h % 5) // 7 - 11 menit
  }

  if (
    catLower.includes('snack') ||
    catLower.includes('roti') ||
    key.includes('rokoba') ||
    key.includes('sambal') ||
    key.includes('kentang')
  ) {
    return 3 + (h % 5) // 3 - 7 menit
  }

  if (
    catLower.includes('nasi') ||
    catLower.includes('makan') ||
    key.includes('nasi') ||
    key.includes('ayam') ||
    key.includes('beef')
  ) {
    return 9 + (h % 7) // 9 - 15 menit
  }

  return 5 + (h % 9) // 5 - 13 menit
}

/**
 * Memetakan item menu (dengan stage KDS aktual) menjadi label estimasi dummy
 * dan badge status ramah pelanggan sesuai desain Customer Display.
 */
export function getDummyItemEstimate(group) {
  const baseMinutes = getDummyItemBaseMinutes(group?.item_name, group?.category)
  const stage = normalizeItemStage(group?.status)

  if (stage === 'done') {
    return {
      baseMinutes,
      remainingMinutes: 0,
      timeLabel: '0 mnt',
      statusLabel: 'Selesai',
      statusTone: 'ready',
      isDone: true,
    }
  }

  if (stage === 'ready') {
    const rem = Math.max(1, Math.min(2, baseMinutes))
    return {
      baseMinutes,
      remainingMinutes: rem,
      timeLabel: `± ${rem} mnt`,
      statusLabel: 'Siap',
      statusTone: 'ready',
      isDone: false,
    }
  }

  if (stage === 'cooking') {
    return {
      baseMinutes,
      remainingMinutes: baseMinutes,
      timeLabel: `± ${baseMinutes} mnt`,
      statusLabel: 'Sedang Dimasak',
      statusTone: 'process',
      isDone: false,
    }
  }

  if (stage === 'preparing') {
    return {
      baseMinutes,
      remainingMinutes: baseMinutes,
      timeLabel: `± ${baseMinutes} mnt`,
      statusLabel: 'Diproses',
      statusTone: 'process',
      isDone: false,
    }
  }

  // pending / ongoing: tampilkan estimasi waktu tanpa badge status di bawahnya
  return {
    baseMinutes,
    remainingMinutes: baseMinutes,
    timeLabel: `± ${baseMinutes} mnt`,
    statusLabel: null,
    statusTone: null,
    isDone: false,
  }
}

/**
 * Menghitung sisa waktu countdown (default 60 detik / 1 menit) setelah pesanan
 * mencapai status Selesai sebelum otomatis hilang dari papan Customer Display.
 */
export function getCompletedHideCountdown(
  bill,
  nowMs = Date.now(),
  hideSeconds = CUSTOMER_DONE_HIDE_SECONDS
) {
  if (!bill || bill.status !== STATUS_SELESAI) {
    return {
      isDoneBill: false,
      remainingSeconds: 0,
      ratio: 0,
      isExpired: false,
    }
  }

  const completedAtMs =
    bill.verificationCompletedAtMs != null
      ? bill.verificationCompletedAtMs + FINALIZATION_COUNTDOWN_SECONDS * 1000
      : bill.occurredAtMs || nowMs

  const elapsedSeconds = Math.max(0, Math.floor((nowMs - completedAtMs) / 1000))
  const remainingSeconds = Math.max(0, hideSeconds - elapsedSeconds)

  return {
    isDoneBill: true,
    remainingSeconds,
    ratio: hideSeconds > 0 ? Math.max(0, Math.min(1, remainingSeconds / hideSeconds)) : 0,
    isExpired: remainingSeconds <= 0,
  }
}

/**
 * Menghitung ringkasan estimasi dummy untuk header kartu bill Customer Display.
 */
export function getDummyBillEstimate(bill, elapsedSeconds = 0) {
  const isCompleted = bill?.status === STATUS_SELESAI
  const groups =
    Array.isArray(bill?.displayGroups) && bill.displayGroups.length > 0
      ? bill.displayGroups
      : (bill?.items || []).map((item) => ({
          item_name: item.item_name,
          category: item.category,
          status: item.status,
        }))

  let totalMinutes = 0
  let maxRemaining = 0

  for (const group of groups) {
    const est = getDummyItemEstimate(group)
    if (est.baseMinutes > totalMinutes) {
      totalMinutes = est.baseMinutes
    }
    if (est.remainingMinutes > maxRemaining) {
      maxRemaining = est.remainingMinutes
    }
  }

  if (totalMinutes <= 0) totalMinutes = 10

  // Total estimasi minimal 12 menit agar realistis seperti antrean dapur (atau max item)
  const displayTotalMinutes = Math.max(totalMinutes, 12)
  const slaTier = getSlaTier(elapsedSeconds, isCompleted)

  if (isCompleted) {
    return {
      totalMinutes: displayTotalMinutes,
      remainingMinutes: 0,
      barTier: 'safe',
      pillTier: 'safe',
      showDot: false,
      pillText: 'Selesai',
      subtitleText: `Estimasi: ${displayTotalMinutes} mnt`,
    }
  }

  const remainingMinutes =
    maxRemaining > 0
      ? Math.max(maxRemaining, Math.min(15, displayTotalMinutes))
      : displayTotalMinutes
  const pillTier = slaTier === 'late' ? 'late' : 'warn'
  const showDot = slaTier === 'late'

  return {
    totalMinutes: displayTotalMinutes,
    remainingMinutes,
    barTier: slaTier,
    pillTier,
    showDot,
    pillText: `${remainingMinutes} mnt lagi`,
    subtitleText: `Estimasi: ${displayTotalMinutes} mnt`,
    source: 'fallback',
  }
}

/**
 * Menghitung target durasi dan sisa waktu aktual (detik & menit) dari estimasi ML
 * yang disinkronkan terhadap waktu berlalu sejak pesanan masuk (elapsedSeconds).
 */
export function resolveMlBillTiming(mlEstimate, elapsedSeconds = 0) {
  if (!mlEstimate || typeof mlEstimate !== 'object') return null

  const hasTarget =
    Number.isFinite(mlEstimate.targetMin) &&
    Number.isFinite(mlEstimate.targetMax)
  const hasQueueRemaining =
    Number.isFinite(mlEstimate.remainingMin) &&
    Number.isFinite(mlEstimate.remainingMax)
  const hasRange =
    Number.isFinite(mlEstimate.rangeMin) &&
    Number.isFinite(mlEstimate.rangeMax)

  if (!hasTarget && !hasQueueRemaining && !hasRange) {
    return null
  }

  const targetMin = hasTarget
    ? Math.max(1, Math.round(mlEstimate.targetMin))
    : hasQueueRemaining
      ? Math.max(1, Math.round(mlEstimate.remainingMin))
      : Math.max(1, Math.round(mlEstimate.rangeMin))
  const targetMax = hasTarget
    ? Math.max(targetMin, Math.round(mlEstimate.targetMax))
    : hasQueueRemaining
      ? Math.max(targetMin, Math.round(mlEstimate.remainingMax))
      : Math.max(targetMin, Math.round(mlEstimate.rangeMax))
  const targetMinutes = Number.isFinite(mlEstimate.targetMinutes)
    ? Math.max(1, Math.round(mlEstimate.targetMinutes))
    : Number.isFinite(mlEstimate.remainingMinutes)
      ? Math.max(1, Math.round(mlEstimate.remainingMinutes))
      : Math.max(1, Math.round((targetMin + targetMax) / 2))

  const safeElapsedSeconds = Math.max(0, Math.floor(Number(elapsedSeconds) || 0))
  const targetSeconds = Math.max(60, targetMinutes * 60)
  const remainingSeconds = targetSeconds - safeElapsedSeconds

  const elapsedMinutes = Math.floor(safeElapsedSeconds / 60)
  const remMin = Math.max(1, targetMin - elapsedMinutes)
  const remMax = Math.max(remMin, targetMax - elapsedMinutes)
  const isOverdue = remainingSeconds < 0 || elapsedMinutes >= targetMax

  return {
    targetMinutes,
    targetMin,
    targetMax,
    targetSeconds,
    remainingSeconds,
    remMin,
    remMax,
    isOverdue,
    hasQueueEstimate: hasTarget || hasQueueRemaining,
  }
}

/**
 * Menggabungkan estimasi ML (POST /predict atau POST /predict-queue dari ml-service)
 * ke format tampilan header kartu bill Customer Display, disesuaikan dengan waktu
 * berlalu sejak pesanan masuk (elapsedSeconds). Fallback otomatis ke getDummyBillEstimate
 * saat ml-service belum aktif.
 */
export function getCustomerBillEstimate(
  bill,
  elapsedSeconds = 0,
  mlEstimate = null
) {
  const fallback = getDummyBillEstimate(bill, elapsedSeconds)
  if (!mlEstimate || bill?.status === STATUS_SELESAI) {
    return fallback
  }

  const timing = resolveMlBillTiming(mlEstimate, elapsedSeconds)
  if (!timing) {
    return fallback
  }

  const {
    targetMinutes,
    targetMin,
    targetMax,
    remainingSeconds,
    remMin,
    remMax,
    isOverdue,
    hasQueueEstimate,
  } = timing

  const slaTier = getSlaTier(elapsedSeconds, false)
  const barTier = isOverdue
    ? 'late'
    : remainingSeconds <= 180
      ? 'warn'
      : slaTier
  const pillTier = isOverdue || slaTier === 'late' ? 'late' : 'warn'
  const showDot = pillTier === 'late'

  const pillText =
    remMin === remMax ? `± ${remMin} mnt` : `${remMin}–${remMax} mnt`
  const estLabel =
    targetMin === targetMax ? `${targetMin} mnt` : `${targetMin}–${targetMax} mnt`

  let subtitleText = `ML: ${estLabel}`
  if (Number.isInteger(mlEstimate.positionInQueue)) {
    const stagePrefix =
      mlEstimate.queueStatus === 'cooking'
        ? 'Dimasak'
        : `Antrean #${mlEstimate.positionInQueue}`
    const displayRange = isOverdue
      ? 'Melewati estimasi'
      : hasQueueEstimate
        ? pillText
        : estLabel
    subtitleText = `${stagePrefix} · ${displayRange}`
  }

  return {
    totalMinutes: targetMinutes,
    remainingMinutes: Math.round((remMin + remMax) / 2),
    remainingSeconds,
    isOverdue,
    barTier,
    pillTier,
    showDot,
    pillText,
    subtitleText,
    source: 'ml',
    isSynthetic: Boolean(mlEstimate.isSynthetic),
    positionInQueue: mlEstimate.positionInQueue ?? null,
    queueStatus: mlEstimate.queueStatus ?? null,
    estimatedReadyAt: mlEstimate.estimatedReadyAt ?? null,
  }
}

/**
 * Menghitung estimasi per-item secara dinamis berdasarkan beban antrean bill
 * dari POST /predict-queue (mlEstimate) + waktu masak dasar item, dikurangi
 * waktu yang sudah berlalu sejak pesanan masuk.
 * Bila mlEstimate belum tersedia, otomatis fallback ke getDummyItemEstimate.
 */
export function getCustomerItemEstimate(
  itemOrGroup,
  bill = null,
  mlEstimate = null,
  nowMs = null
) {
  const base = getDummyItemEstimate(itemOrGroup)
  const status = itemOrGroup?.status || 'pending'
  if (
    !mlEstimate ||
    status === 'done' ||
    status === 'ready' ||
    status === 'cancelled' ||
    bill?.status === STATUS_SELESAI
  ) {
    return base
  }

  const elapsedSeconds =
    bill && Number.isFinite(nowMs) ? getElapsedSeconds(bill, nowMs) : 0
  const timing = resolveMlBillTiming(mlEstimate, elapsedSeconds)
  if (!timing || !timing.hasQueueEstimate) {
    return base
  }

  const { remMin: billRemMin, remMax: billRemMax } = timing
  const billRemMid = Math.round((billRemMin + billRemMax) / 2)

  const activeGroups = (
    Array.isArray(bill?.displayGroups) && bill.displayGroups.length > 0
      ? bill.displayGroups
      : bill?.items || []
  ).filter((g) => g?.status !== 'done' && g?.status !== 'cancelled')

  let heaviestBase = base.baseMinutes
  for (const g of activeGroups) {
    const gMin = getDummyItemEstimate(g).baseMinutes
    if (gMin > heaviestBase) heaviestBase = gMin
  }

  // Waktu tunggu antrean sebelum bill masuk kompor = sisa waktu bill - waktu masak item terberat
  const queueWaitMinutes = Math.max(0, billRemMid - heaviestBase)
  const effectiveWait = status === 'cooking' ? 0 : queueWaitMinutes
  const dynamicMinutes = Math.max(
    1,
    Math.min(billRemMax, Math.round(effectiveWait + base.baseMinutes))
  )

  return {
    ...base,
    remainingMinutes: dynamicMinutes,
    timeLabel: `± ${dynamicMinutes} mnt`,
  }
}

function makeIsoOffset(nowMs, offsetSeconds) {
  return new Date(nowMs + offsetSeconds * 1000).toISOString()
}

/**
 * Dataset dummy lengkap yang mereplikasi tampilan Customer Display Sarkop
 * (#8546 - #8553) untuk preview saat offline / mode demo.
 */
export function createCustomerDummyDataset({
  nowMs = Date.now(),
  storeTimeZone = DEFAULT_STORE_TIMEZONE,
} = {}) {
  const businessDate = getTodayBusinessDate(new Date(nowMs), storeTimeZone)
  const storeId = CUSTOMER_DUMMY_STORE_ID

  const specs = [
    {
      receipt: 8546,
      offsetSec: -960, // 16 mnt -> merah (late)
      tableNumber: '04',
      customerName: 'Andi Pratama',
      items: [
        {
          code: 'NG-BS',
          name: 'Nasi Goreng Rempah Beef Shortplate',
          category: '02 NASI GORENG',
          qty: 1,
          status: 'cooking',
        },
      ],
    },
    {
      receipt: 8547,
      offsetSec: -910, // ~15 mnt -> merah (late)
      tableNumber: '09',
      customerName: 'Rina Wijaya',
      items: [
        {
          code: 'MN-AIR',
          name: 'Air Mineral',
          category: '07 MINUMAN',
          qty: 1,
          status: 'ready',
        },
        {
          code: 'IN-GRS',
          name: 'Indomie Goreng Spesial',
          category: '04 INDOMIE',
          qty: 1,
          status: 'preparing',
        },
        {
          code: 'MN-KBT',
          name: 'Kosu Butterscotch',
          category: '07 MINUMAN',
          qty: 1,
          status: 'preparing',
        },
        {
          code: 'SM-SRK',
          name: 'Sambal Sarkop',
          category: '03 NASI KOLONIAL',
          qty: 1,
          status: 'ready',
        },
      ],
    },
    {
      receipt: 8548,
      offsetSec: -870, // ~14.5 mnt -> merah (late)
      tableNumber: 'Take Away',
      customerName: 'Budi Santoso',
      items: [
        {
          code: 'NS-BSN',
          name: 'Nasi Beef Shortplate - Normal',
          category: 'ESTIMASI WAKTU PER MENU',
          qty: 1,
          status: 'pending',
        },
      ],
    },
    {
      receipt: 8549,
      offsetSec: -825, // ~13.7 mnt -> merah (late)
      tableNumber: '12',
      customerName: 'Siti Rahma',
      items: [
        {
          code: 'MN-KCR',
          name: 'Kosu Creamy',
          category: '07 MINUMAN',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'MN-KBT',
          name: 'Kosu Butterscotch',
          category: '07 MINUMAN',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'MN-KBS',
          name: 'Kosu Biscoff',
          category: '07 MINUMAN',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'MN-BAP',
          name: 'Black Apple - Kopi Apel',
          category: '07 MINUMAN',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'NG-TLR',
          name: 'Nasi Goreng Rempah Telur',
          category: '02 NASI GORENG',
          qty: 1,
          status: 'pending',
        },
      ],
    },
    {
      receipt: 8550,
      offsetSec: -780, // 13 mnt -> merah (late)
      tableNumber: '02',
      customerName: 'Dimas Arya',
      items: [
        {
          code: 'IN-STO',
          name: 'Indomie Kuah Rasa Soto Special',
          category: '04 INDOMIE',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'NS-PRS',
          name: 'Nasi Porsi',
          category: '01 NASI GUDEG',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'RK-CKS',
          name: 'Rokoba Cokelat Keju Susu - Bakar',
          category: '03 NASI KOLONIAL',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'MN-SSR',
          name: 'Sosro',
          category: '07 MINUMAN',
          qty: 1,
          status: 'pending',
        },
      ],
    },
    {
      receipt: 8551,
      offsetSec: -540, // 9 mnt -> kuning (warn)
      tableNumber: '07',
      customerName: 'Nadia Putri',
      items: [
        {
          code: 'NS-TAJ',
          name: 'Nasi Telur Ahjong - Double',
          category: '01 NASI GUDEG',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'TP-KRN',
          name: 'Kornet',
          category: '01 NASI GUDEG',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'NS-SPK',
          name: 'Nasi Spesial Sarkop',
          category: 'ESTIMASI WAKTU PER MENU',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'NS-ASP',
          name: 'Nasi Ayam Smokey Palu',
          category: 'ESTIMASI WAKTU PER MENU',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'MN-TCR',
          name: 'Tosu Creamy',
          category: '07 MINUMAN',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'MN-SCM',
          name: 'Susu Cokelat Milo',
          category: '07 MINUMAN',
          qty: 1,
          status: 'pending',
        },
      ],
    },
    {
      receipt: 8552,
      offsetSec: -460, // ~7.6 mnt -> selesai (countdown 1 menit otomatis hilang berjalan)
      tableNumber: '05',
      customerName: 'Fajar Nugroho',
      items: [
        {
          code: 'MN-KBT',
          name: 'Kosu Butterscotch',
          category: '07 MINUMAN',
          qty: 1,
          status: 'done',
          doneAtOffsetSec: -15, // selesai 5 detik lalu -> sisa countdown ~55 detik
        },
      ],
    },
    {
      receipt: 8553,
      offsetSec: -240, // 4 mnt -> hijau (safe)
      tableNumber: '11',
      customerName: 'Larasati',
      items: [
        {
          code: 'NS-KLS',
          name: 'Nasi Kolonial Sosis + Nugget',
          category: '03 NASI KOLONIAL',
          qty: 1,
          status: 'pending',
        },
        {
          code: 'MN-AIR',
          name: 'Air Mineral',
          category: '07 MINUMAN',
          qty: 1,
          status: 'pending',
        },
      ],
    },
  ]

  const transactions = []
  const items = []

  for (const spec of specs) {
    const txCode = `CD-BILL-${spec.receipt}`
    transactions.push({
      store_id: storeId,
      transaction_code: txCode,
      receipt_number: spec.receipt,
      business_date: businessDate,
      occurred_at: makeIsoOffset(nowMs, spec.offsetSec),
      table_number: spec.tableNumber,
      customer_name: spec.customerName,
      payment_type: 'QRIS',
    })

    spec.items.forEach((it, idx) => {
      items.push({
        store_id: storeId,
        transaction_code: txCode,
        line_number: idx,
        item_code: it.code,
        item_name: it.name,
        category: it.category,
        quantity: it.qty,
        returned_quantity: 0,
        status: it.status,
        done_at:
          it.status === 'done'
            ? makeIsoOffset(nowMs, it.doneAtOffsetSec ?? -15)
            : null,
      })
    })
  }

  const verifiedMap = deriveVerifiedMap(items)
  const bills = buildBills({
    transactions,
    items,
    events: [],
    verifiedMap,
    nowMs,
  })

  return {
    businessDate,
    bills,
    events: [],
  }
}

/**
 * Menormalkan input nomor meja agar pencarian toleran terhadap variasi format
 * seperti "4", "04", "Meja 4", "meja 04", "#04", maupun "Take Away" / "takeaway".
 */
export function normalizeTableInput(value) {
  if (value == null) return ''
  let text = String(value).trim().toLowerCase().replace(/\s+/g, ' ')
  if (!text) return ''

  if (/^take[\s-]*away$/i.test(text) || text === 'ta') {
    return 'take away'
  }

  text = text.replace(/^(meja|table|no\.?|nomor|#)\s*/i, '').trim()
  if (!text) return ''

  if (/^\d+$/.test(text)) {
    return String(Number(text))
  }

  return text
}

/**
 * Memformat label tampilan nomor meja pada mode mobile (mis. "4" -> "Meja 4", "04" -> "Meja 04", "takeaway" -> "Take Away").
 */
export function formatMobileTableDisplay(value) {
  if (value == null) return ''
  const trimmed = String(value).trim().replace(/\s+/g, ' ')
  if (!trimmed) return ''
  if (/^take[\s-]*away$/i.test(trimmed) || trimmed.toLowerCase() === 'ta') {
    return 'Take Away'
  }
  const withoutPrefix = trimmed.replace(/^(meja|table|no\.?|nomor|#)\s*/i, '').trim()
  if (!withoutPrefix) return trimmed
  return `Meja ${withoutPrefix}`
}

/**
 * Memeriksa apakah bill memiliki table_number yang cocok dengan input nomor meja pelanggan.
 */
export function matchesTableNumber(bill, tableInput) {
  const target = normalizeTableInput(tableInput)
  if (!target) return false
  const billTable = normalizeTableInput(bill?.tableNumber ?? bill?.table_number)
  if (!billTable) return false
  return billTable === target
}

/**
 * Menyaring daftar bill agar pelanggan mobile hanya melihat bill dari nomor mejanya sendiri.
 */
export function filterBillsByTableNumber(bills = [], tableInput) {
  const target = normalizeTableInput(tableInput)
  if (!target) return []
  return bills.filter((bill) => matchesTableNumber(bill, target))
}
