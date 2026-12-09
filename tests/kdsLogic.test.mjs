import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBills,
  canTransitionItemStatus,
  computeBillStats,
  computeEventDurations,
  deriveVerifiedMap,
  filterBillsByStatus,
  getItemKey,
  getNextItemStatus,
  getTransitionStepsToDone,
  getUncheckTransitionSteps,
  STATUS_DALAM_PROSES,
  STATUS_FLOW,
  STATUS_SELESAI,
} from '../src/utils/kdsLogic.js'
import { formatCountdown } from '../src/utils/dateTime.js'

const STORE_A = '658fc576-2940-4bb4-9b79-a0c1519ff7a0'
const STORE_B = 'f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e'

function makeSampleTx(storeId = STORE_A, txCode = 'TX-001', receipt = 101) {
  return {
    store_id: storeId,
    transaction_code: txCode,
    receipt_number: receipt,
    business_date: '2026-12-08',
    occurred_at: '2026-12-08T00:10:00+00:00',
  }
}

function makeSampleItem(
  storeId,
  txCode,
  lineNumber,
  name = 'Nasi Beef Shortplate',
  status = 'pending',
  doneAt = null
) {
  return {
    store_id: storeId,
    transaction_code: txCode,
    line_number: lineNumber,
    item_code: `ITEM-${lineNumber}`,
    item_name: name,
    category: 'Makanan',
    quantity: 1,
    returned_quantity: 0,
    gross_sales: 24000,
    status,
    done_at: doneAt,
  }
}

test('1. Bill baru (semua pending/ongoing) tampil Dalam Proses', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'pending', null),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik', 'ongoing', null),
  ]
  const verifiedMap = deriveVerifiedMap(items)
  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:11:00Z'),
  })

  assert.equal(bills.length, 1)
  assert.equal(bills[0].status, STATUS_DALAM_PROSES)
  assert.equal(bills[0].verifiedCount, 0)
  assert.equal(bills[0].isCountingDown, false)
})

test('2. Hanya sebagian item berstatus done (yang lain preparing/cooking/ready): bill tetap Dalam Proses tanpa countdown', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'done', '2026-12-08T00:11:00Z'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik', 'ready', null),
    makeSampleItem(STORE_A, 'TX-001', 2, 'Kopi Susu', 'cooking', null),
  ]
  const verifiedMap = deriveVerifiedMap(items)

  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:12:00Z'),
  })

  assert.equal(bills[0].status, STATUS_DALAM_PROSES)
  assert.equal(bills[0].verifiedCount, 1)
  assert.equal(bills[0].totalItems, 3)
  assert.equal(bills[0].isCountingDown, false)
  assert.equal(bills[0].remainingSeconds, 0)
})

test('3. Semua item aktif done: countdown dimulai dari done_at TERBARU', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'done', '2026-12-08T00:11:00Z'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik', 'done', '2026-12-08T00:11:10Z'),
  ]
  const verifiedMap = deriveVerifiedMap(items)

  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:11:15Z'), // 5 detik setelah done_at terbaru
  })

  assert.equal(bills[0].status, STATUS_DALAM_PROSES)
  assert.equal(bills[0].isCountingDown, true)
  assert.equal(bills[0].remainingSeconds, 25)
  assert.equal(formatCountdown(bills[0].remainingSeconds), '00:25')
})

test('4. Refresh saat countdown berjalan: sisa waktu tetap dihitung dari timestamp done_at', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'done', '2026-12-08T00:11:10+00:00'),
  ]
  const verifiedMap = deriveVerifiedMap(items)

  const billsAfterRefresh = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:11:28Z'),
  })

  assert.equal(billsAfterRefresh[0].status, STATUS_DALAM_PROSES)
  assert.equal(billsAfterRefresh[0].remainingSeconds, 12)
})

