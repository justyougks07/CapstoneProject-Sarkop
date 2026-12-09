import { STATUS_SELESAI } from './kdsLogic.js'

export const SLA_WARN_SECONDS = 7 * 60
export const SLA_TARGET_SECONDS = 12 * 60

export function getElapsedSeconds(bill, nowMs) {
  if (!bill.occurredAtMs) return 0
  const endMs =
    bill.status === STATUS_SELESAI && bill.verificationCompletedAtMs
      ? bill.verificationCompletedAtMs
      : nowMs
  return Math.max(0, Math.floor((endMs - bill.occurredAtMs) / 1000))
}

export function getSlaTier(elapsedSeconds, isCompleted) {
  if (isCompleted) return 'safe'
  if (elapsedSeconds >= SLA_TARGET_SECONDS) return 'late'
  if (elapsedSeconds >= SLA_WARN_SECONDS) return 'warn'
  return 'safe'
}

export function formatElapsedSla(elapsedSeconds) {
  const safe = Math.max(0, Math.floor(elapsedSeconds))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}
