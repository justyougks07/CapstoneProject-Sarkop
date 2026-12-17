import { DEFAULT_STORE_TIMEZONE, getTodayBusinessDate } from './dateTime.js'
import { getItemKey } from './kdsLogic.js'

export const TUTORIAL_STORE_ID = 'tutorial-dummy-store'

export const TUTORIAL_STEPS = [
  {
    id: 'click_advance',
    title: 'Klik 1× untuk Pecah & Naikkan Item',
    body: 'Klik baris 4× Nasi Spesial Sarkop yang disorot. 1 porsi akan maju ke Disiapkan (terpecah jadi 3× Antrean + 1× Disiapkan).',
    gestureType: 'tap',
    gestureLabel: 'Klik / Tap 1×',
    selectors: [
      '[data-tutorial-item-bill="TUT-BILL-101"][data-tutorial-item-code="TUT-NSP"][data-tutorial-item-status="pending"]',
      '[data-tutorial-item-bill]:not([data-tutorial-item-status="done"])',
    ],
  },
  {
    id: 'swipe_done',
    title: 'Geser Kanan Item → Langsung Selesai',
    body: 'Geser ke kanan baris 2× Es Teh Manis yang disorot untuk menandai 1 unit langsung Selesai tanpa tahap perantara.',
    gestureType: 'swipe-right',
    gestureLabel: 'Geser Kanan →',
    selectors: [
      '[data-tutorial-item-bill="TUT-BILL-101"][data-tutorial-item-code="TUT-EST"][data-tutorial-item-status="pending"]',
      '[data-tutorial-item-bill]:not([data-tutorial-item-status="done"])',
    ],
  },
  {
    id: 'swipe_undo',
    title: 'Geser Kiri Item → Mundur / Smart Undo',
    body: 'Salah klik atau geser? Geser ke kiri baris Es Teh Manis (Selesai) yang disorot untuk mengembalikannya ke status sebelumnya.',
    gestureType: 'swipe-left',
    gestureLabel: '← Geser Kiri',
    selectors: [
      '[data-tutorial-item-bill="TUT-BILL-101"][data-tutorial-item-code="TUT-EST"][data-tutorial-item-status="done"]',
      '[data-tutorial-item-status="done"]',
      '[data-tutorial-item-status="preparing"]',
      '[data-tutorial-item-status="cooking"]',
      '[data-tutorial-item-status="ready"]',
    ],
  },
  {
    id: 'hold_menu',
    title: 'Tahan (Hold) Item → Menu Batch & Lompat Status',
    body: 'Tahan ~0,5 detik (atau klik kanan) baris Nasi Spesial Sarkop yang disorot untuk membuka menu cepat, lalu pilih Selesai Batch atau status tujuan.',
    modalHint:
      'Menu Aksi Cepat terbuka! Pilih "Selesai Batch" atau lompat ke status apa pun di menu atas untuk lanjut.',
    gestureType: 'hold',
    gestureLabel: 'Tahan 0,5d / Klik Kanan',
    selectors: [
      '[data-tutorial-item-bill="TUT-BILL-101"][data-tutorial-item-code="TUT-NSP"][data-tutorial-item-status="pending"]',
      '[data-tutorial-item-bill="TUT-BILL-101"][data-tutorial-item-code="TUT-NSP"]',
      '[data-tutorial-item-bill]',
    ],
  },
  {
    id: 'swipe_bill',
    title: 'Geser Kanan Header Bill → Tutup Bill (10 Detik)',
    body: 'Geser ke kanan di area HEADER atas Bill #103 untuk menyelesaikan seluruh item sekaligus dan lihat countdown otomatis 10 detik.',
    gestureType: 'swipe-right',
    gestureLabel: 'Geser Kanan Header →',
    selectors: [
      '[data-tutorial-bill-head="TUT-BILL-103"]',
      '[data-tutorial-bill-head]',
    ],
  },
  {
    id: 'spawn_order',
    title: 'Simulasi Pesanan Baru & Bel Dapur',
    body: 'Klik tombol + Pesanan Dummy yang disorot di atas untuk memunculkan bill baru dan mendengarkan bel dapur.',
    gestureType: 'tap',
    gestureLabel: 'Klik + Pesanan Dummy',
    selectors: ['[data-tutorial-target="spawn-order"]'],
  },
]