test('5. Satu item di-uncheck (done -> ready) sebelum 30 detik: kembali Dalam Proses, verifikasi ulang memakai done_at terbaru', () => {
  const tx = [makeSampleTx()]
  const itemsAfterUncheck = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'done', '2026-12-08T00:11:00Z'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik', 'ready', null),
  ]

  const afterUncheck = buildBills({
    transactions: tx,
    items: itemsAfterUncheck,
    verifiedMap: deriveVerifiedMap(itemsAfterUncheck),
    nowMs: Date.parse('2026-12-08T00:11:20Z'),
  })

  assert.equal(afterUncheck[0].status, STATUS_DALAM_PROSES)
  assert.equal(afterUncheck[0].isCountingDown, false)

  const itemsAfterRecheck = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'done', '2026-12-08T00:11:00Z'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik', 'done', '2026-12-08T00:11:25Z'),
  ]
  const afterRecheck = buildBills({
    transactions: tx,
    items: itemsAfterRecheck,
    verifiedMap: deriveVerifiedMap(itemsAfterRecheck),
    nowMs: Date.parse('2026-12-08T00:11:30Z'),
  })

  assert.equal(afterRecheck[0].status, STATUS_DALAM_PROSES)
  assert.equal(afterRecheck[0].isCountingDown, true)
  assert.equal(afterRecheck[0].remainingSeconds, 25)
})

test('6. Countdown mencapai 0 dengan semua item aktif tetap done: bill otomatis tampil Selesai', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'done', '2026-12-08T00:11:00Z'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik', 'done', '2026-12-08T00:11:10Z'),
  ]

  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap: deriveVerifiedMap(items),
    nowMs: Date.parse('2026-12-08T00:11:40Z'),
  })

  assert.equal(bills[0].status, STATUS_SELESAI)
  assert.equal(bills[0].isCountingDown, false)
  assert.equal(bills[0].remainingSeconds, 0)
})

test('7. Item berstatus cancelled dilewati (tidak dihitung sebagai item aktif)', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'done', '2026-12-08T00:11:00Z'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Menu Batal', 'cancelled', null),
  ]

  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap: deriveVerifiedMap(items),
    nowMs: Date.parse('2026-12-08T00:11:40Z'),
  })

  assert.equal(bills.length, 1)
  assert.equal(bills[0].totalItems, 1)
  assert.equal(bills[0].verifiedCount, 1)
  assert.equal(bills[0].status, STATUS_SELESAI)

  // Jika semua item cancelled, bill tidak ditampilkan
  const allCancelled = buildBills({
    transactions: tx,
    items: [makeSampleItem(STORE_A, 'TX-001', 0, 'Menu Batal', 'cancelled', null)],
    verifiedMap: new Map(),
    nowMs: Date.parse('2026-12-08T00:11:40Z'),
  })
  assert.equal(allCancelled.length, 0)
})

test('8. Dua store memiliki transaction_code yang sama: bill dan item tidak tercampur', () => {
  const transactions = [
    makeSampleTx(STORE_A, 'SAME-TX', 501),
    makeSampleTx(STORE_B, 'SAME-TX', 901),
  ]
  const items = [
    makeSampleItem(STORE_A, 'SAME-TX', 0, 'Menu Store A', 'done', '2026-12-08T00:11:00Z'),
    makeSampleItem(STORE_B, 'SAME-TX', 0, 'Menu Store B', 'pending', null),
  ]

  const bills = buildBills({
    transactions,
    items,
    verifiedMap: deriveVerifiedMap(items),
    nowMs: Date.parse('2026-12-08T00:12:00Z'),
  })

  assert.equal(bills.length, 2)
  const billA = bills.find((b) => b.storeId === STORE_A)
  const billB = bills.find((b) => b.storeId === STORE_B)

  assert.equal(billA.status, STATUS_SELESAI)
  assert.equal(billA.items[0].item_name, 'Menu Store A')
  assert.equal(billB.status, STATUS_DALAM_PROSES)
  assert.equal(billB.verifiedCount, 0)
  assert.equal(billB.items[0].item_name, 'Menu Store B')
})

test('9. line_number = 0 ditangani benar (tidak dianggap falsy)', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Item Nol', 'done', '2026-12-08T00:11:00Z'),
  ]
  const verifiedMap = deriveVerifiedMap(items)

  assert.equal(
    verifiedMap.get(getItemKey(STORE_A, 'TX-001', 0)),
    '2026-12-08T00:11:00Z'
  )

  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:11:10Z'),
  })

  assert.equal(bills.length, 1)
  assert.equal(bills[0].items[0].line_number, 0)
  assert.equal(bills[0].items[0].isVerified, true)
  assert.equal(bills[0].isCountingDown, true)
  assert.equal(bills[0].remainingSeconds, 20)
})

