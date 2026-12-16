import { useCallback, useEffect, useState } from 'react'
import {
  closeDisplaySession,
  DISPLAY_SESSION_STORAGE_KEY,
  loadDisplaySession,
  openNewDisplaySession,
  resumeLastDisplaySession,
  saveDisplaySession,
  updateDisplaySessionScope,
} from '../utils/displaySession.js'

export function useDisplaySession() {
  const [displaySession, setDisplaySession] = useState(() => loadDisplaySession())

  const commitSession = useCallback((updater) => {
    setDisplaySession((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater
      return saveDisplaySession(next)
    })
  }, [])

  // Sinkronisasi status buka/tutup sesi antar tab browser yang sama
  useEffect(() => {
    if (typeof window === 'undefined') return undefined

    const handleStorage = (event) => {
      if (event.key === null || event.key === DISPLAY_SESSION_STORAGE_KEY) {
        setDisplaySession(loadDisplaySession())
      }
    }

    window.addEventListener('storage', handleStorage)
    return () => window.removeEventListener('storage', handleStorage)
  }, [])

  const openSession = useCallback(
    ({ scope, businessDate } = {}) => {
      commitSession((prev) =>
        openNewDisplaySession(prev, {
          scope,
          businessDate,
          nowMs: Date.now(),
        })
      )
    },
    [commitSession]
  )

  const closeSession = useCallback(
    ({ summary } = {}) => {
      commitSession((prev) =>
        closeDisplaySession(prev, {
          summary,
          nowMs: Date.now(),
        })
      )
    },
    [commitSession]
  )

  const resumeLastSession = useCallback(() => {
    commitSession((prev) => resumeLastDisplaySession(prev))
  }, [commitSession])

  const setSessionScope = useCallback(
    (nextScope) => {
      commitSession((prev) => updateDisplaySessionScope(prev, nextScope))
    },
    [commitSession]
  )

  return {
    displaySession,
    openSession,
    closeSession,
    resumeLastSession,
    setSessionScope,
  }
}