const EXTRA_DUMMY_POOL = [
  {
    table_number: '07',
    customer_name: 'Siti Rahma',
    items: [
      { code: 'TUT-AYM', name: 'Ayam Geprek Sambal Matah', category: 'Makanan', qty: 2 },
      { code: 'TUT-LEM', name: 'Es Lemon Tea', category: 'Minuman', qty: 2 },
    ],
  },
  {
    table_number: '11',
    customer_name: 'Dimas Arya',
    items: [
      { code: 'TUT-NAS', name: 'Nasi Goreng Kampung', category: 'Makanan', qty: 3 },
      { code: 'TUT-KOP', name: 'Kopi Susu Sarkop', category: 'Minuman', qty: 1 },
      { code: 'TUT-PIS', name: 'Pisang Goreng Keju', category: 'Snack', qty: 1 },
    ],
  },
  {
    table_number: 'Take Away',
    customer_name: 'Nadia Putri',
    items: [
      { code: 'TUT-MIE', name: 'Mie Nyemek Spesial', category: 'Makanan', qty: 2 },
      { code: 'TUT-TEH', name: 'Es Teh Tarik', category: 'Minuman', qty: 2 },
    ],
  },
]

function makeIsoOffset(nowMs, offsetSeconds) {
  return new Date(nowMs + offsetSeconds * 1000).toISOString()
}

/**
 * Menghasilkan dataset dummy realistis untuk Mode Tutorial KDS (100% lokal, tanpa menyentuh Supabase).
 */
