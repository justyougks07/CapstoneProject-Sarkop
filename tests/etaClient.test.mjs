import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildEtaPayload,
  buildQueuePayloads,
  parseEtaResponse,
  parseQueueResponse,
} from '../src/services/etaClient.js'
import { STATUS_DALAM_PROSES, STATUS_SELESAI } from '../src/utils/kdsLogic.js'

const STORE_A = 'store-a'
const STORE_B = 'store-b'

function makeBill({
  storeId = STORE_A,
  transactionCode = 'TX-001',
  occurredAt = '2026-12-15T12:15:00+08:00',
  items = [],
} = {}) {
  return {
    billKey: `${storeId}::${transactionCode}`,
    storeId,
    transactionCode,
    occurredAt,
    items,
  }
}

test('buildEtaPayload membuang item dengan netQuantity nol', () => {
  const bill = makeBill({
    items: [
      { item_name: 'Nasi Goreng', netQuantity: 2 },
      { item_name: 'Item diretur', netQuantity: 0 },
    ],
  })

  assert.deepEqual(buildEtaPayload(bill, [bill]), {
    store_id: STORE_A,
    ordered_at: '2026-12-15T04:15:00.000Z',
    items: [{ item_name: 'Nasi Goreng', quantity: 2 }],
    queue_size: 0,
    include_message: false,
  })
})

test('buildEtaPayload menghitung antrean 15 menit sebelumnya di store yang sama', () => {
  const target = makeBill()
  const bills = [
    target,
    makeBill({
      transactionCode: 'TX-002',
      occurredAt: '2026-12-15T12:00:00+08:00',
    }),
    makeBill({
      transactionCode: 'TX-001',
      storeId: STORE_B,
      occurredAt: '2026-12-15T12:10:00+08:00',
    }),
    makeBill({
      transactionCode: 'TX-003',
      occurredAt: '2026-12-15T12:15:00+08:00',
    }),
    makeBill({
      transactionCode: 'TX-004',
      occurredAt: '2026-12-15T11:59:59+08:00',
    }),
    makeBill({
      transactionCode: 'TX-005',
      occurredAt: '2026-12-15T12:16:00+08:00',
    }),
  ]

  assert.equal(buildEtaPayload(target, bills).queue_size, 1)
})

test('parseEtaResponse menolak status gagal dan body yang tidak sesuai kontrak', () => {
  const validBody = {
    estimate_minutes: 12,
    range_min: 10,
    range_max: 14,
    method: 'model',
    model_version: 'eta-test',
    is_synthetic: true,
    warnings: [],
    customer_message: null,
  }

  assert.throws(() => parseEtaResponse(503, validBody))
  assert.throws(() =>
    parseEtaResponse(200, { ...validBody, range_max: '14' })
  )
  assert.deepEqual(parseEtaResponse(200, validBody), {
    rangeMin: 10,
    rangeMax: 14,
    isSynthetic: true,
  })
})

test('buildEtaPayload menolak waktu pesanan tanpa zona waktu', () => {
  const bill = makeBill({ occurredAt: '2026-12-15T12:15:00' })
  assert.throws(() => buildEtaPayload(bill, [bill]))
})

test('buildQueuePayloads mengelompokkan bill aktif per store dan memetakan status cooking + started_at', () => {
  const nowMs = Date.parse('2026-12-15T04:20:00Z')
  const bills = [
    {
      ...makeBill({
        storeId: STORE_A,
        transactionCode: 'TX-101',
        occurredAt: '2026-12-15T12:10:00+08:00',
        items: [
          { item_name: 'Nasi Beef Shortplate', netQuantity: 2, status: 'cooking' },
          { item_name: 'Batal', netQuantity: 1, status: 'cancelled' },
        ],
      }),
      status: STATUS_DALAM_PROSES,
    },
    {
      ...makeBill({
        storeId: STORE_A,
        transactionCode: 'TX-102',
        occurredAt: '2026-12-15T12:15:00+08:00',
        items: [{ item_name: 'Indomie Goreng', netQuantity: 1, status: 'preparing' }],
      }),
      status: STATUS_DALAM_PROSES,
    },
    {
      ...makeBill({
        storeId: STORE_A,
        transactionCode: 'TX-DONE',
        occurredAt: '2026-12-15T12:00:00+08:00',
        items: [{ item_name: 'Air Mineral', netQuantity: 1, status: 'done' }],
      }),
      status: STATUS_SELESAI,
    },
    {
      ...makeBill({
        storeId: STORE_B,
        transactionCode: 'TX-201',
        occurredAt: '2026-12-15T12:18:00+08:00',
        items: [{ item_name: 'Nasi Kuning', netQuantity: 1, status: 'pending' }],
      }),
      status: STATUS_DALAM_PROSES,
    },
  ]

  const events = [
    {
      store_id: STORE_A,
      transaction_code: 'TX-101',
      to_status: 'cooking',
      changed_at: '2026-12-15T04:12:00Z',
    },
  ]

  const payloads = buildQueuePayloads(bills, { nowMs, events })
  assert.equal(payloads.length, 2)

  const storeA = payloads.find((p) => p.store_id === STORE_A)
  assert.equal(storeA.orders.length, 2)
  assert.equal(storeA.orders[0].order_id, 'TX-101')
  assert.equal(storeA.orders[0].status, 'cooking')
  assert.equal(storeA.orders[0].started_at, '2026-12-15T04:12:00.000Z')
  assert.deepEqual(storeA.orders[0].items, [
    { item_name: 'Nasi Beef Shortplate', quantity: 2 },
  ])
  assert.equal(storeA.orders[1].status, 'waiting')
  assert.equal(storeA.orders[1].started_at, null)
})

