import { useEffect, useMemo, useState } from 'react'
import { isSupabaseConfigured } from '../lib/supabaseClient.js'
import { fetchActiveStores } from '../services/kdsRepository.js'
import { buildCustomerUrl } from '../utils/routeAccess.js'

function getOrigin() {
  if (typeof window === 'undefined') return ''
  return window.location.origin
}

export default function CustomerLinkGenerator() {
  const [stores, setStores] = useState([])
  const [storesState, setStoresState] = useState(
    isSupabaseConfigured ? 'loading' : 'manual'
  )
  const [storeId, setStoreId] = useState('')
  const [table, setTable] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!isSupabaseConfigured) return undefined
    let active = true
    fetchActiveStores()
      .then((rows) => {
        if (!active) return
        setStores(rows)
        if (rows.length === 0) {
          setStoresState('manual')
          return
        }
        const preferred = rows.find((s) => s.is_default) || rows[0]
        setStoreId(String(preferred.id))
        setStoresState('ready')
      })
      .catch(() => {
        if (active) setStoresState('manual')
      })
    return () => {
      active = false
    }
  }, [])

  const cleanStoreId = storeId.trim()
  const generatedUrl = useMemo(
    () =>
      cleanStoreId
        ? buildCustomerUrl({ origin: getOrigin(), storeId: cleanStoreId, table })
        : '',
    [cleanStoreId, table]
  )

  const handleCopy = async () => {
    if (!generatedUrl) return
    try {
      await navigator.clipboard.writeText(generatedUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
    }
  }

  const handleOpen = () => {
    if (!generatedUrl) return
    window.location.assign(generatedUrl)
  }

  return (
    <article className="sarkop-portal__card sarkop-link-gen">
      <div className="sarkop-portal__card-top">
        <span className="sarkop-portal__tag">Link QR Pelanggan</span>
      </div>
      <h4 className="sarkop-portal__card-title">Generate URL Customer Display</h4>
      <p className="sarkop-portal__card-desc">
        Pilih cabang dan isi nomor meja (opsional). URL ini dibuka pelanggan
        tanpa login dan bisa dijadikan QR.
      </p>

      <div className="sarkop-link-gen__fields">
        <label className="expo-field">
          <span className="expo-field__label">Cabang (Store ID)</span>
          {storesState === 'ready' ? (
            <select
              className="expo-field__input"
              value={storeId}
              onChange={(event) => setStoreId(event.target.value)}
            >
              {stores.map((store) => (
                <option key={store.id} value={String(store.id)}>
                  {store.name || store.id}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              className="expo-field__input"
              value={storeId}
              onChange={(event) => setStoreId(event.target.value)}
              placeholder={
                storesState === 'loading' ? 'Memuat daftar cabang...' : 'Isi store id'
              }
              disabled={storesState === 'loading'}
            />
          )}
        </label>

        <label className="expo-field">
          <span className="expo-field__label">Nomor Meja (opsional)</span>
          <input
            type="text"
            className="expo-field__input"
            value={table}
            onChange={(event) => setTable(event.target.value)}
            placeholder="Contoh: 04"
          />
        </label>
      </div>

      <div className="sarkop-link-gen__result">
        <input
          type="text"
          readOnly
          className="expo-field__input sarkop-link-gen__url"
          value={generatedUrl}
          placeholder="URL akan muncul setelah cabang dipilih"
          onFocus={(event) => event.target.select()}
          aria-label="URL Customer Display"
        />
        <div className="sarkop-portal__actions">
          <button
            type="button"
            className="expo-tool-btn"
            onClick={handleOpen}
            disabled={!generatedUrl}
          >
            <span>Buka</span>
          </button>
          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--primary"
            onClick={handleCopy}
            disabled={!generatedUrl}
          >
            <span>{copied ? 'Tersalin' : 'Salin URL'}</span>
          </button>
        </div>
      </div>
    </article>
  )
}
