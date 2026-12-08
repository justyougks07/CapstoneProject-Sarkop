import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBills,
  computeBillStats,
  filterBillsByStatus,
  getItemKey,
  STATUS_DALAM_PROSES,
  STATUS_SELESAI,
} from '../src/utils/kdsLogic.js'
import { formatCountdown } from '../src/utils/dateTime.js'

const STORE_A = '658fc576-2940-4bb4-9b79-a0c1519ff7a0'
const STORE_B = 'f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e'

function makeSampleTx(storeId = STORE_A, txCode = 'TX-001', receipt = 101, notes = null) {
  return {
    store_id: storeId,
    transaction_code: txCode,
    receipt_number: receipt,
    business_date: '2026-12-08',
    occurred_at: '2026-12-08T00:10:00+00:00',
    notes,
  }
}

function makeSampleItem(storeId, txCode, lineNumber, name = 'Nasi Beef Shortplate') {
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
  }
}

test('1. Bill baru tanpa item terverifikasi tampil Dalam Proses', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik'),
  ]
  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap: new Map(),
    nowMs: Date.parse('2026-12-08T00:11:00Z'),
  })

  assert.equal(bills.length, 1)
  assert.equal(bills[0].status, STATUS_DALAM_PROSES)
  assert.equal(bills[0].verifiedCount, 0)
  assert.equal(bills[0].isCountingDown, false)
})

test('2. Hanya sebagian item diverifikasi: bill tetap Dalam Proses tanpa countdown', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik'),
  ]
  const verifiedMap = new Map([
    [getItemKey(STORE_A, 'TX-001', 0), '2026-12-08T00:11:00Z'],
  ])

  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:12:00Z'),
  })

  assert.equal(bills[0].status, STATUS_DALAM_PROSES)
  assert.equal(bills[0].verifiedCount, 1)
  assert.equal(bills[0].isCountingDown, false)
  assert.equal(bills[0].remainingSeconds, 0)
})

test('3. Semua item terverifikasi: countdown dimulai dari timestamp verifikasi item terakhir', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik'),
  ]
  // Item 0 diverifikasi 00:11:00Z, Item 1 diverifikasi 00:11:10Z -> patokan countdown adalah 00:11:10Z
  const verifiedMap = new Map([
    [getItemKey(STORE_A, 'TX-001', 0), '2026-12-08T00:11:00Z'],
    [getItemKey(STORE_A, 'TX-001', 1), '2026-12-08T00:11:10Z'],
  ])

  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:11:15Z'), // 5 detik setelah item terakhir
  })

  assert.equal(bills[0].status, STATUS_DALAM_PROSES)
  assert.equal(bills[0].isCountingDown, true)
  assert.equal(bills[0].remainingSeconds, 25)
  assert.equal(formatCountdown(bills[0].remainingSeconds), '00:25')
})

test('4. Simulasi refresh halaman saat countdown berjalan tetap menghitung dari timestamp tersimpan', () => {
  const tx = [makeSampleTx()]
  const items = [makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef')]
  const verifiedMap = new Map([
    [getItemKey(STORE_A, 'TX-001', 0), '2026-12-08T00:11:10+00:00'],
  ])

  // Setelah refresh 18 detik kemudian (00:11:28Z), sisa waktu harus 12 detik, bukan reset ke 30
  const billsAfterRefresh = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:11:28Z'),
  })

  assert.equal(billsAfterRefresh[0].status, STATUS_DALAM_PROSES)
  assert.equal(billsAfterRefresh[0].remainingSeconds, 12)
})

