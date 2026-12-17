import { useCallback, useEffect, useRef, useState } from 'react'
import { isSupabaseConfigured, supabase } from './lib/supabaseClient.js'
import CustomerDisplayPage from './pages/CustomerDisplayPage.jsx'
import KdsLoginPage from './pages/KdsLoginPage.jsx'
import KdsPage from './pages/KdsPage.jsx'
import { isCustomerRoute, resolveAppView } from './utils/routeAccess.js'
import './styles/kds.css'

export default function App() {
  const pathname =
    typeof window !== 'undefined' ? window.location.pathname : '/'

  const [session, setSession] = useState(null)
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured)
  const [authNotice, setAuthNotice] = useState(null)

  const hadSessionRef = useRef(false)
  const manualSignOutRef = useRef(false)

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) {
      return undefined
    }

    let mounted = true

    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!mounted) return
        if (error) {
          setSession(null)
          setAuthNotice('Sesi kedaluwarsa atau tidak valid. Silakan masuk kembali.')
          return
        }
        const nextSession = data?.session ?? null
        hadSessionRef.current = Boolean(nextSession)
        if (nextSession?.access_token) {
          supabase.realtime.setAuth(nextSession.access_token)
        }
        setSession(nextSession)
      })
      .catch(() => {
        if (!mounted) return
        setSession(null)
      })
      .finally(() => {
        if (mounted) {
          setAuthLoading(false)
        }
      })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return
      if (nextSession?.access_token) {
        supabase.realtime.setAuth(nextSession.access_token)
      }
      setSession(nextSession ?? null)
      setAuthLoading(false)

      if (nextSession) {
        hadSessionRef.current = true
        manualSignOutRef.current = false
        setAuthNotice(null)
      } else if (hadSessionRef.current) {
        hadSessionRef.current = false
        if (manualSignOutRef.current || event === 'SIGNED_OUT') {
          if (!manualSignOutRef.current) {
            setAuthNotice('Sesi Anda telah kedaluwarsa. Silakan masuk kembali.')
          }
          manualSignOutRef.current = false
        } else {
          setAuthNotice('Sesi Anda telah kedaluwarsa. Silakan masuk kembali.')
        }
      }
    })

    return () => {
      mounted = false
      subscription?.unsubscribe()
    }
  }, [])

  const handleSignOut = useCallback(async () => {
    if (!supabase) return
    manualSignOutRef.current = true
    setAuthNotice(null)
    await supabase.auth.signOut()
  }, [])

  const handleSessionExpired = useCallback(async () => {
    if (!supabase) return
    manualSignOutRef.current = false
    setAuthNotice('Sesi Anda telah kedaluwarsa. Silakan masuk kembali.')
    await supabase.auth.signOut()
  }, [])

  const view = resolveAppView({ pathname, session, authLoading })

  if (view === 'customer' || (!isSupabaseConfigured && isCustomerRoute(pathname))) {
    return (
      <CustomerDisplayPage
        onSessionExpired={handleSessionExpired}
        initialDemoMode={!isSupabaseConfigured}
      />
    )
  }

  if (view === 'auth-loading') {
    return (
      <div className="expo-login-shell">
        <main className="expo-login-board">
          <div className="expo-empty">
            <p className="expo-empty__title">Memeriksa sesi checker</p>
          </div>
        </main>
      </div>
    )
  }

  if (view === 'login') {
    return (
      <KdsLoginPage
        noticeMessage={authNotice}
        onClearNotice={() => setAuthNotice(null)}
      />
    )
  }

  return (
    <KdsPage
      userEmail={session?.user?.email || null}
      onSignOut={handleSignOut}
      onSessionExpired={handleSessionExpired}
    />
  )
}
