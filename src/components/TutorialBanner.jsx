import { memo } from 'react'

const TutorialBanner = memo(function TutorialBanner({
  currentStepIndex,
  totalSteps,
  isFinished,
  onSpawnOrder,
  onReset,
  onExit,
}) {
  const stepDisplay = isFinished
    ? `Selesai (${totalSteps}/${totalSteps})`
    : `Tahap ${Math.min(currentStepIndex + 1, totalSteps)}/${totalSteps}`

  return (
    <section
      className="expo-tutorial-bar"
      aria-label="Mode Tutorial Data Dummy"
    >
      <div className="expo-tutorial-bar__top">
        <div className="expo-tutorial-bar__info">
          <span className="expo-tutorial-pill">MODE TUTORIAL · DATA DUMMY</span>
          <span className="expo-tutorial-step-counter">{stepDisplay}</span>
          <span className="expo-tutorial-bar__sub">
            Aman dicoba — tidak mengubah data database asli.
          </span>
        </div>

        <div className="expo-tutorial-bar__actions">
          <button
            type="button"
            data-tutorial-target="spawn-order"
            className="expo-tool-btn expo-tool-btn--primary"
            onClick={onSpawnOrder}
            title="Tambahkan 1 pesanan dummy baru dan bunyikan bel dapur"
          >
            + Pesanan Dummy
          </button>

          <button
            type="button"
            className="expo-tool-btn"
            onClick={onReset}
            title="Ulangi tutorial dari Tahap 1 dengan data dummy baru"
          >
            Ulangi
          </button>

          <button
            type="button"
            className="expo-tool-btn expo-tool-btn--danger"
            onClick={onExit}
          >
            Keluar Tutorial
          </button>
        </div>
      </div>
    </section>
  )
})

export default TutorialBanner