test('10. STATUS_FLOW transisi check dan uncheck valid tanpa melanggar matriks', () => {
  assert.deepEqual(getTransitionStepsToDone('pending'), ['preparing', 'ready', 'done'])
  assert.deepEqual(getTransitionStepsToDone('ongoing'), ['preparing', 'ready', 'done'])
  assert.deepEqual(getTransitionStepsToDone('preparing'), ['ready', 'done'])
  assert.deepEqual(getTransitionStepsToDone('cooking'), ['ready', 'done'])
  assert.deepEqual(getTransitionStepsToDone('ready'), ['done'])
  assert.deepEqual(getTransitionStepsToDone('done'), [])
  assert.throws(() => getTransitionStepsToDone('cancelled'))

  assert.deepEqual(getUncheckTransitionSteps('done'), ['ready'])
  assert.deepEqual(getUncheckTransitionSteps('ready'), [])
  assert.throws(() => getUncheckTransitionSteps('pending'))

  // Pastikan setiap langkah selalu ada di STATUS_FLOW[from]
  for (const start of ['pending', 'ongoing', 'preparing', 'cooking', 'ready']) {
    let cur = start
    for (const next of getTransitionStepsToDone(start)) {
      assert.ok(STATUS_FLOW[cur].includes(next), `${cur} -> ${next} harus valid`)
      cur = next
    }
    assert.equal(cur, 'done')
  }
})

test('11. Konsistensi statistik & filter antara KDS dan Customer Display', () => {
  const transactions = [
    makeSampleTx(STORE_A, 'TX-1', 101),
    makeSampleTx(STORE_A, 'TX-2', 102),
  ]
  const items = [
    makeSampleItem(STORE_A, 'TX-1', 0, 'Menu 1', 'done', '2026-12-08T00:10:05Z'),
    makeSampleItem(STORE_A, 'TX-2', 0, 'Menu 2', 'preparing', null),
  ]
  const verifiedMap = deriveVerifiedMap(items)

  const nowMs = Date.parse('2026-12-08T00:11:00Z')
  const kdsBills = buildBills({ transactions, items, verifiedMap, nowMs })
  const customerBills = buildBills({ transactions, items, verifiedMap, nowMs })

  assert.deepEqual(
    kdsBills.map((b) => ({ key: b.billKey, status: b.status })),
    customerBills.map((b) => ({ key: b.billKey, status: b.status }))
  )

  const stats = computeBillStats(kdsBills)
  assert.deepEqual(stats, { total: 2, dalamProses: 1, selesai: 1 })
  assert.equal(filterBillsByStatus(kdsBills, STATUS_DALAM_PROSES).length, 1)
  assert.equal(filterBillsByStatus(kdsBills, STATUS_SELESAI).length, 1)
  assert.equal(filterBillsByStatus(kdsBills, 'Semua').length, 2)
})

test('12. Aksi next 1 tahap & validasi canTransitionItemStatus mengikuti STATUS_FLOW', () => {
  assert.equal(getNextItemStatus('ongoing'), 'preparing')
  assert.equal(getNextItemStatus('pending'), 'preparing')
  assert.equal(getNextItemStatus('preparing'), 'cooking')
  assert.equal(getNextItemStatus('cooking'), 'ready')
  assert.equal(getNextItemStatus('ready'), 'done')
  assert.equal(getNextItemStatus('done'), null)
  assert.equal(getNextItemStatus('cancelled'), null)

  assert.equal(canTransitionItemStatus('pending', 'cancelled'), true)
  assert.equal(canTransitionItemStatus('cancelled', 'pending'), true)
  assert.equal(canTransitionItemStatus('pending', 'done'), false)
  assert.equal(canTransitionItemStatus('done', 'pending'), false)
})

test('13. Perhitungan durasi antar-event pos_item_status_events sesuai bagian 5.4', () => {
  const events = [
    {
      id: 10,
      store_id: STORE_A,
      transaction_code: 'TX-001',
      line_number: 0,
      from_status: 'pending',
      to_status: 'preparing',
      changed_at: '2026-12-08T00:10:00Z',
    },
    {
      id: 15,
      store_id: STORE_A,
      transaction_code: 'TX-001',
      line_number: 0,
      from_status: 'preparing',
      to_status: 'cooking',
      changed_at: '2026-12-08T00:11:30Z',
    },
    {
      id: 22,
      store_id: STORE_A,
      transaction_code: 'TX-001',
      line_number: 0,
      from_status: 'cooking',
      to_status: 'ready',
      changed_at: '2026-12-08T00:12:15Z',
    },
  ]

  const durations = computeEventDurations(events)
  assert.equal(durations.get('10'), undefined)
  assert.equal(durations.get('15'), 90)
  assert.equal(durations.get('22'), 45)
})
