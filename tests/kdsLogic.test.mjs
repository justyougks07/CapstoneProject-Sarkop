import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBills,
  buildSequentialGridItems,
  buildSmartQueueItems,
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
import {
  advanceOrderItemNext,
  completeOrderItemDirectly,
  completeTransactionItemsDirectly,
  setOrderItemStatus,
  UNAUTHORIZED_UPDATE_MESSAGE,
  unverifyOrderItem,
  verifyOrderItem,
} from '../src/services/kdsRepository.js'
import { isCustomerRoute, resolveAppView } from '../src/utils/routeAccess.js'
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

function createMockSupabaseClient({
  initialStatus = 'pending',
  failOnToStatus = null,
  zeroRowsOnToStatus = null,
  simulateDbTrigger = false,
} = {}) {
  let currentStatus = initialStatus
  let currentDoneAt = null
  let eventSeq = 10
  const updateCalls = []
  const insertEventCalls = []

  return {
    updateCalls,
    insertEventCalls,
    from(table) {
      let mode = 'select'
      let updatePayload = null
      let insertPayload = null

      const chain = {
        select() {
          return chain
        },
        update(payload) {
          mode = 'update'
          updatePayload = payload
          return chain
        },
        insert(payload) {
          mode = 'insert'
          insertPayload = payload
          if (table === 'pos_item_status_events') {
            eventSeq += 1
            insertEventCalls.push(insertPayload)
            return Promise.resolve({ data: [{ id: eventSeq }], error: null })
          }
          return Promise.resolve({ data: null, error: null })
        },
        eq() {
          return chain
        },
        order() {
          return chain
        },
        limit() {
          return chain
        },
        single() {
          if (table === 'pos_transaction_items' && mode === 'select') {
            return Promise.resolve({
              data: {
                line_number: 0,
                status: currentStatus,
                done_at: currentDoneAt,
              },
              error: null,
            })
          }
          return Promise.resolve({ data: null, error: null })
        },
        maybeSingle() {
          if (table === 'pos_item_status_events' && mode === 'select') {
            return Promise.resolve({
              data: { id: eventSeq },
              error: null,
            })
          }
          return Promise.resolve({ data: null, error: null })
        },
        then(resolve, reject) {
          if (table === 'pos_transaction_items' && mode === 'update') {
            updateCalls.push(updatePayload)
            if (failOnToStatus && updatePayload.status === failOnToStatus) {
              return Promise.resolve({
                data: null,
                error: { message: 'new row violates row-level security policy' },
              }).then(resolve, reject)
            }
            if (
              zeroRowsOnToStatus &&
              updatePayload.status === zeroRowsOnToStatus
            ) {
              return Promise.resolve({ data: [], error: null }).then(
                resolve,
                reject
              )
            }
            currentStatus = updatePayload.status
            currentDoneAt = updatePayload.done_at
            if (simulateDbTrigger) {
              eventSeq += 1
            }
            return Promise.resolve({
              data: [
                {
                  line_number: 0,
                  status: currentStatus,
                  done_at: currentDoneAt,
                },
              ],
              error: null,
            }).then(resolve, reject)
          }
          return Promise.resolve({ data: [], error: null }).then(
            resolve,
            reject
          )
        },
      }

      return chain
    },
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
    nowMs: Date.parse('2026-12-08T00:11:15Z'),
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

test('12. UPDATE mengembalikan 0 baris (ditolak RLS) dianggap gagal dan menghentikan transisi bertingkat tanpa menulis event langkah gagal', async () => {
  const itemZero = makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'pending', null)

  // Gagal di langkah kedua ('ready') dengan 0 baris
  const mockStep2Zero = createMockSupabaseClient({
    initialStatus: 'pending',
    zeroRowsOnToStatus: 'ready',
  })

  await assert.rejects(
    () => verifyOrderItem(itemZero, mockStep2Zero),
    (err) => err?.message === UNAUTHORIZED_UPDATE_MESSAGE
  )

  // Langkah 'preparing' sempat UPDATE + INSERT event, langkah 'ready' 0 baris -> berhenti, 'done' tidak dipanggil!
  assert.deepEqual(
    mockStep2Zero.updateCalls.map((c) => c.status),
    ['preparing', 'ready']
  )
  assert.equal(mockStep2Zero.insertEventCalls.length, 1)
  assert.equal(mockStep2Zero.insertEventCalls[0].to_status, 'preparing')

  // Gagal di langkah pertama ('preparing') dengan 0 baris
  const mockStep1Zero = createMockSupabaseClient({
    initialStatus: 'pending',
    zeroRowsOnToStatus: 'preparing',
  })
  await assert.rejects(
    () => verifyOrderItem(itemZero, mockStep1Zero),
    (err) => err?.message === UNAUTHORIZED_UPDATE_MESSAGE
  )
  assert.deepEqual(
    mockStep1Zero.updateCalls.map((c) => c.status),
    ['preparing']
  )
  assert.equal(mockStep1Zero.insertEventCalls.length, 0)

  // Berhasil penuh pending -> preparing -> ready -> done (tanpa trigger DB, done_at hanya pada 'done')
  const mockOk = createMockSupabaseClient({ initialStatus: 'pending' })
  const res = await verifyOrderItem(itemZero, mockOk)
  assert.equal(res.status, 'done')
  assert.ok(typeof res.done_at === 'string' && res.done_at.length > 0)
  assert.deepEqual(
    mockOk.updateCalls.map((c) => ({ status: c.status, hasDoneAt: c.done_at !== null })),
    [
      { status: 'preparing', hasDoneAt: false },
      { status: 'ready', hasDoneAt: false },
      { status: 'done', hasDoneAt: true },
    ]
  )
  assert.equal(mockOk.insertEventCalls.length, 3)

  // Jika trigger DB sudah mencatat event, tidak boleh ada INSERT duplikat
  const mockTrigger = createMockSupabaseClient({
    initialStatus: 'ready',
    simulateDbTrigger: true,
  })
  await verifyOrderItem(itemZero, mockTrigger)
  assert.equal(mockTrigger.insertEventCalls.length, 0)

  // Uncheck mengembalikan 0 baris -> ditolak dengan pesan izin
  const mockUncheckZero = createMockSupabaseClient({
    initialStatus: 'done',
    zeroRowsOnToStatus: 'ready',
  })
  await assert.rejects(
    () => unverifyOrderItem(itemZero, mockUncheckZero),
    (err) => err?.message === UNAUTHORIZED_UPDATE_MESSAGE
  )
  assert.equal(mockUncheckZero.insertEventCalls.length, 0)
})

test('13. Guard rute: tanpa sesi KDS tidak dirender; /customer tetap dapat diakses tanpa sesi', () => {
  assert.equal(isCustomerRoute('/customer'), true)
  assert.equal(isCustomerRoute('/customer/'), true)
  assert.equal(isCustomerRoute('/display'), true)
  assert.equal(isCustomerRoute('/'), false)

  // Tanpa sesi pada rute KDS -> hanya tampil login / auth-loading, bukan 'kds'
  assert.equal(
    resolveAppView({ pathname: '/', session: null, authLoading: true }),
    'auth-loading'
  )
  assert.equal(
    resolveAppView({ pathname: '/', session: null, authLoading: false }),
    'login'
  )

  // Dengan sesi pada rute KDS -> tampil 'kds'
  assert.equal(
    resolveAppView({
      pathname: '/',
      session: { user: { id: 'checker-user-id' } },
      authLoading: false,
    }),
    'kds'
  )

  // Tanpa sesi pada /customer atau /display -> langsung tampil 'customer'
  assert.equal(
    resolveAppView({ pathname: '/customer', session: null, authLoading: true }),
    'customer'
  )
  assert.equal(
    resolveAppView({ pathname: '/display', session: null, authLoading: false }),
    'customer'
  )
})

test('14. Aksi next 1 tahap & transisi STATUS_FLOW per item (preparing -> cooking -> ready -> done) serta cancel/restore', async () => {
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

  const item = makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'pending', null)
  const mock = createMockSupabaseClient({ initialStatus: 'pending' })

  const r1 = await advanceOrderItemNext(item, mock)
  assert.equal(r1.status, 'preparing')
  assert.equal(r1.done_at, null)

  const r2 = await advanceOrderItemNext(item, mock)
  assert.equal(r2.status, 'cooking')
  assert.equal(r2.done_at, null)

  const r3 = await advanceOrderItemNext(item, mock)
  assert.equal(r3.status, 'ready')
  assert.equal(r3.done_at, null)

  const r4 = await advanceOrderItemNext(item, mock)
  assert.equal(r4.status, 'done')
  assert.ok(r4.done_at !== null)

  // Cancel & restore dengan mock baru
  const mockCancel = createMockSupabaseClient({ initialStatus: 'preparing' })
  const c1 = await setOrderItemStatus(item, 'cancelled', mockCancel)
  assert.equal(c1.status, 'cancelled')
  assert.equal(c1.done_at, null)

  const c2 = await setOrderItemStatus(item, 'pending', mockCancel)
  assert.equal(c2.status, 'pending')
  assert.equal(c2.done_at, null)
})

