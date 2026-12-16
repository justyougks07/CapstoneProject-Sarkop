let sharedAudioCtx = null

function getAudioContext() {
  if (typeof window === 'undefined') return null
  const Ctx = window.AudioContext || window.webkitAudioContext
  if (!Ctx) return null
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx()
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {})
  }
  return sharedAudioCtx
}

function playTone(ctx, frequency, startOffset, duration, gainPeak = 0.08) {
  const now = ctx.currentTime + startOffset
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()

  osc.type = 'sine'
  osc.frequency.setValueAtTime(frequency, now)

  gain.gain.setValueAtTime(0.0001, now)
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration)

  osc.connect(gain)
  gain.connect(ctx.destination)

  osc.start(now)
  osc.stop(now + duration + 0.02)
}

/**
 * Nada sine lembut 2-ketuk (E5 659.25Hz -> A5 880Hz) saat pesanan baru masuk.
 */
export function playNewOrderChime() {
  try {
    const ctx = getAudioContext()
    if (!ctx) return
    playTone(ctx, 659.25, 0, 0.16, 0.07)
    playTone(ctx, 880, 0.14, 0.22, 0.08)
  } catch {
    // Abaikan jika browser memblokir autoplay sebelum interaksi user
  }
}

/**
 * Nada sine tunggal (C5 523.25Hz) saat bill mencapai status Selesai.
 */
export function playCompletedChime() {
  try {
    const ctx = getAudioContext()
    if (!ctx) return
    playTone(ctx, 523.25, 0, 0.22, 0.07)
  } catch {
    // Abaikan jika browser memblokir audio
  }
}
