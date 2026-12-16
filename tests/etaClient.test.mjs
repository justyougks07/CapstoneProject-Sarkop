import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildEtaPayload,
  parseEtaResponse,
} from '../src/services/etaClient.js'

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
