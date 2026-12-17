import { createClient } from '@supabase/supabase-js'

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

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: {
        // KDS dan Customer Display memakai sesi login Supabase Auth (RLS authenticated)
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    })
  : null
