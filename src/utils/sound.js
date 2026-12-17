let sharedAudioCtx = null
let sharedMasterInput = null

function getAudioEngine() {
  if (typeof window === 'undefined') return null
  const Ctx = window.AudioContext || window.webkitAudioContext
  if (!Ctx) return null

  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx()

    // Master bus dengan DynamicsCompressor agar suara bel dapur sangat lantang
    // menembus bising exhaust/penggorengan tanpa pecah (clipping) di speaker tablet/POS.
    const masterGain = sharedAudioCtx.createGain()
    masterGain.gain.setValueAtTime(0.95, sharedAudioCtx.currentTime)

    const compressor = sharedAudioCtx.createDynamicsCompressor()
    compressor.threshold.setValueAtTime(-8, sharedAudioCtx.currentTime)
    compressor.knee.setValueAtTime(8, sharedAudioCtx.currentTime)
    compressor.ratio.setValueAtTime(10, sharedAudioCtx.currentTime)
    compressor.attack.setValueAtTime(0.002, sharedAudioCtx.currentTime)
    compressor.release.setValueAtTime(0.12, sharedAudioCtx.currentTime)

    masterGain.connect(compressor)
    compressor.connect(sharedAudioCtx.destination)
    sharedMasterInput = masterGain
  }

  return { ctx: sharedAudioCtx, output: sharedMasterInput }
}

function runWithAudioEngine(callback) {
  try {
    const engine = getAudioEngine()
    if (!engine) return
    const { ctx } = engine

    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => callback(engine))
        .catch(() => {})
      return
    }
    callback(engine)
  } catch {
    // Abaikan jika browser memblokir autoplay sebelum interaksi user
  }
}

/**
 * Membuka kunci AudioContext saat user menekan tombol (mis. Buka Sesi)
 * sehingga bel dapur langsung berbunyi keras saat pesanan realtime masuk.
 */
export function unlockAudioContext() {
  try {
    const engine = getAudioEngine()
    if (!engine) return
    if (engine.ctx.state === 'suspended') {
      engine.ctx.resume().catch(() => {})
    }
  } catch {
    // Abaikan kegagalan unlock audio
  }
}

/**
 * Mensintesis 1 ketukan bel servis dapur logam (stainless counter bell / expo bell)
 * menggunakan fundamental + partial inharmonik khas logam + transient pukulan clapper.
 */
function playKitchenBellStrike(
  ctx,
  output,
  baseFreq,
  startOffset,
  duration,
  loudness = 1
) {
  const now = ctx.currentTime + startOffset

  // Rasio harmonik bel logam: fundamental kuat + octave + 2.756 (overtone bel) + 4.07 (kilau tinggi)
  const partials = [
    { ratio: 1.0, type: 'triangle', gain: 0.42 * loudness, decay: duration },
    { ratio: 1.0, type: 'sine', gain: 0.45 * loudness, decay: duration * 1.08 },
    { ratio: 2.0, type: 'sine', gain: 0.28 * loudness, decay: duration * 0.65 },
    { ratio: 2.756, type: 'sine', gain: 0.2 * loudness, decay: duration * 0.45 },
    { ratio: 4.07, type: 'sine', gain: 0.11 * loudness, decay: duration * 0.25 },
  ]

  for (const p of partials) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()

    osc.type = p.type
    osc.frequency.setValueAtTime(baseFreq * p.ratio, now)

    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.linearRampToValueAtTime(p.gain, now + 0.003)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + Math.max(0.05, p.decay))

    osc.connect(gain)
    gain.connect(output)

    osc.start(now)
    osc.stop(now + Math.max(0.06, p.decay) + 0.03)
  }

  // Transient pukulan logam singkat ("tink!") agar terdengar nyata & tajam di dapur ramai
  const strikeOsc = ctx.createOscillator()
  const strikeGain = ctx.createGain()
  strikeOsc.type = 'square'
  strikeOsc.frequency.setValueAtTime(baseFreq * 3.12, now)
  strikeOsc.frequency.exponentialRampToValueAtTime(baseFreq * 2.2, now + 0.022)

  strikeGain.gain.setValueAtTime(0.0001, now)
  strikeGain.gain.linearRampToValueAtTime(0.24 * loudness, now + 0.0015)
  strikeGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.026)

  strikeOsc.connect(strikeGain)
  strikeGain.connect(output)

  strikeOsc.start(now)
  strikeOsc.stop(now + 0.035)
}

/**
 * Bel dapur pesanan baru masuk ("TING! DING-DING!"):
 * 3 ketukan bel counter dapur lantang (D6 -> G6 -> G6) di rentang 1.1kHz–4.5kHz
 * agar sangat jelas menembus suara exhaust, penggorengan, dan mesin kopi.
 */
export function playNewOrderChime() {
  runWithAudioEngine(({ ctx, output }) => {
    playKitchenBellStrike(ctx, output, 1174.66, 0.0, 0.36, 1.0)
    playKitchenBellStrike(ctx, output, 1567.98, 0.16, 0.34, 1.08)
    playKitchenBellStrike(ctx, output, 1567.98, 0.33, 0.85, 1.18)
  })
}

/**
 * Bel konfirmasi pesanan selesai / siap saji (Order Up pass chime):
 * 2 nada bel hangat & tegas (A5 -> E6) yang berbeda karakter dari pesanan baru.
 */
export function playCompletedChime() {
  runWithAudioEngine(({ ctx, output }) => {
    playKitchenBellStrike(ctx, output, 880.0, 0.0, 0.32, 0.72)
    playKitchenBellStrike(ctx, output, 1318.51, 0.11, 0.58, 0.85)
  })
}
