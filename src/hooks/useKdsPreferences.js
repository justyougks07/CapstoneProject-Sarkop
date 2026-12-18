import { useCallback, useEffect, useState } from 'react'

export const CLICK_MODE_STEP = 'step'
export const CLICK_MODE_INSTANT = 'instant'

export const CARD_SIZE_COMPACT = 'compact'
export const CARD_SIZE_COMFORTABLE = 'comfortable'
export const CARD_SIZE_LARGE = 'large'

export const CARD_SIZE_CONFIG = {
  [CARD_SIZE_COMPACT]: {
    label: 'Standar',
    minWidthPx: 280,
    maxCols: 4,
    margin: 14,
    baseHeightPx: 126,
    guestExtraPx: 22,
    rowHeightPx: 50,
  },
  [CARD_SIZE_COMFORTABLE]: {
    label: 'Besar',
    minWidthPx: 340,
    maxCols: 3,
    margin: 16,
    baseHeightPx: 148,
    guestExtraPx: 26,
    rowHeightPx: 58,
  },
  [CARD_SIZE_LARGE]: {
    label: 'Ekstra',
    minWidthPx: 420,
    maxCols: 3,
    margin: 18,
    baseHeightPx: 168,
    guestExtraPx: 30,
    rowHeightPx: 66,
  },
}

const STORAGE_KEY = 'sarkop.kds.preferences'

const DEFAULT_PREFERENCES = {
  itemClickMode: CLICK_MODE_STEP,
  cardSize: CARD_SIZE_COMFORTABLE,
}

function readStoredPreferences() {
  if (typeof window === 'undefined') return DEFAULT_PREFERENCES
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_PREFERENCES
    const parsed = JSON.parse(raw)
    const itemClickMode =
      parsed?.itemClickMode === CLICK_MODE_INSTANT
        ? CLICK_MODE_INSTANT
        : CLICK_MODE_STEP
    const cardSize =
      parsed?.cardSize && CARD_SIZE_CONFIG[parsed.cardSize]
        ? parsed.cardSize
        : CARD_SIZE_COMFORTABLE
    return { itemClickMode, cardSize }
  } catch {
    return DEFAULT_PREFERENCES
  }
}

export function useKdsPreferences() {
  const [prefs, setPrefs] = useState(readStoredPreferences)

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
    } catch {
      // Abaikan kegagalan localStorage
    }
  }, [prefs])

  const setItemClickMode = useCallback((mode) => {
    const safeMode =
      mode === CLICK_MODE_INSTANT ? CLICK_MODE_INSTANT : CLICK_MODE_STEP
    setPrefs((prev) =>
      prev.itemClickMode === safeMode
        ? prev
        : { ...prev, itemClickMode: safeMode }
    )
  }, [])

  const setCardSize = useCallback((size) => {
    const safeSize = CARD_SIZE_CONFIG[size] ? size : CARD_SIZE_COMFORTABLE
    setPrefs((prev) =>
      prev.cardSize === safeSize ? prev : { ...prev, cardSize: safeSize }
    )
  }, [])

  return {
    itemClickMode: prefs.itemClickMode,
    cardSize: prefs.cardSize,
    cardSizeConfig:
      CARD_SIZE_CONFIG[prefs.cardSize] || CARD_SIZE_CONFIG[CARD_SIZE_COMFORTABLE],
    setItemClickMode,
    setCardSize,
  }
}