test('parseQueueResponse memetakan estimasi per billKey dan menolak kontrak tidak valid', () => {
  const valid = {
    method: 'model',
    model_version: 'eta-queue-20261219',
    is_synthetic: false,
    kitchen_slots: 8,
    warnings: [],
    held_order_ids: [],
    estimates: [
      {
        order_id: 'TX-101',
        position_in_queue: 1,
        queue_status: 'cooking',
        estimate_minutes: 9,
        range_min: 7,
        range_max: 11,
        estimated_ready_at: '2026-12-15T04:19:00Z',
        batched_with: [],
        status_source: 'input',
      },
    ],
  }

  assert.throws(() => parseQueueResponse(503, valid, STORE_A))
  const map = parseQueueResponse(200, valid, STORE_A)
  const est = map.get(`${STORE_A}::TX-101`)
  assert.equal(est.estimateMinutes, 9)
  assert.equal(est.rangeMin, 7)
  assert.equal(est.rangeMax, 11)
  assert.equal(est.positionInQueue, 1)
  assert.equal(est.queueStatus, 'cooking')
  assert.equal(est.kitchenSlots, 8)
  assert.equal(est.isSynthetic, false)
})

test('parseQueueResponse menghitung remainingMin/Max akurat pada Virtual Clock 30x (tidak terbalik)', () => {
  // Simulasi kasus nyata: #1266 masuk 10:28 UTC, #1274 masuk 11:14 UTC, requestNow = 11:14 UTC
  const requestNowMs = Date.parse('2026-12-19T11:14:57Z')
  const orderedAtById = new Map([
    ['TX-1266', Date.parse('2026-12-19T10:28:19Z')], // elapsed 46.6 mnt pada Virtual Clock
    ['TX-1274', Date.parse('2026-12-19T11:14:57Z')], // elapsed 0 mnt
  ])
  const body = {
    method: 'simulation',
    model_version: 'eta-queue-20261219',
    is_synthetic: false,
    kitchen_slots: 8,
    warnings: [],
    held_order_ids: [],
    estimates: [
      {
        order_id: 'TX-1266',
        position_in_queue: 1,
        queue_status: 'waiting',
        estimate_minutes: 58,
        range_min: 55,
        range_max: 61,
        estimated_ready_at: '2026-12-19T11:26:00Z',
        batched_with: [],
        status_source: 'input',
      },
      {
        order_id: 'TX-1274',
        position_in_queue: 9,
        queue_status: 'waiting',
        estimate_minutes: 18,
        range_min: 15,
        range_max: 21,
        estimated_ready_at: '2026-12-19T11:33:00Z',
        batched_with: [],
        status_source: 'input',
      },
    ],
  }

  const map = parseQueueResponse(200, body, STORE_A, {
    requestNowMs,
    orderedAtById,
    fetchedAtMs: Date.parse('2026-12-19T10:22:00Z'),
  })

  const first = map.get(`${STORE_A}::TX-1266`)
  const ninth = map.get(`${STORE_A}::TX-1274`)
  assert.equal(first.remainingMin, 8)
  assert.equal(first.remainingMax, 14)
  assert.equal(ninth.remainingMin, 15)
  assert.equal(ninth.remainingMax, 21)
  assert.ok(first.remainingMinutes < ninth.remainingMinutes)
})