test('15. Perhitungan durasi antar-event pos_item_status_events sesuai bagian 5.4', () => {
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

function createDirectCompleteMockClient({
  rows,
  zeroRowsOnUpdate = false,
  simulateDbTrigger = false,
}) {
  const eventSeqByLine = new Map(rows.map((r) => [r.line_number, 50]))
  const updateCalls = []
  const insertEventCalls = []

  return {
    updateCalls,
    insertEventCalls,
    from(table) {
      let mode = 'select'
      let updatePayload = null
      let inLines = null
      let eqLineNumber = null

      const chain = {
        select() {
          return chain
        },
        update(payload) {
          mode = 'update'
          updatePayload = payload
          return chain
        },
        insert(payload) {
          if (table === 'pos_item_status_events') {
            const lineNum = payload.line_number
            const nextId = (eventSeqByLine.get(lineNum) ?? 50) + 1
            eventSeqByLine.set(lineNum, nextId)
            insertEventCalls.push(payload)
            return Promise.resolve({ data: [{ id: nextId }], error: null })
          }
          return Promise.resolve({ data: null, error: null })
        },
        eq(col, val) {
          if (col === 'line_number') {
            eqLineNumber = val
          }
          return chain
        },
        in(_col, values) {
          inLines = values
          return chain
        },
        order() {
          return chain
        },
        limit() {
          return chain
        },
        maybeSingle() {
          if (table === 'pos_item_status_events') {
            const id = eventSeqByLine.get(eqLineNumber) ?? null
            return Promise.resolve({ data: id != null ? { id } : null, error: null })
          }
          return Promise.resolve({ data: null, error: null })
        },
        then(resolve, reject) {
          if (table === 'pos_transaction_items' && mode === 'select') {
            return Promise.resolve({ data: rows, error: null }).then(resolve, reject)
          }
          if (table === 'pos_transaction_items' && mode === 'update') {
            updateCalls.push({ payload: updatePayload, inLines })
            if (zeroRowsOnUpdate) {
              return Promise.resolve({ data: [], error: null }).then(resolve, reject)
            }
            if (simulateDbTrigger) {
              for (const lineNum of inLines || []) {
                eventSeqByLine.set(lineNum, (eventSeqByLine.get(lineNum) ?? 50) + 1)
              }
            }
            const updated = rows
              .filter((r) => inLines?.includes(r.line_number))
              .map((r) => ({
                line_number: r.line_number,
                status: updatePayload.status,
                done_at: updatePayload.done_at,
              }))
            return Promise.resolve({ data: updated, error: null }).then(resolve, reject)
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject)
        },
      }
      return chain
    },
  }
}

test('16. completeTransactionItemsDirectly lompat langsung ke done dalam satu UPDATE tanpa tahap perantara', async () => {
  const sampleRows = [
    { line_number: 0, status: 'pending', done_at: null },
    { line_number: 1, status: 'cooking', done_at: null },
    { line_number: 2, status: 'cancelled', done_at: null },
    { line_number: 3, status: 'done', done_at: '2026-12-08T00:09:00Z' },
  ]

  // Tanpa trigger DB: hanya 1 UPDATE pada line [0, 1], status langsung 'done'
  const mockDirect = createDirectCompleteMockClient({ rows: sampleRows })
  const updated = await completeTransactionItemsDirectly(STORE_A, 'TX-SWIPE', mockDirect)
  assert.equal(mockDirect.updateCalls.length, 1)
  assert.deepEqual(mockDirect.updateCalls[0].inLines, [0, 1])
  assert.equal(mockDirect.updateCalls[0].payload.status, 'done')
  assert.ok(typeof mockDirect.updateCalls[0].payload.done_at === 'string')
  assert.deepEqual(
    updated.map((r) => ({ line: r.line_number, status: r.status })),
    [
      { line: 0, status: 'done' },
      { line: 1, status: 'done' },
    ]
  )
  assert.deepEqual(
    mockDirect.insertEventCalls.map((e) => ({
      line: e.line_number,
      from: e.from_status,
      to: e.to_status,
    })),
    [
      { line: 0, from: 'pending', to: 'done' },
      { line: 1, from: 'cooking', to: 'done' },
    ]
  )

  // Jika DB trigger sudah mencatat event, tidak boleh ada INSERT duplikat
  const mockTrigger = createDirectCompleteMockClient({
    rows: sampleRows,
    simulateDbTrigger: true,
  })
  await completeTransactionItemsDirectly(STORE_A, 'TX-SWIPE', mockTrigger)
  assert.equal(mockTrigger.updateCalls.length, 1)
  assert.equal(mockTrigger.insertEventCalls.length, 0)

  // Jika UPDATE ditolak RLS (0 baris), lempar UNAUTHORIZED_UPDATE_MESSAGE tanpa menulis event
  const mockRlsZero = createDirectCompleteMockClient({
    rows: sampleRows,
    zeroRowsOnUpdate: true,
  })
  await assert.rejects(
    () => completeTransactionItemsDirectly(STORE_A, 'TX-SWIPE', mockRlsZero),
    (err) => err?.message === UNAUTHORIZED_UPDATE_MESSAGE
  )
  assert.equal(mockRlsZero.updateCalls.length, 1)
  assert.equal(mockRlsZero.insertEventCalls.length, 0)
})

test('17. completeOrderItemDirectly lompat langsung ke done untuk satu item tanpa tahap perantara', async () => {
  const itemZero = makeSampleItem(STORE_A, 'TX-ITEM-SWIPE', 0, 'Rice Bowl', 'pending', null)

  const mockOk = createMockSupabaseClient({ initialStatus: 'pending' })
  const res = await completeOrderItemDirectly(itemZero, mockOk)
  assert.equal(res.status, 'done')
  assert.ok(typeof res.done_at === 'string' && res.done_at.length > 0)
  assert.deepEqual(
    mockOk.updateCalls.map((c) => ({ status: c.status, hasDoneAt: c.done_at !== null })),
    [{ status: 'done', hasDoneAt: true }]
  )
  assert.equal(mockOk.insertEventCalls.length, 1)
  assert.equal(mockOk.insertEventCalls[0].from_status, 'pending')
  assert.equal(mockOk.insertEventCalls[0].to_status, 'done')

  const mockZero = createMockSupabaseClient({
    initialStatus: 'preparing',
    zeroRowsOnToStatus: 'done',
  })
  await assert.rejects(
    () => completeOrderItemDirectly(itemZero, mockZero),
    (err) => err?.message === UNAUTHORIZED_UPDATE_MESSAGE
  )
  assert.equal(mockZero.updateCalls.length, 1)
  assert.equal(mockZero.insertEventCalls.length, 0)
})

test('18. buildSmartQueueItems mengurutkan item aktif berdasarkan occurred_at lalu line_number', () => {
  const txLate = {
    ...makeSampleTx(STORE_A, 'TX-LATE', 202),
    occurred_at: '2026-12-08T00:15:00Z',
  }
  const txEarly = {
    ...makeSampleTx(STORE_A, 'TX-EARLY', 201),
    occurred_at: '2026-12-08T00:10:00Z',
  }
  const txDone = {
    ...makeSampleTx(STORE_A, 'TX-DONE', 200),
    occurred_at: '2026-12-08T00:05:00Z',
  }

  const items = [
    makeSampleItem(STORE_A, 'TX-LATE', 0, 'Late Line 0', 'pending', null),
    makeSampleItem(STORE_A, 'TX-EARLY', 2, 'Early Line 2', 'preparing', null),
    makeSampleItem(STORE_A, 'TX-EARLY', 0, 'Early Line 0', 'pending', null),
    makeSampleItem(STORE_A, 'TX-EARLY', 1, 'Early Line 1 Done', 'done', '2026-12-08T00:11:00Z'),
    makeSampleItem(STORE_A, 'TX-DONE', 0, 'Sudah Selesai', 'done', '2026-12-08T00:06:00Z'),
  ]

  const bills = buildBills({
    transactions: [txLate, txEarly, txDone],
    items,
    verifiedMap: deriveVerifiedMap(items),
    nowMs: Date.parse('2026-12-08T00:16:00Z'),
  })

  const queue = buildSmartQueueItems(bills)
  assert.deepEqual(
    queue.map((q) => ({ name: q.name, line: q.lineNumber })),
    [
      { name: 'Early Line 0', line: 0 },
      { name: 'Early Line 2', line: 2 },
      { name: 'Late Line 0', line: 0 },
    ]
  )
})

test('19. Batal selesaikan satu item pada bill Selesai mengembalikan bill ke Dalam Proses dan mengaktifkan antrian/rekap', async () => {
  const tx = [makeSampleTx(STORE_A, 'TX-UNDO', 301)]
  const itemsDone = [
    makeSampleItem(STORE_A, 'TX-UNDO', 0, 'Nasi Goreng', 'done', '2026-12-08T00:10:00Z'),
    makeSampleItem(STORE_A, 'TX-UNDO', 1, 'Teh Tawar', 'done', '2026-12-08T00:10:00Z'),
  ]
  const nowMs = Date.parse('2026-12-08T00:11:00Z') // > 30 detik setelah done_at

  const billsBefore = buildBills({
    transactions: tx,
    items: itemsDone,
    verifiedMap: deriveVerifiedMap(itemsDone),
    nowMs,
  })
  assert.equal(billsBefore[0].status, STATUS_SELESAI)
  assert.deepEqual(computeBillStats(billsBefore), { total: 1, dalamProses: 0, selesai: 1 })
  assert.equal(buildSmartQueueItems(billsBefore).length, 0)

  // Geser kiri satu item -> unverifyOrderItem (done -> ready, done_at = null)
  const mockUndo = createMockSupabaseClient({ initialStatus: 'done' })
  const undone = await unverifyOrderItem(itemsDone[0], mockUndo)
  assert.equal(undone.status, 'ready')
  assert.equal(undone.done_at, null)

  const itemsAfter = [
    { ...itemsDone[0], status: undone.status, done_at: undone.done_at },
    itemsDone[1],
  ]
  const billsAfter = buildBills({
    transactions: tx,
    items: itemsAfter,
    verifiedMap: deriveVerifiedMap(itemsAfter),
    nowMs,
  })
  assert.equal(billsAfter[0].status, STATUS_DALAM_PROSES)
  assert.equal(billsAfter[0].verifiedCount, 1)
  assert.deepEqual(computeBillStats(billsAfter), { total: 1, dalamProses: 1, selesai: 0 })
  assert.deepEqual(
    buildSmartQueueItems(billsAfter).map((q) => q.name),
    ['Nasi Goreng']
  )
})

test('20. buildSequentialGridItems menjaga urutan card kiri-ke-kanan sesuai urutan pesanan masuk', () => {
  const txs = [
    { ...makeSampleTx(STORE_A, 'TX-3', 103), occurred_at: '2026-12-08T00:12:00Z' },
    { ...makeSampleTx(STORE_A, 'TX-1', 101), occurred_at: '2026-12-08T00:10:00Z' },
    { ...makeSampleTx(STORE_A, 'TX-4', 104), occurred_at: '2026-12-08T00:13:00Z' },
    { ...makeSampleTx(STORE_A, 'TX-2', 102), occurred_at: '2026-12-08T00:11:00Z' },
  ]
  const items = [
    makeSampleItem(STORE_A, 'TX-3', 0, 'Item 3', 'pending', null),
    makeSampleItem(STORE_A, 'TX-1', 0, 'Item 1a', 'pending', null),
    makeSampleItem(STORE_A, 'TX-1', 1, 'Item 1b', 'pending', null),
    makeSampleItem(STORE_A, 'TX-1', 2, 'Item 1c', 'pending', null),
    makeSampleItem(STORE_A, 'TX-4', 0, 'Item 4', 'pending', null),
    makeSampleItem(STORE_A, 'TX-2', 0, 'Item 2', 'pending', null),
  ]

  const bills = buildBills({
    transactions: txs,
    items,
    verifiedMap: new Map(),
    nowMs: Date.parse('2026-12-08T00:14:00Z'),
  })

  // Urutan bills wajib TX-1 -> TX-2 -> TX-3 -> TX-4 meskipun TX-1 lebih tinggi
  assert.deepEqual(
    bills.map((b) => b.transactionCode),
    ['TX-1', 'TX-2', 'TX-3', 'TX-4']
  )

  const grid = buildSequentialGridItems(bills, 3, (b) => 8 + b.items.length * 4)
  assert.deepEqual(
    grid.map((g) => ({ i: g.i, x: g.x, yRow: g.y / 10000 })),
    [
      { i: `${STORE_A}::TX-1`, x: 0, yRow: 0 },
      { i: `${STORE_A}::TX-2`, x: 1, yRow: 0 },
      { i: `${STORE_A}::TX-3`, x: 2, yRow: 0 },
      { i: `${STORE_A}::TX-4`, x: 0, yRow: 1 },
    ]
  )
})
