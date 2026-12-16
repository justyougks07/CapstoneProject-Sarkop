import { parseTimestampMs } from '../utils/dateTime.js'

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000
const DEFAULT_SERVICE_URL = 'http://localhost:8000'
const REQUEST_TIMEOUT_MS = 5000

function hasTimezone(timestamp) {
  return /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp)
}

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
  const serviceUrl =
    import.meta.env?.VITE_ML_SERVICE_URL?.trim() || DEFAULT_SERVICE_URL
  const controller = new AbortController()
  const timeoutId = setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT_MS
  )

  try {
    const response = await fetch(
      `${serviceUrl.replace(/\/+$/, '')}/predict`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }
    )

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
