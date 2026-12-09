import { useState } from 'react'
import { ThemeIcon } from '../components/KdsHeader.jsx'
import { useTheme } from '../hooks/useTheme.js'
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient.js'

function mapAuthErrorMessage(err) {
  const msg = String(err?.message || '').toLowerCase()
  if (
    msg.includes('invalid login credentials') ||
    msg.includes('invalid_credentials')
  ) {
    return 'Email atau kata sandi salah. Periksa kembali akun checker Anda.'
  }
  if (msg.includes('email not confirmed')) {
    return 'Akun email belum dikonfirmasi oleh admin Supabase.'
  }
  if (msg.includes('too many requests') || msg.includes('rate limit')) {
    return 'Terlalu banyak percobaan login. Tunggu sebentar lalu coba lagi.'
  }
  return err?.message || 'Gagal masuk. Periksa koneksi dan akun checker Anda.'
}

export default function KdsLoginPage({ noticeMessage = null, onClearNotice }) {
  const { theme, toggleTheme } = useTheme()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState(null)

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (!isSupabaseConfigured || !supabase) {
      setErrorMessage(
        'Konfigurasi Supabase belum diisi di .env (VITE_SUPABASE_URL dan VITE_SUPABASE_PUBLISHABLE_KEY).'
      )
      return
    }

    const trimmedEmail = email.trim()
    if (!trimmedEmail || !password) {
      setErrorMessage('Masukkan email dan kata sandi akun checker.')
      return
    }

    setSubmitting(true)
    setErrorMessage(null)
    onClearNotice?.()

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: trimmedEmail,
        password,
      })
      if (error) {
        setErrorMessage(mapAuthErrorMessage(error))
      }
    } catch (err) {
      setErrorMessage(mapAuthErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="expo-login-shell">
      <header className="expo-header">
        <div className="expo-header__left">
          <div className="expo-brand">
            <h1 className="expo-brand__title">SARKOP · EXPO PASS</h1>
          </div>
        </div>
        <div className="expo-header__right">
          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--icon"
            onClick={toggleTheme}
            title={
              theme === 'light'
                ? 'Ganti ke Night Service'
                : 'Ganti ke Daylight Pass'
            }
            aria-label={
              theme === 'light'
                ? 'Ganti ke Night Service'
                : 'Ganti ke Daylight Pass'
            }
          >
            <ThemeIcon theme={theme} />
          </button>
        </div>
      </header>

      <main className="expo-login-board">
        <section className="expo-login-card" aria-label="Masuk akun checker KDS">
          <div className="expo-login-card__head">
            <h2 className="expo-login-card__title">Masuk Checker KDS</h2>
            <p className="expo-login-card__sub">
              Gunakan akun checker yang terdaftar di Supabase untuk memverifikasi item pesanan.
            </p>
          </div>

          {!isSupabaseConfigured && (
            <div className="expo-banner expo-banner--warning" role="alert">
              Konfigurasi Supabase belum diisi di <code>.env</code>.
            </div>
          )}

          {noticeMessage && !errorMessage && (
            <div className="expo-banner expo-banner--warning" role="status">
              {noticeMessage}
            </div>
          )}

          {errorMessage && (
            <div className="expo-banner expo-banner--error" role="alert">
              {errorMessage}
            </div>
          )}

          <form className="expo-login-form" onSubmit={handleSubmit} noValidate>
            <label className="expo-field">
              <span className="expo-field__label">Email Checker</span>
              <input
                type="email"
                className="expo-field__input"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="checker@sarkop.id"
                disabled={submitting}
                required
              />
            </label>

            <label className="expo-field">
              <span className="expo-field__label">Kata Sandi</span>
              <input
                type="password"
                className="expo-field__input"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Masukkan kata sandi"
                disabled={submitting}
                required
              />
            </label>

            <button
              type="submit"
              className="expo-tool-btn expo-tool-btn--primary expo-login-submit"
              disabled={submitting || !isSupabaseConfigured}
            >
              {submitting ? 'Memeriksa...' : 'Masuk ke KDS'}
            </button>
          </form>
        </section>
      </main>
    </div>
  )
}
