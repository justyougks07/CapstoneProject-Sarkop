import { createClient } from '@supabase/supabase-js'
import { isCustomerRoute } from '../utils/routeAccess.js'

const supabaseUrl = import.meta.env?.VITE_SUPABASE_URL
const supabasePublishableKey = import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY

export function assertSafeFrontendKey(key, envName) {
  if (key && key.startsWith('sb_secret_')) {
    throw new Error(
      `Keamanan ditolak: ${envName} berisi secret key (sb_secret_*). Gunakan hanya publishable/anon key di frontend.`
    )
  }
}

assertSafeFrontendKey(supabasePublishableKey, 'VITE_SUPABASE_PUBLISHABLE_KEY')

export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey)

const isCustomerView =
  typeof window !== 'undefined' && isCustomerRoute(window.location.pathname)

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: {
        // Customer Display murni anon tanpa sesi login; KDS menyimpan sesi checker.
        persistSession: !isCustomerView,
        autoRefreshToken: !isCustomerView,
        detectSessionInUrl: false,
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    })
  : null
