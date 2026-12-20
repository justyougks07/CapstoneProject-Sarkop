import { parseTimestampMs } from '../utils/dateTime.js'
import { getBillKey, STATUS_DALAM_PROSES } from '../utils/kdsLogic.js'

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000
const DEFAULT_SERVICE_URL = 'http://localhost:18000'
const REQUEST_TIMEOUT_MS = 5000
const MAX_QUEUE_ORDERS = 200

function hasTimezone(timestamp) {
  return /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp)
}

function getServiceUrl() {
  return (
    import.meta.env?.VITE_ML_SERVICE_URL?.trim() || DEFAULT_SERVICE_URL
  ).replace(/\/+$/, '')
}

// ------------------------------------------------------------------ Legacy POST /predict
export function buildEtaPayload(bill, bills) {
  if (
    typeof bill?.occurredAt !== 'string' ||
    !hasTimezone(bill.occurredAt)
  ) {
    throw new TypeError('Waktu pesanan harus memiliki zona waktu.')
  }

  const orderedAtMs = parseTimestampMs(bill.occurredAt)
  if (orderedAtMs === null) {
    throw new TypeError('Waktu pesanan tidak valid.')
  }

  const queueSize = bills.filter((otherBill) => {
    if (
      otherBill.billKey === bill.billKey ||
      otherBill.storeId !== bill.storeId
    ) {
      return false
    }

    if (
      typeof otherBill.occurredAt !== 'string' ||
      !hasTimezone(otherBill.occurredAt)
    ) {
      return false
    }

    const otherOrderedAtMs = parseTimestampMs(otherBill.occurredAt)
    return (
      otherOrderedAtMs !== null &&
      otherOrderedAtMs >= orderedAtMs - FIFTEEN_MINUTES_MS &&
      otherOrderedAtMs < orderedAtMs
    )
  }).length

  return {
    store_id: bill.storeId,
    ordered_at: new Date(orderedAtMs).toISOString(),
    items: bill.items
      .filter((item) => item.netQuantity > 0)
      .map((item) => ({
        item_name: item.item_name,
        quantity: item.netQuantity,
      })),
    queue_size: queueSize,
    include_message: false,
  }
}

export function parseEtaResponse(status, body) {
  if (status !== 200) {
    throw new Error('Layanan estimasi tidak merespons dengan sukses.')
  }

  if (
    !body ||
    typeof body !== 'object' ||
    !Number.isInteger(body.estimate_minutes) ||
    !Number.isInteger(body.range_min) ||
    !Number.isInteger(body.range_max) ||
    body.range_min < 0 ||
    body.range_max < body.range_min ||
    !['model', 'fallback'].includes(body.method) ||
    typeof body.model_version !== 'string' ||
    typeof body.is_synthetic !== 'boolean' ||
    !Array.isArray(body.warnings) ||
    !body.warnings.every((warning) => typeof warning === 'string') ||
    body.customer_message !== null
  ) {
    throw new Error('Respons layanan estimasi tidak sesuai kontrak.')
  }

  return {
    rangeMin: body.range_min,
    rangeMax: body.range_max,
    isSynthetic: body.is_synthetic,
  }
}

