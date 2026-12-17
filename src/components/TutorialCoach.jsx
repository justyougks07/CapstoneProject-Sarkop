import { memo, useEffect, useState } from 'react'
import { TUTORIAL_STEPS } from '../utils/tutorialDummy.js'

function findTargetElement(selectors = []) {
  if (typeof document === 'undefined') return null
  for (const selector of selectors) {
    const el = document.querySelector(selector)
    if (el) {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        return el
      }
    }
  }
  return null
}

function GestureHintVisual({ type, label }) {
  return (
    <span className={`expo-coach-gesture expo-coach-gesture--${type}`}>
      <span className="expo-coach-gesture__dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  )
}

const TutorialCoach = memo(function TutorialCoach({
  currentStepIndex,
  isFinished,
  dismissedCoach,
  holdMenuOpen = false,
  onPrevStep,
  onSkipStep,
  onReset,
  onDismissFreePlay,
  onExit,
}) {
  const step = !isFinished ? TUTORIAL_STEPS[currentStepIndex] || null : null
  const [targetRect, setTargetRect] = useState(null)
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 720,
  }))

  // Scroll otomatis ke elemen target saat berpindah tahap
  useEffect(() => {
    if (!step || holdMenuOpen || dismissedCoach) return undefined
    const timer = setTimeout(() => {
      const el = findTargetElement(step.selectors)
      if (el) {
        const rect = el.getBoundingClientRect()
        const outOfView =
          rect.top < 72 || rect.bottom > window.innerHeight - 140
        if (outOfView) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }
      }
    }, 120)
    return () => clearTimeout(timer)
  }, [step, holdMenuOpen, dismissedCoach])

  // Lacak posisi rect target secara live (responsif terhadap reflow grid & scroll)
  useEffect(() => {
    if (!step || holdMenuOpen || dismissedCoach) {
      return undefined
    }

    const measure = () => {
      const el = findTargetElement(step.selectors)
      const vw = window.innerWidth
      const vh = window.innerHeight
      setViewport((prev) =>
        prev.width === vw && prev.height === vh ? prev : { width: vw, height: vh }
      )

      if (!el) {
        setTargetRect(null)
        return
      }
      const r = el.getBoundingClientRect()
      setTargetRect((prev) => {
        if (
          prev &&
          Math.abs(prev.top - r.top) < 1 &&
          Math.abs(prev.left - r.left) < 1 &&
          Math.abs(prev.width - r.width) < 1 &&
          Math.abs(prev.height - r.height) < 1
        ) {
          return prev
        }
        return {
          top: r.top,
          left: r.left,
          width: r.width,
          height: r.height,
          bottom: r.bottom,
          right: r.right,
        }
      })
    }

    measure()
    const intervalId = setInterval(measure, 150)
    window.addEventListener('resize', measure, { passive: true })
    window.addEventListener('scroll', measure, { capture: true, passive: true })

    return () => {
      clearInterval(intervalId)
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, { capture: true })
    }
  }, [step, holdMenuOpen, dismissedCoach])

  if (dismissedCoach) return null

  // Saat modal ItemHoldMenu sedang terbuka pada tahap Hold, tampilkan petunjuk ringkas di bawah
  if (step && holdMenuOpen) {
    return (
      <div className="expo-coach-modal-hint" role="status" aria-live="polite">
        <span className="expo-coach-step-tag">
          Tahap {currentStepIndex + 1}/{TUTORIAL_STEPS.length}
        </span>
        <span>{step.modalHint || step.body}</span>
      </div>
    )
  }

  // Kartu selesai setelah seluruh 6 tahap dilewati
  if (isFinished) {
    return (
      <div
        className="expo-coach-done-backdrop"
        role="dialog"
        aria-modal="false"
        aria-label="Tutorial KDS selesai"
      >
        <div className="expo-coach-card expo-coach-card--done">
          <div className="expo-coach-card__top">
            <span className="expo-coach-step-tag expo-coach-step-tag--done">
              ✓ Semua Tahap Selesai ({TUTORIAL_STEPS.length}/
              {TUTORIAL_STEPS.length})
            </span>
          </div>
          <h3 className="expo-coach-card__title">
            Siap Mengoperasikan KDS Dapur!
          </h3>
          <p className="expo-coach-card__body">
            Anda sudah mencoba klik per-item (split), geser kanan/kiri, menu
            tahan (batch), geser header bill (countdown 10 detik), dan bel
            pesanan masuk.
          </p>
          <div className="expo-coach-card__actions">
            <button
              type="button"
              className="expo-tool-btn expo-tool-btn--primary"
              onClick={onExit}
            >
              Masuk ke KDS Live
            </button>
            <button
              type="button"
              className="expo-tool-btn"
              onClick={onDismissFreePlay}
            >
              Lanjut Coba Bebas
            </button>
            <button
              type="button"
              className="expo-tool-btn"
              onClick={onReset}
            >
              Ulangi Tutorial
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!step) return null

  const pad = 6
  const hasRect = Boolean(targetRect)
  const spotStyle = hasRect
    ? {
        top: Math.max(4, targetRect.top - pad),
        left: Math.max(4, targetRect.left - pad),
        width: Math.min(viewport.width - 8, targetRect.width + pad * 2),
        height: targetRect.height + pad * 2,
      }
    : null

  // Hitung posisi kartu popover agar selalu tampil rapi dekat target tanpa keluar layar
  const cardWidth = Math.min(360, viewport.width - 24)
  const estimatedCardH = 210
  let cardStyle
  let arrowPos = 'top'

  if (hasRect) {
    const spaceBelow = viewport.height - targetRect.bottom - 16
    const placeAbove = spaceBelow < estimatedCardH && targetRect.top > estimatedCardH + 20
    arrowPos = placeAbove ? 'bottom' : 'top'

    const idealLeft = targetRect.left + targetRect.width / 2 - cardWidth / 2
    const clampedLeft = Math.max(
      12,
      Math.min(viewport.width - cardWidth - 12, idealLeft)
    )
    const topPos = placeAbove
      ? Math.max(12, targetRect.top - pad - estimatedCardH - 12)
      : Math.min(
          viewport.height - estimatedCardH - 12,
          targetRect.bottom + pad + 14
        )

    cardStyle = {
      width: `${cardWidth}px`,
      left: `${clampedLeft}px`,
      top: `${topPos}px`,
    }
  } else {
    cardStyle = {
      width: `${cardWidth}px`,
      left: `${Math.max(12, (viewport.width - cardWidth) / 2)}px`,
      bottom: '20px',
    }
  }

  return (
    <div className="expo-coach-layer" aria-live="polite">
      {spotStyle && (
        <div
          className={`expo-coach-spotlight expo-coach-spotlight--${step.gestureType}`}
          style={spotStyle}
          aria-hidden="true"
        >
          <div className="expo-coach-spotlight__badge">
            <GestureHintVisual
              type={step.gestureType}
              label={step.gestureLabel}
            />
          </div>
        </div>
      )}

      <div
        className={`expo-coach-card ${
          hasRect ? `expo-coach-card--arrow-${arrowPos}` : ''
        }`}
        style={cardStyle}
        role="region"
        aria-label={`Panduan Tutorial Tahap ${currentStepIndex + 1}`}
      >
        <div className="expo-coach-card__top">
          <span className="expo-coach-step-tag">
            Tahap {currentStepIndex + 1} dari {TUTORIAL_STEPS.length}
          </span>
          <div className="expo-coach-dots" aria-hidden="true">
            {TUTORIAL_STEPS.map((s, idx) => (
              <span
                key={s.id}
                className={`expo-coach-dot ${
                  idx < currentStepIndex
                    ? 'expo-coach-dot--done'
                    : idx === currentStepIndex
                      ? 'expo-coach-dot--active'
                      : ''
                }`}
              />
            ))}
          </div>
        </div>

        <h3 className="expo-coach-card__title">{step.title}</h3>
        <p className="expo-coach-card__body">{step.body}</p>

        <div className="expo-coach-card__hint-row">
          <GestureHintVisual
            type={step.gestureType}
            label={step.gestureLabel}
          />
          <span className="expo-coach-card__auto">
            Otomatis lanjut setelah dicoba
          </span>
        </div>

        <div className="expo-coach-card__actions">
          {currentStepIndex > 0 && (
            <button
              type="button"
              className="expo-tool-btn"
              onClick={onPrevStep}
            >
              Kembali
            </button>
          )}
          <button
            type="button"
            className="expo-tool-btn"
            onClick={onSkipStep}
          >
            {currentStepIndex + 1 >= TUTORIAL_STEPS.length
              ? 'Selesai'
              : 'Lewati →'}
          </button>
          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--danger"
            onClick={onExit}
          >
            Keluar
          </button>
        </div>
      </div>
    </div>
  )
})

export default TutorialCoach
