import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBills,
  buildSequentialGridItems,
  buildSmartQueueItems,
  canTransitionItemStatus,
  computeAggregateItemStatus,
  computeBatchUnitTransition,
  computeBillStats,
  computeEventDurations,
  computeItemUnitStatuses,
  computeNextUnitTransition,
  DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD,
  deriveVerifiedMap,
  filterBillsByStatus,
  getItemKey,
  getNextItemStatus,
  getTransitionStepsToDone,
  getUncheckTransitionSteps,
  resolvePreviousUnitStatus,
  sortBillsByOrderTime,
  STATUS_DALAM_PROSES,
  STATUS_FLOW,
  STATUS_SELESAI,
} from '../src/utils/kdsLogic.js'
import {
  closeDisplaySession,
  createDefaultDisplaySession,
  DISPLAY_SESSION_STORAGE_KEY,
  filterBillsByDisplaySession,
  filterEventsBySessionBills,
  loadDisplaySession,
  openNewDisplaySession,
  resumeLastDisplaySession,
  saveDisplaySession,
  SESSION_SCOPE_ALL_TODAY,
  SESSION_SCOPE_SINCE_OPEN,
  updateDisplaySessionScope,
} from '../src/utils/displaySession.js'
import {
  advanceOrderItemNext,
  completeOrderItemDirectly,
  completeTransactionItemsDirectly,
  setOrderItemStatus,
  transitionItemsUnitsBatch,
  UNAUTHORIZED_UPDATE_MESSAGE,
  unverifyOrderItem,
  verifyOrderItem,
} from '../src/services/kdsRepository.js'
import {
  buildCustomerUrl,
  getCustomerStoreId,
  isCustomerRoute,
  resolveAppView,
} from '../src/utils/routeAccess.js'
import { formatCountdown } from '../src/utils/dateTime.js'
import {
  createNextTutorialOrder,
  createTutorialDataset,
  TUTORIAL_STORE_ID,
} from '../src/utils/tutorialDummy.js'
import {
  createCustomerDummyDataset,
  CUSTOMER_DONE_HIDE_SECONDS,
  filterBillsByTableNumber,
  formatMobileTableDisplay,
  getCompletedHideCountdown,
  getCustomerBillEstimate,
  getCustomerItemEstimate,
  getDummyBillEstimate,
  getDummyItemBaseMinutes,
  getDummyItemEstimate,
  matchesTableNumber,
  normalizeTableInput,
  resolveMlBillTiming,
} from '../src/utils/customerEstimate.js'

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

test('3. Semua item aktif done: countdown 10 detik dimulai dari done_at TERBARU', () => {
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
  assert.equal(bills[0].remainingSeconds, 5)
  assert.equal(formatCountdown(bills[0].remainingSeconds), '00:05')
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
    nowMs: Date.parse('2026-12-08T00:11:16Z'),
  })

  assert.equal(billsAfterRefresh[0].status, STATUS_DALAM_PROSES)
  assert.equal(billsAfterRefresh[0].remainingSeconds, 4)
})