test('5 & 6. Item dibatalkan sebelum 30 detik membatalkan countdown; verifikasi ulang memakai timestamp terbaru', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik'),
  ]

  // Awalnya keduanya dicentang -> countdown jalan
  const verifiedMap = new Map([
    [getItemKey(STORE_A, 'TX-001', 0), '2026-12-08T00:11:00Z'],
    [getItemKey(STORE_A, 'TX-001', 1), '2026-12-08T00:11:10Z'],
  ])

  // Item 1 dibatalkan pada 00:11:20Z
  verifiedMap.delete(getItemKey(STORE_A, 'TX-001', 1))
  const afterUncheck = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:11:20Z'),
  })

  assert.equal(afterUncheck[0].status, STATUS_DALAM_PROSES)
  assert.equal(afterUncheck[0].isCountingDown, false)

  // Item 1 diverifikasi ulang pada 00:11:25Z -> countdown baru mulai dari 00:11:25Z
  verifiedMap.set(getItemKey(STORE_A, 'TX-001', 1), '2026-12-08T00:11:25Z')
  const afterRecheck = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:11:30Z'), // 5 detik sejak verifikasi ulang
  })

  assert.equal(afterRecheck[0].status, STATUS_DALAM_PROSES)
  assert.equal(afterRecheck[0].isCountingDown, true)
  assert.equal(afterRecheck[0].remainingSeconds, 25)
})

test('7. Countdown mencapai 0 dengan semua item tetap lengkap: bill otomatis tampil Selesai', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik'),
  ]
  const verifiedMap = new Map([
    [getItemKey(STORE_A, 'TX-001', 0), '2026-12-08T00:11:00Z'],
    [getItemKey(STORE_A, 'TX-001', 1), '2026-12-08T00:11:10Z'],
  ])

  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:11:40Z'), // tepat 30 detik setelah 00:11:10Z
  })

  assert.equal(bills[0].status, STATUS_SELESAI)
  assert.equal(bills[0].isCountingDown, false)
  assert.equal(bills[0].remainingSeconds, 0)
})

test('8. Dua store memiliki transaction_code yang sama: bill dan item tidak tercampur', () => {
  const transactions = [
    makeSampleTx(STORE_A, 'SAME-TX', 501, 'A1'),
    makeSampleTx(STORE_B, 'SAME-TX', 901, 'B2'),
  ]
  const items = [
    makeSampleItem(STORE_A, 'SAME-TX', 0, 'Menu Store A'),
    makeSampleItem(STORE_B, 'SAME-TX', 0, 'Menu Store B'),
  ]
  // Hanya Store A yang diverifikasi
  const verifiedMap = new Map([
    [getItemKey(STORE_A, 'SAME-TX', 0), '2026-12-08T00:11:00Z'],
  ])

  const bills = buildBills({
    transactions,
    items,
    verifiedMap,
    nowMs: Date.parse('2026-12-08T00:12:00Z'),
  })

  assert.equal(bills.length, 2)
  const billA = bills.find((b) => b.storeId === STORE_A)
  const billB = bills.find((b) => b.storeId === STORE_B)

  assert.equal(billA.status, STATUS_SELESAI)
  assert.equal(billA.tableNote, 'A1')
  assert.equal(billB.status, STATUS_DALAM_PROSES)
  assert.equal(billB.verifiedCount, 0)
  assert.equal(billB.tableNote, 'B2')
})

test('9 & 10. Idempotensi verifikasi + konsistensi statistik & filter antara KDS dan Customer Display', () => {
  const transactions = [
    makeSampleTx(STORE_A, 'TX-1', 101),
    makeSampleTx(STORE_A, 'TX-2', 102),
  ]
  const items = [
    makeSampleItem(STORE_A, 'TX-1', 0, 'Menu 1'),
    makeSampleItem(STORE_A, 'TX-2', 0, 'Menu 2'),
  ]

  // Menulis key yang sama berulang ke Map (setara PK gabungan) tidak membuat duplikasi
  const verifiedMap = new Map()
  verifiedMap.set(getItemKey(STORE_A, 'TX-1', 0), '2026-12-08T00:10:00Z')
  verifiedMap.set(getItemKey(STORE_A, 'TX-1', 0), '2026-12-08T00:10:05Z')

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
