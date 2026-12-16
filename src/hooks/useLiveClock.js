import { useSyncExternalStore } from 'react'

let currentNowMs = Date.now()
let intervalId = null
const listeners = new Set()

function startClock() {
  if (intervalId !== null) return
  currentNowMs = Date.now()
  intervalId = setInterval(() => {
    currentNowMs = Date.now()
    for (const listener of listeners) {
      listener()
    }
  }, 1000)
}

function stopClock() {
  if (intervalId !== null) {
    clearInterval(intervalId)
    intervalId = null
  }
}

function subscribe(listener) {
  listeners.add(listener)
  if (listeners.size === 1) {
    startClock()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopClock()
    }
  }
}

function getSnapshot() {
  return currentNowMs
}

/**
 * Berlangganan detak jam 1 detik hanya pada komponen daun (jam digital / badge SLA)
 * agar halaman utama, GridLayout, dan daftar kartu tidak ikut re-render tiap detik.
 */
export function useLiveClock(enabled = true) {
  return useSyncExternalStore(
    enabled ? subscribe : () => () => {},
    getSnapshot,
    getSnapshot
  )
}