test('5. Satu item di-uncheck (done -> ready) sebelum 10 detik: kembali Dalam Proses, verifikasi ulang memakai done_at terbaru', () => {
  const tx = [makeSampleTx()]
  const itemsAfterUncheck = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'done', '2026-12-08T00:11:00Z'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik', 'ready', null),
  ]

  const afterUncheck = buildBills({
    transactions: tx,
    items: itemsAfterUncheck,
    verifiedMap: deriveVerifiedMap(itemsAfterUncheck),
    nowMs: Date.parse('2026-12-08T00:11:14Z'),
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
  assert.equal(afterRecheck[0].remainingSeconds, 5)
})

test('6. Countdown 10 detik mencapai 0 dengan semua item aktif tetap done: bill otomatis tampil Selesai', () => {
  const tx = [makeSampleTx()]
  const items = [
    makeSampleItem(STORE_A, 'TX-001', 0, 'Nasi Beef', 'done', '2026-12-08T00:11:00Z'),
    makeSampleItem(STORE_A, 'TX-001', 1, 'Teh Tarik', 'done', '2026-12-08T00:11:10Z'),
  ]

  const bills = buildBills({
    transactions: tx,
    items,
    verifiedMap: deriveVerifiedMap(items),
    nowMs: Date.parse('2026-12-08T00:11:20Z'),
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
    nowMs: Date.parse('2026-12-08T00:11:04Z'),
  })

  assert.equal(bills.length, 1)
  assert.equal(bills[0].items[0].line_number, 0)
  assert.equal(bills[0].items[0].isVerified, true)
  assert.equal(bills[0].isCountingDown, true)
  assert.equal(bills[0].remainingSeconds, 6)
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

test('13. Guard rute: /kds memerlukan sesi login, /customer terbuka tanpa login', () => {
  assert.equal(isCustomerRoute('/customer'), true)
  assert.equal(isCustomerRoute('/customer/'), true)
  assert.equal(isCustomerRoute('/display'), true)
  assert.equal(isCustomerRoute('/kds'), false)

  // Tanpa sesi -> /kds ke login, /customer & /display tetap ke customer (mode tamu)
  assert.equal(
    resolveAppView({ pathname: '/kds', session: null, authLoading: true }),
    'auth-loading'
  )
  assert.equal(
    resolveAppView({ pathname: '/kds', session: null, authLoading: false }),
    'login'
  )
  assert.equal(
    resolveAppView({ pathname: '/customer', session: null, authLoading: true }),
    'auth-loading'
  )
  assert.equal(
    resolveAppView({ pathname: '/display', session: null, authLoading: false }),
    'customer'
  )
  assert.equal(
    resolveAppView({ pathname: '/customer', session: null, authLoading: false }),
    'customer'
  )

  // Dengan sesi -> tampil sesuai rute ('kds' atau 'customer')
  const session = { user: { id: 'checker-user-id' } }
  assert.equal(
    resolveAppView({ pathname: '/kds', session, authLoading: false }),
    'kds'
  )
  assert.equal(
    resolveAppView({ pathname: '/customer', session, authLoading: false }),
    'customer'
  )
  assert.equal(
    resolveAppView({ pathname: '/display', session, authLoading: false }),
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
  const nowMs = Date.parse('2026-12-08T00:10:15Z') // > 10 detik setelah done_at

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

test('20. buildSequentialGridItems memakai threshold prioritas kiri saat selisih tipis dan lompat ke kolom atas saat selisih jauh', () => {
  // Kasus A: selisih tinggi tipis (TX-1 h=16 vs TX-2/TX-3 h=12, beda 4 <= threshold 6)
  // -> TX-4 tetap masuk kolom paling kiri (col 0, y=16), lalu TX-5 ke col 1 (y=12), TX-6 ke col 2 (y=12)
  const smallDiffBills = [
    { billKey: `${STORE_A}::TX-1`, h: 16 },
    { billKey: `${STORE_A}::TX-2`, h: 12 },
    { billKey: `${STORE_A}::TX-3`, h: 12 },
    { billKey: `${STORE_A}::TX-4`, h: 12 },
    { billKey: `${STORE_A}::TX-5`, h: 12 },
    { billKey: `${STORE_A}::TX-6`, h: 12 },
  ]
  const smallDiffGrid = buildSequentialGridItems(
    smallDiffBills,
    3,
    (b) => b.h,
    DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD
  )
  assert.deepEqual(
    smallDiffGrid.map((g) => ({ i: g.i, x: g.x, y: g.y })),
    [
      { i: `${STORE_A}::TX-1`, x: 0, y: 0 },
      { i: `${STORE_A}::TX-2`, x: 1, y: 0 },
      { i: `${STORE_A}::TX-3`, x: 2, y: 0 },
      { i: `${STORE_A}::TX-4`, x: 0, y: 16 },
      { i: `${STORE_A}::TX-5`, x: 1, y: 12 },
      { i: `${STORE_A}::TX-6`, x: 2, y: 12 },
    ]
  )

  // Kasus B: selisih tinggi besar (TX-1 h=24 vs TX-2/TX-3 h=12, beda 12 > threshold 6)
  // -> TX-4 langsung mengisi ruang kosong teratas paling kiri (col 1, y=12), lalu TX-5 ke col 2 (y=12)
  const largeDiffBills = [
    { billKey: `${STORE_A}::TX-1`, h: 24 },
    { billKey: `${STORE_A}::TX-2`, h: 12 },
    { billKey: `${STORE_A}::TX-3`, h: 12 },
    { billKey: `${STORE_A}::TX-4`, h: 12 },
    { billKey: `${STORE_A}::TX-5`, h: 12 },
  ]
  const largeDiffGrid = buildSequentialGridItems(
    largeDiffBills,
    3,
    (b) => b.h,
    DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD
  )
  assert.deepEqual(
    largeDiffGrid.map((g) => ({ i: g.i, x: g.x, y: g.y })),
    [
      { i: `${STORE_A}::TX-1`, x: 0, y: 0 },
      { i: `${STORE_A}::TX-2`, x: 1, y: 0 },
      { i: `${STORE_A}::TX-3`, x: 2, y: 0 },
      { i: `${STORE_A}::TX-4`, x: 1, y: 12 },
      { i: `${STORE_A}::TX-5`, x: 2, y: 12 },
    ]
  )
})

test('21. buildSequentialGridItems rapat tanpa gap vertikal dan menjaga keseimbangan kolom saat 227 data panjang bervariasi', () => {
  // Simulasikan 227 bill dengan tinggi sangat bervariasi (1..8 item)
  const fakeBills = Array.from({ length: 227 }, (_, idx) => ({
    billKey: `${STORE_A}::TX-${String(idx + 1).padStart(4, '0')}`,
    itemsCount: idx % 3 === 1 ? 8 : (idx % 4) + 1,
  }))

  const getH = (b) => 8 + b.itemsCount * 4
  const layout = buildSequentialGridItems(
    fakeBills,
    3,
    getH,
    DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD
  )
  assert.equal(layout.length, 227)

  // Cek di setiap kolom: tidak ada gap vertikal sama sekali (setiap kartu menempel tepat di bawah kartu sebelumnya)
  const byCol = [[], [], []]
  for (const item of layout) {
    byCol[item.x].push(item)
  }

  const colBottoms = byCol.map((colItems) => {
    let cursorY = 0
    for (const item of colItems) {
      assert.equal(item.y, cursorY, `Tidak boleh ada gap vertikal di kolom ${item.x}`)
      cursorY += item.h
    }
    return cursorY
  })

  // Selisih tinggi antara kolom tertinggi dan terpendek tetap dibatasi (<= tinggi 1 kartu maks + threshold)
  const maxCardH = Math.max(...fakeBills.map(getH))
  const spread = Math.max(...colBottoms) - Math.min(...colBottoms)
  assert.ok(
    spread <= maxCardH + DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD,
    `Selisih kolom (${spread}) harus <= tinggi 1 kartu maks + threshold (${maxCardH + DEFAULT_GRID_LEFT_PRIORITY_THRESHOLD})`
  )
})

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => map.set(key, String(val)),
    removeItem: (key) => map.delete(key),
  }
}

test('22. Manajemen sesi tampilan: buka/tutup manual, tetap terbuka saat refresh, dan menyaring data dengan benar', () => {
  const storage = createMemoryStorage()

  // Kondisi awal sebelum sesi dibuka -> tertutup & data tidak ditampilkan
  const initial = loadDisplaySession(storage)
  assert.equal(initial.isOpen, false)

  const txs = [
    { ...makeSampleTx(STORE_A, 'TX-OLD', 101), occurred_at: '2026-12-16T08:00:00Z' },
    { ...makeSampleTx(STORE_A, 'TX-NEW-1', 102), occurred_at: '2026-12-16T12:05:00Z' },
    { ...makeSampleTx(STORE_A, 'TX-NEW-2', 103), occurred_at: '2026-12-16T12:10:00Z' },
  ]
  const items = [
    makeSampleItem(STORE_A, 'TX-OLD', 0, 'Kopi Pagi', 'pending', null),
    makeSampleItem(STORE_A, 'TX-NEW-1', 0, 'Nasi Sarkop', 'pending', null),
    makeSampleItem(STORE_A, 'TX-NEW-2', 0, 'Teh Tarik', 'done', '2026-12-16T12:12:00Z'),
  ]
  const allBills = buildBills({
    transactions: txs,
    items,
    verifiedMap: deriveVerifiedMap(items),
    nowMs: Date.parse('2026-12-16T12:15:00Z'),
  })
  const allEvents = [
    { id: 1, store_id: STORE_A, transaction_code: 'TX-OLD', line_number: 0 },
    { id: 2, store_id: STORE_A, transaction_code: 'TX-NEW-2', line_number: 0 },
  ]

  // Saat sesi tertutup -> tidak ada bill maupun event yang tampil
  assert.equal(filterBillsByDisplaySession(allBills, initial).length, 0)

  // Buka sesi baru pada 12:00 UTC dengan scope default 'since_open'
  const opened = openNewDisplaySession(initial, {
    scope: SESSION_SCOPE_SINCE_OPEN,
    businessDate: '2026-12-16',
    nowMs: Date.parse('2026-12-16T12:00:00Z'),
  })
  saveDisplaySession(opened, storage)

  // Simulasi refresh halaman: baca ulang dari storage -> sesi HARUS tetap terbuka dengan openedAt sama
  const afterRefresh = loadDisplaySession(storage)
  assert.equal(afterRefresh.isOpen, true)
  assert.equal(afterRefresh.sessionNumber, 1)
  assert.equal(afterRefresh.openedAt, '2026-12-16T12:00:00.000Z')
  assert.equal(afterRefresh.scope, SESSION_SCOPE_SINCE_OPEN)

  const sinceOpenBills = filterBillsByDisplaySession(allBills, afterRefresh)
  assert.deepEqual(
    sinceOpenBills.map((b) => b.transactionCode),
    ['TX-NEW-1', 'TX-NEW-2']
  )
  assert.deepEqual(
    filterEventsBySessionBills(allEvents, sinceOpenBills).map((e) => e.id),
    [2]
  )

  // Ubah cakupan ke Semua Hari Ini -> semua 3 bill tampil, openedAt tetap terjaga
  const allTodaySession = saveDisplaySession(
    updateDisplaySessionScope(afterRefresh, SESSION_SCOPE_ALL_TODAY),
    storage
  )
  assert.equal(allTodaySession.openedAt, '2026-12-16T12:00:00.000Z')
  assert.equal(filterBillsByDisplaySession(allBills, allTodaySession).length, 3)

  // Tutup sesi secara manual -> tersimpan ke storage & simpan ringkasan sesi terakhir
  const closed = saveDisplaySession(
    closeDisplaySession(allTodaySession, {
      summary: computeBillStats(sinceOpenBills),
      nowMs: Date.parse('2026-12-16T14:00:00Z'),
    }),
    storage
  )
  const afterCloseRefresh = loadDisplaySession(storage)
  assert.equal(afterCloseRefresh.isOpen, false)
  assert.equal(filterBillsByDisplaySession(allBills, afterCloseRefresh).length, 0)
  assert.equal(afterCloseRefresh.lastClosedSession?.sessionNumber, 1)
  assert.deepEqual(afterCloseRefresh.lastClosedSession?.summary, {
    total: 2,
    dalamProses: 1,
    selesai: 1,
  })

  // Lanjutkan sesi terakhir (misal tak sengaja tertutup) -> openedAt asli kembali aktif
  const resumed = saveDisplaySession(
    resumeLastDisplaySession(closed),
    storage
  )
  assert.equal(resumed.isOpen, true)
  assert.equal(resumed.sessionNumber, 1)
  assert.equal(resumed.openedAt, '2026-12-16T12:00:00.000Z')

  // Storage rusak -> fallback aman ke default tertutup tanpa error
  storage.setItem(DISPLAY_SESSION_STORAGE_KEY, '{broken json')
  assert.deepEqual(loadDisplaySession(storage), createDefaultDisplaySession())
})

test('23. sortBillsByOrderTime menyusun bill kiri-ke-kanan ketat berdasarkan waktu masuk (terlama dulu) dan nomor struk', () => {
  const txs = [
    { ...makeSampleTx(STORE_A, 'TX-LATE', 210), occurred_at: '2026-12-16T12:20:00Z' },
    { ...makeSampleTx(STORE_A, 'TX-SAME-2', 202), occurred_at: '2026-12-16T12:10:00Z' },
    { ...makeSampleTx(STORE_A, 'TX-DONE-EARLY', 199), occurred_at: '2026-12-16T12:05:00Z' },
    { ...makeSampleTx(STORE_A, 'TX-SAME-1', 201), occurred_at: '2026-12-16T12:10:00Z' },
  ]
  const items = [
    makeSampleItem(STORE_A, 'TX-LATE', 0, 'Menu Late', 'pending', null),
    makeSampleItem(STORE_A, 'TX-SAME-2', 0, 'Menu Same 2', 'pending', null),
    makeSampleItem(STORE_A, 'TX-DONE-EARLY', 0, 'Menu Done', 'done', '2026-12-16T12:06:00Z'),
    makeSampleItem(STORE_A, 'TX-SAME-1', 0, 'Menu Same 1', 'pending', null),
  ]
  const bills = buildBills({
    transactions: txs,
    items,
    verifiedMap: deriveVerifiedMap(items),
    nowMs: Date.parse('2026-12-16T12:25:00Z'),
  })

  const sorted = sortBillsByOrderTime(bills)
  assert.deepEqual(
    sorted.map((b) => ({ code: b.transactionCode, receipt: b.receiptNumber })),
    [
      { code: 'TX-DONE-EARLY', receipt: 199 },
      { code: 'TX-SAME-1', receipt: 201 },
      { code: 'TX-SAME-2', receipt: 202 },
      { code: 'TX-LATE', receipt: 210 },
    ]
  )

  const layout = buildSequentialGridItems(sorted, 3, () => 12)
  assert.deepEqual(
    layout.map((g) => ({ i: g.i, x: g.x, y: g.y })),
    [
      { i: `${STORE_A}::TX-DONE-EARLY`, x: 0, y: 0 },
      { i: `${STORE_A}::TX-SAME-1`, x: 1, y: 0 },
      { i: `${STORE_A}::TX-SAME-2`, x: 2, y: 0 },
      { i: `${STORE_A}::TX-LATE`, x: 0, y: 12 },
    ]
  )
})

test('24. table_number dan customer_name dari pos_transactions diteruskan ke objek bill', () => {
  const tx = [
    {
      ...makeSampleTx(STORE_B, 'TX-GUEST-1', 501),
      table_number: '12',
      customer_name: 'Andi Saputra',
    },
    {
      ...makeSampleTx(STORE_B, 'TX-GUEST-2', 502),
      table_number: null,
      customer_name: '   ',
    },
  ]
  const items = [
    makeSampleItem(STORE_B, 'TX-GUEST-1', 0, 'Nasi Spesial', 'pending', null),
    makeSampleItem(STORE_B, 'TX-GUEST-2', 0, 'Es Teh', 'pending', null),
  ]

  const bills = buildBills({
    transactions: tx,
    items,
    nowMs: Date.parse('2026-12-08T00:15:00Z'),
  })

  const b1 = bills.find((b) => b.transactionCode === 'TX-GUEST-1')
  const b2 = bills.find((b) => b.transactionCode === 'TX-GUEST-2')
  assert.equal(b1.tableNumber, '12')
  assert.equal(b1.customerName, 'Andi Saputra')
  assert.equal(b2.tableNumber, null)
  assert.equal(b2.customerName, null)
})

test('25. Per-unit status replay lewat pos_item_status_events: 4 proses -> 3 proses + 1 dimasak -> dst -> 4 selesai -> undo 1', () => {
  const tx = [makeSampleTx(STORE_B, 'TX-SPLIT', 701)]
  const item = {
    ...makeSampleItem(STORE_B, 'TX-SPLIT', 0, 'Nasi Spesial Sarkop', 'pending', null),
    quantity: 4,
  }

  // Awal: 0 event -> 4x pending dalam 1 grup
  const initialBills = buildBills({ transactions: tx, items: [item], events: [] })
  assert.equal(initialBills[0].totalUnits, 4)
  assert.equal(initialBills[0].doneUnits, 0)
  assert.deepEqual(
    initialBills[0].displayGroups.map((g) => ({ qty: g.qty, status: g.status })),
    [{ qty: 4, status: 'pending' }]
  )

  // Event 1: 1 unit pending -> preparing, lalu Event 2: 1 unit preparing -> cooking
  const events = [
    {
      id: 1,
      store_id: STORE_B,
      transaction_code: 'TX-SPLIT',
      line_number: 0,
      from_status: 'pending',
      to_status: 'preparing',
      changed_at: '2026-12-08T00:11:00Z',
    },
    {
      id: 2,
      store_id: STORE_B,
      transaction_code: 'TX-SPLIT',
      line_number: 0,
      from_status: 'preparing',
      to_status: 'cooking',
      changed_at: '2026-12-08T00:12:00Z',
    },
  ]
  const unitStatuses = computeItemUnitStatuses(
    { ...item, status: 'cooking' },
    events
  )
  assert.deepEqual(unitStatuses, ['cooking', 'pending', 'pending', 'pending'])
  assert.equal(computeAggregateItemStatus(unitStatuses), 'cooking')

  const midBills = buildBills({
    transactions: tx,
    items: [{ ...item, status: 'cooking' }],
    events,
  })
  assert.deepEqual(
    midBills[0].displayGroups.map((g) => ({ qty: g.qty, status: g.status })),
    [
      { qty: 3, status: 'pending' },
      { qty: 1, status: 'cooking' },
    ]
  )

  // Selesaikan 1 unit ke done -> status agregat belum done (tetap aktif), progress 25%
  const { nextUnits, nextAggregateStatus } = computeNextUnitTransition(
    unitStatuses,
    'cooking',
    'done'
  )
  assert.deepEqual(nextUnits, ['done', 'pending', 'pending', 'pending'])
  assert.notEqual(nextAggregateStatus, 'done')

  const oneDoneEvents = [
    ...events,
    {
      id: 3,
      store_id: STORE_B,
      transaction_code: 'TX-SPLIT',
      line_number: 0,
      from_status: 'cooking',
      to_status: 'done',
      changed_at: '2026-12-08T00:13:00Z',
    },
  ]
  const partialDoneBills = buildBills({
    transactions: tx,
    items: [{ ...item, status: nextAggregateStatus }],
    events: oneDoneEvents,
  })
  assert.equal(partialDoneBills[0].doneUnits, 1)
  assert.equal(partialDoneBills[0].progressPercent, 25)
  assert.equal(partialDoneBills[0].allVerified, false)
  assert.deepEqual(
    partialDoneBills[0].displayGroups.map((g) => ({ qty: g.qty, status: g.status })),
    [
      { qty: 3, status: 'pending' },
      { qty: 1, status: 'done' },
    ]
  )

  // Semua 4 unit selesai -> menumpuk kembali jadi 4x done
  const allDoneEvents = [
    ...oneDoneEvents,
    { id: 4, store_id: STORE_B, transaction_code: 'TX-SPLIT', line_number: 0, from_status: 'pending', to_status: 'done', changed_at: '2026-12-08T00:14:00Z' },
    { id: 5, store_id: STORE_B, transaction_code: 'TX-SPLIT', line_number: 0, from_status: 'pending', to_status: 'done', changed_at: '2026-12-08T00:14:01Z' },
    { id: 6, store_id: STORE_B, transaction_code: 'TX-SPLIT', line_number: 0, from_status: 'pending', to_status: 'done', changed_at: '2026-12-08T00:14:02Z' },
  ]
  const allDoneBills = buildBills({
    transactions: tx,
    items: [{ ...item, status: 'done', done_at: '2026-12-08T00:14:02Z' }],
    events: allDoneEvents,
    nowMs: Date.parse('2026-12-08T00:14:10Z'),
  })
  assert.equal(allDoneBills[0].doneUnits, 4)
  assert.equal(allDoneBills[0].allVerified, true)
  assert.deepEqual(
    allDoneBills[0].displayGroups.map((g) => ({ qty: g.qty, status: g.status })),
    [{ qty: 4, status: 'done' }]
  )

  // Undo 1 unit (done -> ready): menjadi 1x ready + 3x done
  const undoEvents = [
    ...allDoneEvents,
    { id: 7, store_id: STORE_B, transaction_code: 'TX-SPLIT', line_number: 0, from_status: 'done', to_status: 'ready', changed_at: '2026-12-08T00:14:12Z' },
  ]
  const undoBills = buildBills({
    transactions: tx,
    items: [{ ...item, status: 'ready', done_at: null }],
    events: undoEvents,
  })
  assert.equal(undoBills[0].doneUnits, 3)
  assert.equal(undoBills[0].allVerified, false)
  assert.deepEqual(
    undoBills[0].displayGroups.map((g) => ({ qty: g.qty, status: g.status })),
    [
      { qty: 1, status: 'ready' },
      { qty: 3, status: 'done' },
    ]
  )
})

test('26. Item dengan payload mirip pada line_number berbeda ditumpuk bila status sama dan dipisah bila status beda', () => {
  const tx = [makeSampleTx(STORE_B, 'TX-STACK', 702)]
  const items = [
    { ...makeSampleItem(STORE_B, 'TX-STACK', 0, 'Es Teh', 'pending', null), item_code: 'TEH-01' },
    { ...makeSampleItem(STORE_B, 'TX-STACK', 1, 'Es Teh', 'pending', null), item_code: 'TEH-01' },
    { ...makeSampleItem(STORE_B, 'TX-STACK', 2, 'Es Teh', 'preparing', null), item_code: 'TEH-01' },
  ]

  const bills = buildBills({ transactions: tx, items, events: [] })
  assert.deepEqual(
    bills[0].displayGroups.map((g) => ({
      name: g.item_name,
      qty: g.qty,
      status: g.status,
    })),
    [
      { name: 'Es Teh', qty: 2, status: 'pending' },
      { name: 'Es Teh', qty: 1, status: 'preparing' },
    ]
  )
})

test('27. Swipe kiri mundur di semua tahap (append event + urut timestamp) & smart undo lompatan pending -> done', () => {
  const normalHistory = [
    { id: 1, from_status: 'pending', to_status: 'preparing', changed_at: '2026-12-17T01:00:01Z' },
    { id: 2, from_status: 'preparing', to_status: 'cooking', changed_at: '2026-12-17T01:00:02Z' },
    { id: 3, from_status: 'cooking', to_status: 'ready', changed_at: '2026-12-17T01:00:03Z' },
    { id: 4, from_status: 'ready', to_status: 'done', changed_at: '2026-12-17T01:00:04Z' },
  ]

  // Mundur bertahap penuh dari done sampai pending (meskipun ada event mundur terbaru)
  assert.equal(resolvePreviousUnitStatus('done', normalHistory), 'ready')
  const afterUndo1 = [
    ...normalHistory,
    { id: 5, from_status: 'done', to_status: 'ready', changed_at: '2026-12-17T01:00:05Z' },
  ]
  assert.equal(resolvePreviousUnitStatus('ready', afterUndo1), 'cooking')
  const afterUndo2 = [
    ...afterUndo1,
    { id: 6, from_status: 'ready', to_status: 'cooking', changed_at: '2026-12-17T01:00:06Z' },
  ]
  assert.equal(resolvePreviousUnitStatus('cooking', afterUndo2), 'preparing')
  const afterUndo3 = [
    ...afterUndo2,
    { id: 7, from_status: 'cooking', to_status: 'preparing', changed_at: '2026-12-17T01:00:07Z' },
  ]
  assert.equal(resolvePreviousUnitStatus('preparing', afterUndo3), 'pending')
  assert.equal(resolvePreviousUnitStatus('pending', afterUndo3), null)

  // Smart undo: jika barusan lompat langsung pending -> done (salah swipe kanan), kembali ke pending
  const jumpHistory = [
    { id: 10, from_status: 'pending', to_status: 'done', changed_at: '2026-12-17T01:05:00Z' },
  ]
  assert.equal(resolvePreviousUnitStatus('done', jumpHistory), 'pending')

  // Re-stacking: 4x item -> 1 ke preparing (3+1) -> swipe kiri preparing -> pending -> kembali 4x pending
  const tx = [makeSampleTx(STORE_B, 'TX-BACK', 703)]
  const item = {
    ...makeSampleItem(STORE_B, 'TX-BACK', 0, 'Nasi Telur', 'pending', null),
    quantity: 4,
  }
  const restackEvents = [
    { id: 20, store_id: STORE_B, transaction_code: 'TX-BACK', line_number: 0, from_status: 'pending', to_status: 'preparing', changed_at: '2026-12-17T01:10:00Z' },
    { id: 21, store_id: STORE_B, transaction_code: 'TX-BACK', line_number: 0, from_status: 'preparing', to_status: 'pending', changed_at: '2026-12-17T01:10:05Z' },
  ]
  const bills = buildBills({ transactions: tx, items: [item], events: restackEvents })
  assert.deepEqual(
    bills[0].displayGroups.map((g) => ({ qty: g.qty, status: g.status })),
    [{ qty: 4, status: 'pending' }]
  )
})

test('28. Menu Hold: computeBatchUnitTransition & transitionItemsUnitsBatch memindahkan banyak unit sekaligus dalam 1 batch INSERT', async () => {
  // 4x pending -> batch semua ke cooking
  const allToCooking = computeBatchUnitTransition(
    ['pending', 'pending', 'pending', 'pending'],
    'pending',
    'cooking',
    4
  )
  assert.equal(allToCooking.transitions.length, 4)
  assert.deepEqual(allToCooking.nextUnits, ['cooking', 'cooking', 'cooking', 'cooking'])
  assert.equal(allToCooking.nextAggregateStatus, 'cooking')

  // Campuran (3x pending + 1x cooking) -> batch hanya grup pending ke done (unit cooking tetap)
  const partialBatch = computeBatchUnitTransition(
    ['cooking', 'pending', 'pending', 'pending'],
    'pending',
    'done',
    3
  )
  assert.equal(partialBatch.transitions.length, 3)
  assert.deepEqual(partialBatch.nextUnits, ['cooking', 'done', 'done', 'done'])
  assert.equal(partialBatch.nextAggregateStatus, 'cooking')

  // Semua 4 unit langsung selesai -> aggregate menjadi 'done'
  const allToDone = computeBatchUnitTransition(
    ['pending', 'pending', 'pending', 'pending'],
    'pending',
    'done',
    4
  )
  assert.equal(allToDone.transitions.length, 4)
  assert.equal(allToDone.nextAggregateStatus, 'done')

  // Uji transitionItemsUnitsBatch mengirim 1 batch INSERT event + UPDATE agregat per line_number
  const insertBatches = []
  const itemUpdates = []
  let seqId = 100
  const mockBatchClient = {
    from(table) {
      let currentUpdate = null
      let currentLine = null
      const chain = {
        insert(payload) {
          insertBatches.push(payload)
          return {
            select() {
              const rows = payload.map((row) => ({ ...row, id: ++seqId }))
              return Promise.resolve({ data: rows, error: null })
            },
          }
        },
        update(payload) {
          currentUpdate = payload
          return chain
        },
        eq(col, val) {
          if (col === 'line_number') currentLine = val
          return chain
        },
        select() {
          if (table === 'pos_transaction_items' && currentUpdate) {
            itemUpdates.push({ line_number: currentLine, ...currentUpdate })
            return Promise.resolve({
              data: [
                {
                  line_number: currentLine,
                  status: currentUpdate.status,
                  done_at: currentUpdate.done_at,
                },
              ],
              error: null,
            })
          }
          return Promise.resolve({ data: [], error: null })
        },
      }
      return chain
    },
  }

  const res = await transitionItemsUnitsBatch({
    storeId: STORE_B,
    transactionCode: 'TX-HOLD',
    entries: [
      {
        item: { itemKey: `${STORE_B}::TX-HOLD::0`, line_number: 0 },
        unitTransitions: [
          { fromStatus: 'pending', toStatus: 'done' },
          { fromStatus: 'pending', toStatus: 'done' },
          { fromStatus: 'pending', toStatus: 'done' },
          { fromStatus: 'pending', toStatus: 'done' },
        ],
        nextAggregateStatus: 'done',
      },
    ],
    client: mockBatchClient,
  })

  assert.equal(insertBatches.length, 1)
  assert.equal(insertBatches[0].length, 4)
  assert.equal(res.events.length, 4)
  assert.equal(itemUpdates.length, 1)
  assert.equal(itemUpdates[0].status, 'done')
  assert.ok(typeof itemUpdates[0].done_at === 'string')
})

test('29. Mode Tutorial menghasilkan dataset dummy valid (3 bill, multi-qty, pre-split) dan spawn pesanan baru', () => {
  const nowMs = Date.parse('2026-12-17T02:00:00Z')
  const dataset = createTutorialDataset({
    nowMs,
    storeTimeZone: 'UTC',
  })

  const bills = buildBills({
    transactions: dataset.transactions,
    items: dataset.items,
    events: dataset.events,
    verifiedMap: deriveVerifiedMap(dataset.items),
    nowMs,
  })

  assert.equal(bills.length, 3)
  assert.equal(bills[0].storeId, TUTORIAL_STORE_ID)

  // Bill #101 punya 4x Nasi Spesial Sarkop (pending) + 2x Es Teh Manis
  const bill101 = bills.find((b) => b.receiptNumber === 101)
  assert.equal(bill101.tableNumber, '04')
  assert.equal(bill101.customerName, 'Andi Pratama')
  assert.equal(bill101.totalUnits, 6)
  assert.equal(bill101.displayGroups[0].qty, 4)
  assert.equal(bill101.displayGroups[0].status, 'pending')

  // Bill #102 punya 2x Kopi Susu yang sudah terpecah via event (1 preparing + 1 cooking)
  const bill102 = bills.find((b) => b.receiptNumber === 102)
  const kopiGroups = bill102.displayGroups.filter((g) =>
    g.item_name.includes('Kopi Susu')
  )
  assert.deepEqual(
    kopiGroups.map((g) => ({ qty: g.qty, status: g.status })),
    [
      { qty: 1, status: 'preparing' },
      { qty: 1, status: 'cooking' },
    ]
  )

  // Spawn pesanan dummy baru (#104)
  const spawned = createNextTutorialOrder({
    receiptNumber: dataset.nextReceiptNumber,
    nowMs,
    storeTimeZone: 'UTC',
  })
  assert.equal(spawned.transaction.receipt_number, 104)
  assert.equal(spawned.transaction.store_id, TUTORIAL_STORE_ID)
  assert.ok(spawned.items.length >= 2)
})

test('30. Estimasi dummy Customer Display deterministik per menu, status item, dan dataset preview', () => {
  // Menu dikenal memakai estimasi tetap
  assert.equal(
    getDummyItemBaseMinutes('Nasi Goreng Rempah Beef Shortplate', '02 NASI GORENG'),
    12
  )
  assert.equal(getDummyItemBaseMinutes('Air Mineral', '07 MINUMAN'), 2)

  // Menu baru di luar tabel tetap deterministik
  const unknownA = getDummyItemBaseMinutes('Es Matcha Latte', 'Minuman')
  const unknownB = getDummyItemBaseMinutes('Es Matcha Latte', 'Minuman')
  assert.equal(unknownA, unknownB)
  assert.ok(unknownA >= 2 && unknownA <= 5)

  // Mapping status item ke label ramah pelanggan
  const cookingEst = getDummyItemEstimate({
    item_name: 'Nasi Goreng Rempah Beef Shortplate',
    status: 'cooking',
  })
  assert.equal(cookingEst.timeLabel, '± 12 mnt')
  assert.equal(cookingEst.statusLabel, 'Sedang Dimasak')
  assert.equal(cookingEst.statusTone, 'process')

  const doneEst = getDummyItemEstimate({
    item_name: 'Kosu Butterscotch',
    status: 'done',
  })
  assert.equal(doneEst.timeLabel, '0 mnt')
  assert.equal(doneEst.statusLabel, 'Selesai')
  assert.equal(doneEst.statusTone, 'ready')

  // Dataset dummy preview berisi 8 bill (#8546-#8553) dengan nomor meja & nama pemesan
  const nowMs = Date.parse('2026-12-17T04:00:00Z')
  const dummy = createCustomerDummyDataset({ nowMs, storeTimeZone: 'UTC' })
  assert.equal(dummy.bills.length, 8)
  const bill8546 = dummy.bills.find((b) => b.receiptNumber === 8546)
  const bill8552 = dummy.bills.find((b) => b.receiptNumber === 8552)
  assert.ok(bill8546)
  assert.ok(bill8552)
  assert.equal(bill8546.tableNumber, '04')
  assert.equal(bill8546.customerName, 'Andi Pratama')
  assert.equal(bill8552.tableNumber, '05')
  assert.equal(bill8552.customerName, 'Fajar Nugroho')
  assert.equal(bill8552.status, STATUS_SELESAI)

  const lateBillEst = getDummyBillEstimate(bill8546, 960)
  assert.equal(lateBillEst.barTier, 'late')
  assert.equal(lateBillEst.showDot, true)

  const doneBillEst = getDummyBillEstimate(bill8552, 460)
  assert.equal(doneBillEst.barTier, 'safe')
  assert.equal(doneBillEst.pillText, 'Selesai')

  // Countdown 1 menit (60 detik) setelah pesanan Selesai -> otomatis hilang setelah habis
  assert.equal(CUSTOMER_DONE_HIDE_SECONDS, 60)
  const cdActive = getCompletedHideCountdown(bill8552, nowMs)
  assert.equal(cdActive.isDoneBill, true)
  assert.equal(cdActive.isExpired, false)
  assert.equal(cdActive.remainingSeconds, 55)

  // 55 detik kemudian (tepat 60 detik sejak selesai) -> otomatis hilang (isExpired = true)
  const cdExpired = getCompletedHideCountdown(bill8552, nowMs + 55_000)
  assert.equal(cdExpired.remainingSeconds, 0)
  assert.equal(cdExpired.isExpired, true)

  // Bill yang masih Dalam Proses tidak pernah expired
  const cdInProcess = getCompletedHideCountdown(bill8546, nowMs + 120_000)
  assert.equal(cdInProcess.isDoneBill, false)
  assert.equal(cdInProcess.isExpired, false)
})

test('31. getCustomerBillEstimate memakai prediksi ML jika tersedia dan fallback mulus saat offline', () => {
  const nowMs = Date.parse('2026-12-17T10:00:00Z')
  const dataset = createCustomerDummyDataset({
    nowMs,
    storeTimeZone: 'UTC',
  })
  const activeBill = dataset.bills.find((b) => b.status === STATUS_DALAM_PROSES)
  assert.ok(activeBill)

  // Saat ml-service offline (null) -> fallback identik dengan getDummyBillEstimate
  const fallback = getCustomerBillEstimate(activeBill, 120, null)
  assert.equal(fallback.source, 'fallback')
  assert.equal(
    fallback.pillText,
    getDummyBillEstimate(activeBill, 120).pillText
  )

  // Saat ml-service mengembalikan estimasi 10–14 mnt dan sudah berjalan 3 menit -> sisa 7–11 mnt
  const liveMl = getCustomerBillEstimate(activeBill, 180, {
    rangeMin: 10,
    rangeMax: 14,
    isSynthetic: true,
  })
  assert.equal(liveMl.source, 'ml')
  assert.equal(liveMl.pillText, '7–11 mnt')
  assert.equal(liveMl.subtitleText, 'ML: 10–14 mnt')
  assert.equal(liveMl.barTier, 'safe')

  // Jika sudah melewati rangeMax (15 menit berlalu) -> tier late & sisa clamp minimal ± 1 mnt
  const overdueMl = getCustomerBillEstimate(activeBill, 15 * 60, {
    rangeMin: 10,
    rangeMax: 14,
    isSynthetic: true,
  })
  assert.equal(overdueMl.pillText, '± 1 mnt')
  assert.equal(overdueMl.barTier, 'late')
  assert.equal(overdueMl.pillTier, 'late')
})

test('32. Filter nomor meja mode mobile QR mencocokkan variasi input dan mengisolasi bill per meja', () => {
  assert.equal(normalizeTableInput('04'), '4')
  assert.equal(normalizeTableInput('Meja 04'), '4')
  assert.equal(normalizeTableInput('meja 4'), '4')
  assert.equal(normalizeTableInput('#4'), '4')
  assert.equal(normalizeTableInput('TakeAway'), 'take away')
  assert.equal(normalizeTableInput('take-away'), 'take away')
  assert.equal(normalizeTableInput('   '), '')

  assert.equal(formatMobileTableDisplay('04'), 'Meja 04')
  assert.equal(formatMobileTableDisplay('Meja 12'), 'Meja 12')
  assert.equal(formatMobileTableDisplay('takeaway'), 'Take Away')

  const nowMs = Date.parse('2026-12-17T04:00:00Z')
  const dummy = createCustomerDummyDataset({ nowMs, storeTimeZone: 'UTC' })

  const meja4Bills = filterBillsByTableNumber(dummy.bills, '4')
  assert.equal(meja4Bills.length, 1)
  assert.equal(meja4Bills[0].receiptNumber, 8546)

  const meja04Prefixed = filterBillsByTableNumber(dummy.bills, 'Meja 04')
  assert.equal(meja04Prefixed.length, 1)
  assert.equal(meja04Prefixed[0].receiptNumber, 8546)

  const takeAwayBills = filterBillsByTableNumber(dummy.bills, 'takeaway')
  assert.equal(takeAwayBills.length, 1)
  assert.equal(takeAwayBills[0].receiptNumber, 8548)

  assert.equal(matchesTableNumber({ table_number: '04' }, '14'), false)
  assert.equal(filterBillsByTableNumber(dummy.bills, '99').length, 0)
  assert.equal(filterBillsByTableNumber(dummy.bills, '').length, 0)
})

test('33. Rute /, /portal, dan /dashboard selalu dapat diakses tanpa sesi login', () => {
  assert.equal(
    resolveAppView({ pathname: '/', session: null, authLoading: false }),
    'portal'
  )
  assert.equal(
    resolveAppView({ pathname: '/portal', session: null, authLoading: false }),
    'portal'
  )
  assert.equal(
    resolveAppView({ pathname: '/portal/', session: null, authLoading: true }),
    'portal'
  )
  assert.equal(
    resolveAppView({ pathname: '/dashboard', session: null, authLoading: false }),
    'dashboard'
  )
  assert.equal(
    resolveAppView({
      pathname: '/portal',
      session: { user: { id: 'u1' } },
      authLoading: false,
    }),
    'portal'
  )
})

test('34. getCustomerItemEstimate menambah waktu tunggu antrean dari /predict-queue secara dinamis', () => {
  const nowMs = Date.parse('2026-12-19T10:22:00Z')
  const bill = {
    status: STATUS_DALAM_PROSES,
    displayGroups: [
      { item_name: 'Nasi Beef Shortplate - Normal', qty: 1, status: 'pending' },
      { item_name: 'Air Mineral', qty: 1, status: 'pending' },
      { item_name: 'Telur', qty: 1, status: 'done' },
    ],
  }
  // Bill di antrean padat: sisa 22-28 mnt (mid 25), item terberat base ~11 mnt -> queueWait ~14 mnt
  const busyMl = {
    rangeMin: 22,
    rangeMax: 28,
    remainingMin: 22,
    remainingMax: 28,
    fetchedAtMs: nowMs,
    positionInQueue: 9,
    queueStatus: 'waiting',
    isSynthetic: false,
  }

  const baseNasi = getDummyItemEstimate(bill.displayGroups[0])
  const dynNasi = getCustomerItemEstimate(bill.displayGroups[0], bill, busyMl, nowMs)
  const dynDrink = getCustomerItemEstimate(bill.displayGroups[1], bill, busyMl, nowMs)
  const dynDone = getCustomerItemEstimate(bill.displayGroups[2], bill, busyMl, nowMs)

  assert.ok(dynNasi.remainingMinutes > baseNasi.remainingMinutes)
  assert.ok(dynNasi.remainingMinutes <= busyMl.remainingMax)
  assert.ok(dynDrink.remainingMinutes > getDummyItemEstimate(bill.displayGroups[1]).remainingMinutes)
  assert.equal(dynDone.isDone, true)
})

test('35. Estimasi KDS & Customer Display berkurang sesuai waktu berlalu sejak pesanan masuk dan menjadi merah saat lewat target', () => {
  const orderedAtMs = Date.parse('2026-12-19T10:28:00Z')
  const bill = {
    status: STATUS_DALAM_PROSES,
    occurredAtMs: orderedAtMs,
    displayGroups: [
      { item_name: 'Nasi Beef Shortplate - Normal', qty: 1, status: 'pending' },
      { item_name: 'Air Mineral', qty: 1, status: 'pending' },
    ],
  }
  const mlQueueEst = {
    estimateMinutes: 24,
    rangeMin: 22,
    rangeMax: 27,
    remainingMinutes: 11,
    remainingMin: 9,
    remainingMax: 14,
    targetMinutes: 11,
    targetMin: 9,
    targetMax: 14,
    positionInQueue: 1,
    queueStatus: 'waiting',
    isSynthetic: false,
  }

  // 4 menit setelah pesanan masuk -> KDS sisa 07:00 (420s), Customer Display sisa 5-10 mnt
  const t4 = resolveMlBillTiming(mlQueueEst, 4 * 60)
  assert.equal(t4.remainingSeconds, 7 * 60)
  assert.equal(t4.isOverdue, false)
  const cd4 = getCustomerBillEstimate(bill, 4 * 60, mlQueueEst)
  assert.equal(cd4.pillText, '5–10 mnt')
  assert.equal(cd4.isOverdue, false)

  // 13 menit 12 detik setelah pesanan masuk -> KDS lewat -132s (+02:12 merah), Customer Display late
  const t13 = resolveMlBillTiming(mlQueueEst, 13 * 60 + 12)
  assert.equal(t13.remainingSeconds, -132)
  assert.equal(t13.isOverdue, true)
  const cd13 = getCustomerBillEstimate(bill, 13 * 60 + 12, mlQueueEst)
  assert.equal(cd13.barTier, 'late')
  assert.equal(cd13.pillTier, 'late')
  assert.equal(cd13.isOverdue, true)

  // Per-item juga ikut berkurang seiring waktu berlalu (tidak statis di 14 mnt)
  const itemAtStart = getCustomerItemEstimate(
    bill.displayGroups[0],
    bill,
    mlQueueEst,
    orderedAtMs
  )
  const itemAt13m = getCustomerItemEstimate(
    bill.displayGroups[0],
    bill,
    mlQueueEst,
    orderedAtMs + 13 * 60_000
  )
  assert.ok(itemAt13m.remainingMinutes < itemAtStart.remainingMinutes)
  assert.equal(itemAt13m.remainingMinutes, 1)
})

test('36. Rute /customer/{storeId} terbuka tanpa login dan membaca store id dari path', () => {
  assert.equal(isCustomerRoute('/customer/store-01'), true)
  assert.equal(isCustomerRoute('/display/store-01/'), true)
  assert.equal(isCustomerRoute('/customer/a/b'), false)
  assert.equal(getCustomerStoreId('/customer/store-01'), 'store-01')
  assert.equal(getCustomerStoreId('/customer/store%2001/'), 'store 01')
  assert.equal(getCustomerStoreId('/customer'), null)
  assert.equal(
    resolveAppView({ pathname: '/customer/store-01', session: null, authLoading: false }),
    'customer'
  )
  assert.equal(
    buildCustomerUrl({ origin: 'https://sarkop.app/', storeId: 'store 01', table: ' 04 ' }),
    'https://sarkop.app/customer/store%2001?meja=04'
  )
  assert.equal(
    buildCustomerUrl({ origin: 'https://sarkop.app', storeId: 'abc' }),
    'https://sarkop.app/customer/abc'
  )
})
