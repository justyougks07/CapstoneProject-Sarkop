import { useState } from 'react'
import { ThemeIcon } from '../components/KdsHeader.jsx'
import sarkopIcon from '../assets/sarkop-icon.jpg'
import { useTheme } from '../hooks/useTheme.js'
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient.js'
import { isCustomerRoute } from '../utils/routeAccess.js'

function DisplayScreenIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
    </svg>
  )
}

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

export default function KdsLoginPage({
  pathname = '/',
  onNavigate,
  noticeMessage = null,
  onClearNotice,
}) {
  const { theme, toggleTheme } = useTheme()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState(null)
  const isCustomerTarget = isCustomerRoute(pathname)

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
            <img
              className="sarkop-brand-mark"
              src={sarkopIcon}
              alt=""
              aria-hidden="true"
              width="26"
              height="26"
            />
            <h1 className="expo-brand__title">
              {isCustomerTarget ? 'SARKOP · CUSTOMER DISPLAY' : 'SARKOP · KITCHEN'}
            </h1>
          </div>
        </div>
        <div className="expo-header__right">
          {onNavigate && (
            <>
              <button
                type="button"
                className="expo-tool-btn"
                onClick={() => onNavigate('/')}
                title="Kembali ke Portal seluruh layanan Sarkop"
              >
                <span>Portal</span>
              </button>
              <button
                type="button"
                className="expo-tool-btn"
                onClick={() => onNavigate(isCustomerTarget ? '/kds' : '/customer')}
                title={
                  isCustomerTarget
                    ? 'Beralih ke halaman KDS Dapur (/kds)'
                    : 'Beralih ke halaman Layar Customer (/customer)'
                }
              >
                <DisplayScreenIcon />
                <span>{isCustomerTarget ? 'Ke KDS Dapur' : 'Halaman Customer'}</span>
              </button>
            </>
          )}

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
            <h2 className="expo-login-card__title">
              {isCustomerTarget ? 'Masuk Layar Customer' : 'Masuk Checker KDS'}
            </h2>
            <p className="expo-login-card__sub">
              {isCustomerTarget
                ? 'Masuk dengan akun terdaftar untuk menampilkan papan antrean status pesanan bagi pelanggan.'
                : 'Gunakan akun checker yang terdaftar di Supabase untuk memverifikasi item pesanan.'}
            </p>
          </div>

          {onNavigate && (
            <div className="expo-field">
              <span className="expo-field__label">Tujuan Setelah Masuk</span>
              <div
                className="expo-segmented expo-login-target-toggle"
                role="group"
                aria-label="Pilih tujuan halaman setelah login"
              >
                <button
                  type="button"
                  className={`expo-seg-btn ${
                    !isCustomerTarget ? 'expo-seg-btn--active' : ''
                  }`}
                  aria-pressed={!isCustomerTarget}
                  onClick={() => onNavigate('/kds')}
                >
                  <span>KDS Dapur</span>
                </button>
                <button
                  type="button"
                  className={`expo-seg-btn ${
                    isCustomerTarget ? 'expo-seg-btn--active' : ''
                  }`}
                  aria-pressed={isCustomerTarget}
                  onClick={() => onNavigate('/customer')}
                >
                  <span>Halaman Customer</span>
                </button>
              </div>
            </div>
          )}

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
              {submitting
                ? 'Memeriksa...'
                : isCustomerTarget
                  ? 'Masuk ke Halaman Customer'
                  : 'Masuk ke KDS'}
            </button>
          </form>
        </section>
      </main>
    </div>
  )
}