export function createTutorialDataset({
  nowMs = Date.now(),
  storeTimeZone = DEFAULT_STORE_TIMEZONE,
} = {}) {
  const businessDate = getTodayBusinessDate(new Date(nowMs), storeTimeZone)
  const tx1Code = 'TUT-BILL-101'
  const tx2Code = 'TUT-BILL-102'
  const tx3Code = 'TUT-BILL-103'

  const transactions = [
    {
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx1Code,
      receipt_number: 101,
      business_date: businessDate,
      occurred_at: makeIsoOffset(nowMs, -125), // ~2 menit lalu (SLA hijau)
      table_number: '04',
      customer_name: 'Andi Pratama',
      payment_type: 'QRIS',
    },
    {
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx2Code,
      receipt_number: 102,
      business_date: businessDate,
      occurred_at: makeIsoOffset(nowMs, -490), // ~8 menit lalu (SLA kuning)
      table_number: '09',
      customer_name: 'Rina Wijaya',
      payment_type: 'Tunai',
    },
    {
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx3Code,
      receipt_number: 103,
      business_date: businessDate,
      occurred_at: makeIsoOffset(nowMs, -795), // ~13 menit lalu (SLA merah terlambat)
      table_number: 'Take Away',
      customer_name: 'Budi Santoso',
      payment_type: 'QRIS',
    },
  ]

  const items = [
    // Bill #101: item multi-qty (4x) untuk latihan split per-klik & Hold Batch
    {
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx1Code,
      line_number: 0,
      item_code: 'TUT-NSP',
      item_name: 'Nasi Spesial Sarkop',
      category: 'Makanan',
      quantity: 4,
      refunded_quantity: 0,
      status: 'pending',
      done_at: null,
    },
    {
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx1Code,
      line_number: 1,
      item_code: 'TUT-EST',
      item_name: 'Es Teh Manis',
      category: 'Minuman',
      quantity: 2,
      refunded_quantity: 0,
      status: 'pending',
      done_at: null,
    },
    // Bill #102: sudah ada progress event (1 preparing + 1 cooking, dan 1 ready)
    {
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx2Code,
      line_number: 0,
      item_code: 'TUT-KOP',
      item_name: 'Kopi Susu Sarkop',
      category: 'Minuman',
      quantity: 2,
      refunded_quantity: 0,
      status: 'cooking',
      done_at: null,
    },
    {
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx2Code,
      line_number: 1,
      item_code: 'TUT-KTG',
      item_name: 'Kentang Goreng',
      category: 'Snack',
      quantity: 1,
      refunded_quantity: 0,
      status: 'ready',
      done_at: null,
    },
    // Bill #103: bill terlambat (merah) — cocok untuk coba geser kanan di header bill
    {
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx3Code,
      line_number: 0,
      item_code: 'TUT-MGS',
      item_name: 'Mie Goreng Spesial',
      category: 'Makanan',
      quantity: 1,
      refunded_quantity: 0,
      status: 'cooking',
      done_at: null,
    },
    {
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx3Code,
      line_number: 1,
      item_code: 'TUT-JRK',
      item_name: 'Es Jeruk Segar',
      category: 'Minuman',
      quantity: 1,
      refunded_quantity: 0,
      status: 'pending',
      done_at: null,
    },
  ]

  const events = [
    {
      id: 1,
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx2Code,
      line_number: 0,
      from_status: 'pending',
      to_status: 'preparing',
      changed_at: makeIsoOffset(nowMs, -420),
    },
    {
      id: 2,
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx2Code,
      line_number: 0,
      from_status: 'preparing',
      to_status: 'cooking',
      changed_at: makeIsoOffset(nowMs, -300),
    },
    {
      id: 3,
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx2Code,
      line_number: 0,
      from_status: 'pending',
      to_status: 'preparing',
      changed_at: makeIsoOffset(nowMs, -240),
    },
    {
      id: 4,
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx2Code,
      line_number: 1,
      from_status: 'pending',
      to_status: 'preparing',
      changed_at: makeIsoOffset(nowMs, -360),
    },
    {
      id: 5,
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx2Code,
      line_number: 1,
      from_status: 'preparing',
      to_status: 'ready',
      changed_at: makeIsoOffset(nowMs, -180),
    },
    {
      id: 6,
      store_id: TUTORIAL_STORE_ID,
      transaction_code: tx3Code,
      line_number: 0,
      from_status: 'pending',
      to_status: 'cooking',
      changed_at: makeIsoOffset(nowMs, -520),
    },
  ]

  return {
    transactions,
    items,
    events,
    nextReceiptNumber: 104,
    nextEventId: 7,
  }
}

/**
 * Membuat 1 pesanan dummy baru untuk tombol "+ Pesanan Dummy" di Mode Tutorial.
 */
export function createNextTutorialOrder({
  receiptNumber,
  nowMs = Date.now(),
  storeTimeZone = DEFAULT_STORE_TIMEZONE,
}) {
  const businessDate = getTodayBusinessDate(new Date(nowMs), storeTimeZone)
  const template =
    EXTRA_DUMMY_POOL[(receiptNumber - 104) % EXTRA_DUMMY_POOL.length] ||
    EXTRA_DUMMY_POOL[0]
  const txCode = `TUT-BILL-${receiptNumber}`

  const transaction = {
    store_id: TUTORIAL_STORE_ID,
    transaction_code: txCode,
    receipt_number: receiptNumber,
    business_date: businessDate,
    occurred_at: new Date(nowMs).toISOString(),
    table_number: template.table_number,
    customer_name: template.customer_name,
    payment_type: 'QRIS',
  }

  const items = template.items.map((spec, idx) => ({
    store_id: TUTORIAL_STORE_ID,
    transaction_code: txCode,
    line_number: idx,
    item_code: spec.code,
    item_name: spec.name,
    category: spec.category,
    quantity: spec.qty,
    refunded_quantity: 0,
    status: 'pending',
    done_at: null,
  }))

  return {
    transaction,
    items,
    itemKeys: items.map((it) =>
      getItemKey(it.store_id, it.transaction_code, it.line_number)
    ),
  }
}