export async function requestEtaEstimate(payload) {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    const response = await fetch(`${getServiceUrl()}/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })

    let body
    try {
      body = await response.json()
    } catch {
      body = null
    }

    return parseEtaResponse(response.status, body)
  } finally {
    clearTimeout(timeoutId)
  }
}

// ------------------------------------------------------------------ v0.5.0 POST /predict-queue
function findCookingStartedAtMs(bill, events = []) {
  if (!Array.isArray(events) || events.length === 0) return null
  let earliest = null
  for (const evt of events) {
    if (
      evt?.store_id !== bill.storeId ||
      String(evt?.transaction_code) !== String(bill.transactionCode) ||
      evt?.to_status !== 'cooking'
    ) {
      continue
    }
    const ts = parseTimestampMs(evt.changed_at)
    if (ts !== null && (earliest === null || ts < earliest)) {
      earliest = ts
    }
  }
  return earliest
}

export function deriveKitchenOrderStatus(bill, events = [], orderedAtMs, nowMs) {
  const activeItems = (bill.items || []).filter(
    (item) => item.netQuantity > 0 && item.status !== 'cancelled'
  )
  const hasCookingProgress = activeItems.some((item) =>
    ['cooking', 'ready', 'done'].includes(item.status)
  )

  if (!hasCookingProgress) {
    return { status: 'waiting', started_at: null }
  }

  const startedMs = findCookingStartedAtMs(bill, events)
  const validStarted =
    startedMs !== null && startedMs >= orderedAtMs && startedMs <= nowMs
      ? new Date(startedMs).toISOString()
      : null

  return { status: 'cooking', started_at: validStarted }
}

export function buildQueuePayloads(
  bills = [],
  { nowMs = Date.now(), events = [], batching = null } = {}
) {
  const byStore = new Map()

  for (const bill of bills) {
    if (bill?.status !== STATUS_DALAM_PROSES) continue
    if (typeof bill.occurredAt !== 'string' || !hasTimezone(bill.occurredAt)) {
      continue
    }
    const orderedAtMs = parseTimestampMs(bill.occurredAt)
    if (orderedAtMs === null) continue

    const items = (bill.items || [])
      .filter((item) => item.netQuantity > 0 && item.status !== 'cancelled')
      .map((item) => ({
        item_name: item.item_name,
        quantity: Math.min(100, Number(item.netQuantity)),
      }))
    if (items.length === 0) continue

    const storeId = String(bill.storeId || '').trim()
    const orderId = String(bill.transactionCode || '').trim()
    if (!storeId || !orderId) continue

    if (!byStore.has(storeId)) {
      byStore.set(storeId, { entries: [], seenIds: new Set(), maxOrderedMs: nowMs })
    }
    const bucket = byStore.get(storeId)
    if (bucket.seenIds.has(orderId) || bucket.entries.length >= MAX_QUEUE_ORDERS) {
      continue
    }
    bucket.seenIds.add(orderId)
    if (orderedAtMs > bucket.maxOrderedMs) {
      bucket.maxOrderedMs = orderedAtMs
    }
    bucket.entries.push({ bill, orderId, orderedAtMs, items })
  }

  const payloads = []
  for (const [storeId, bucket] of byStore.entries()) {
    const effectiveNowMs = Math.max(nowMs, bucket.maxOrderedMs)
    const orders = bucket.entries.map(({ bill, orderId, orderedAtMs, items }) => {
      const { status, started_at } = deriveKitchenOrderStatus(
        bill,
        events,
        orderedAtMs,
        effectiveNowMs
      )
      return {
        order_id: orderId,
        ordered_at: new Date(orderedAtMs).toISOString(),
        items,
        status,
        started_at,
      }
    })

    payloads.push({
      store_id: storeId,
      now: new Date(effectiveNowMs).toISOString(),
      orders,
      batching: batching ?? null,
    })
  }

  return payloads
}

export function parseQueueResponse(
  status,
  body,
  storeId,
  { requestNowMs = null, orderedAtById = null, fetchedAtMs = Date.now() } = {}
) {
  if (status !== 200) {
    throw new Error('Layanan estimasi antrean tidak merespons dengan sukses.')
  }

  if (
    !body ||
    typeof body !== 'object' ||
    !['model', 'fallback', 'simulation', 'none'].includes(body.method) ||
    typeof body.model_version !== 'string' ||
    typeof body.is_synthetic !== 'boolean' ||
    !Number.isInteger(body.kitchen_slots) ||
    !Array.isArray(body.estimates)
  ) {
    throw new Error('Respons layanan estimasi antrean tidak sesuai kontrak.')
  }

  const resultMap = new Map()
  for (const est of body.estimates) {
    if (
      !est ||
      typeof est.order_id !== 'string' ||
      !Number.isInteger(est.estimate_minutes) ||
      !Number.isInteger(est.range_min) ||
      !Number.isInteger(est.range_max) ||
      est.range_min < 0 ||
      est.range_max < est.range_min
    ) {
      throw new Error('Item estimasi antrean tidak sesuai kontrak.')
    }

    const orderedAtMs = orderedAtById?.get(est.order_id) ?? null
    let remainingMinutes = est.estimate_minutes
    let remainingMin = est.range_min
    let remainingMax = est.range_max

    if (
      Number.isFinite(requestNowMs) &&
      Number.isFinite(orderedAtMs)
    ) {
      // range_min/range_max dari /predict-queue adalah total durasi sejak ordered_at.
      // Kurangi dengan elapsed pada requestNowMs agar sisa waktu akurat baik di jam nyata maupun Virtual Clock.
      const elapsedAtRequestMin = Math.max(
        0,
        (requestNowMs - orderedAtMs) / 60000
      )
      remainingMinutes = Math.max(
        1,
        Math.round(est.estimate_minutes - elapsedAtRequestMin)
      )
      remainingMin = Math.max(
        1,
        Math.round(est.range_min - elapsedAtRequestMin)
      )
      remainingMax = Math.max(
        remainingMin,
        Math.round(est.range_max - elapsedAtRequestMin)
      )
    }

    const queueStatus =
      typeof est.queue_status === 'string' ? est.queue_status : null
    const virtualOffsetMin =
      Number.isFinite(requestNowMs) && Number.isFinite(fetchedAtMs)
        ? Math.max(0, (requestNowMs - fetchedAtMs) / 60000)
        : 0

    // Target durasi sejak waktu pesanan masuk (occurred_at):
    // - waiting: durasi antrean + masak murni dari ML (remainingMinutes)
    // - cooking: total durasi dari ML yang sudah dikurangi offset Virtual Clock bila ada
    const targetMinutes =
      queueStatus === 'cooking'
        ? Math.max(1, Math.round(est.estimate_minutes - virtualOffsetMin))
        : remainingMinutes
    const targetMin =
      queueStatus === 'cooking'
        ? Math.max(1, Math.round(est.range_min - virtualOffsetMin))
        : remainingMin
    const targetMax =
      queueStatus === 'cooking'
        ? Math.max(targetMin, Math.round(est.range_max - virtualOffsetMin))
        : remainingMax

    const billKey = getBillKey(storeId, est.order_id)
    resultMap.set(billKey, {
      estimateMinutes: est.estimate_minutes,
      rangeMin: est.range_min,
      rangeMax: est.range_max,
      remainingMinutes,
      remainingMin,
      remainingMax,
      targetMinutes,
      targetMin,
      targetMax,
      requestNowMs: Number.isFinite(requestNowMs) ? requestNowMs : null,
      fetchedAtMs,
      positionInQueue: Number.isInteger(est.position_in_queue)
        ? est.position_in_queue
        : null,
      queueStatus,
      estimatedReadyAt:
        typeof est.estimated_ready_at === 'string' ? est.estimated_ready_at : null,
      batchedWith: Array.isArray(est.batched_with) ? est.batched_with : [],
      isSynthetic: body.is_synthetic,
      kitchenSlots: body.kitchen_slots,
      method: body.method,
    })
  }

  return resultMap
}

export async function requestQueueEstimates(payload) {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  const requestNowMs = parseTimestampMs(payload?.now)
  const orderedAtById = new Map()
  for (const order of payload?.orders || []) {
    const ts = parseTimestampMs(order.ordered_at)
    if (ts !== null) {
      orderedAtById.set(order.order_id, ts)
    }
  }

  try {
    const response = await fetch(`${getServiceUrl()}/predict-queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })

    let body
    try {
      body = await response.json()
    } catch {
      body = null
    }

    return parseQueueResponse(response.status, body, payload.store_id, {
      requestNowMs,
      orderedAtById,
      fetchedAtMs: Date.now(),
    })
  } finally {
    clearTimeout(timeoutId)
  }
}
