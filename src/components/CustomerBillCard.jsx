import { memo } from 'react'
import { useLiveClock } from '../hooks/useLiveClock.js'
import { formatCountdown } from '../utils/dateTime.js'
import { formatQuantity, STATUS_SELESAI } from '../utils/kdsLogic.js'
import { getElapsedSeconds } from '../utils/sla.js'
import {
  getCompletedHideCountdown,
  getCustomerBillEstimate,
  getCustomerItemEstimate,
} from '../utils/customerEstimate.js'

function formatTableLabel(tableNumber) {
  if (tableNumber == null) return null
  const text = String(tableNumber).trim()
  if (!text) return null
  return /^(meja\b|take\s*away\b)/i.test(text) ? text : `Meja ${text}`
}

function formatCustomerName(customerName) {
  if (customerName == null) return null
  const text = String(customerName).trim()
  return text.length > 0 ? text : null
}

function GuestUserIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="8" r="4" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </svg>
  )
}

const CustomerBillHeaderEta = memo(function CustomerBillHeaderEta({
  bill,
  liveNowMs,
  isCompleted,
  hideCountdown,
  mlEstimate = null,
}) {
  const elapsedSeconds = getElapsedSeconds(bill, liveNowMs)
  const estimate = getCustomerBillEstimate(
    bill,
    elapsedSeconds,
    mlEstimate
  )
  const tableLabel = formatTableLabel(bill.tableNumber ?? bill.table_number)
  const customerName = formatCustomerName(
    bill.customerName ?? bill.customer_name
  )
  const hasGuestInfo = Boolean(customerName || tableLabel)

  return (
    <>
      <div className="expo-ticket__pace" aria-hidden="true">
        <div
          className={`expo-cd-ticket__bar expo-cd-ticket__bar--${estimate.barTier}`}
        />
      </div>

      <div className="expo-cd-ticket__head">
        <div className="expo-cd-ticket__head-top">
          <div className="expo-cd-ticket__id-col">
            <h2 className="expo-cd-ticket__num">#{bill.receiptNumber}</h2>
          </div>

          <div className="expo-cd-ticket__eta-col">
            <div
              className={`expo-cd-eta-pill expo-cd-eta-pill--${estimate.pillTier}`}
            >
              {estimate.showDot && (
                <span className="expo-cd-eta-pill__dot" aria-hidden="true" />
              )}
              <span>{estimate.pillText}</span>
            </div>
            <span className="expo-cd-ticket__est-sub">
              {isCompleted && hideCountdown
                ? `Hilang ${formatCountdown(hideCountdown.remainingSeconds)}`
                : estimate.subtitleText}
            </span>
          </div>
        </div>

        {hasGuestInfo && (
          <div className="expo-cd-guest-bar" aria-label="Info pemesan dan meja">
            {customerName && (
              <span className="expo-cd-guest-name" title={customerName}>
                <GuestUserIcon />
                <span className="expo-cd-guest-name__text">{customerName}</span>
              </span>
            )}
            {tableLabel && (
              <span className="expo-cd-table-pill">{tableLabel}</span>
            )}
          </div>
        )}
      </div>
    </>
  )
})

const CustomerBillCard = memo(function CustomerBillCard({
  bill,
  nowMs,
  mlEstimate = null,
  highlightedItemName = null,
  isHighlighted = false,
  isDimmed = false,
}) {
  const isCompleted = bill.status === STATUS_SELESAI
  const liveNowMs = useLiveClock(!isCompleted)
  const hideCountdown = isCompleted
    ? getCompletedHideCountdown(bill, nowMs)
    : null

  const displayGroups =
    Array.isArray(bill.displayGroups) && bill.displayGroups.length > 0
      ? bill.displayGroups
      : (bill.items || []).map((item) => ({
          groupKey: item.itemKey,
          item_name: item.item_name,
          category: item.category,
          qty: item.netQuantity,
          status: item.status,
        }))

  return (
    <div data-bill-key={bill.billKey} className="expo-ticket-wrap">
      <article
        className={`expo-ticket expo-cd-ticket ${
          isHighlighted ? 'expo-ticket--highlighted' : ''
        } ${isDimmed ? 'expo-ticket--dimmed' : ''}`}
        aria-label={`Estimasi Pesanan #${bill.receiptNumber}`}
      >
        <CustomerBillHeaderEta
          bill={bill}
          liveNowMs={liveNowMs}
          isCompleted={isCompleted}
          hideCountdown={hideCountdown}
          mlEstimate={mlEstimate}
        />

        <ul className="expo-cd-items" aria-label="Daftar item pesanan">
          {displayGroups.map((group) => {
            const itemEst = getCustomerItemEstimate(
              group,
              bill,
              mlEstimate,
              liveNowMs
            )
            const isItemHighlighted =
              Boolean(highlightedItemName) &&
              group.item_name === highlightedItemName

            return (
              <li key={group.groupKey} className="expo-cd-item">
                <div className="expo-cd-item__left">
                  <span className="expo-cd-item__qty">
                    {formatQuantity(group.qty)}x
                  </span>
                  <span
                    className={`expo-cd-item__name ${
                      isItemHighlighted ? 'expo-cd-item__name--highlighted' : ''
                    }`}
                  >
                    {group.item_name}
                  </span>
                </div>

                <div className="expo-cd-item__right">
                  <span
                    className={`expo-cd-item__eta ${
                      itemEst.isDone ? 'expo-cd-item__eta--done' : ''
                    }`}
                  >
                    {itemEst.timeLabel}
                  </span>
                  {itemEst.statusLabel && (
                    <span
                      className={`expo-cd-item__badge expo-cd-item__badge--${itemEst.statusTone}`}
                    >
                      {itemEst.statusLabel}
                    </span>
                  )}
                </div>
              </li>
            )
          })}
        </ul>

        {isCompleted && hideCountdown && !hideCountdown.isExpired && (
          <div className="expo-cd-done-footer">
            <div className="expo-cd-done-countdown" role="timer">
              <div>
                <div className="expo-cd-done-countdown__label">
                  Pesanan Selesai
                </div>
                <p className="expo-cd-done-countdown__sub">
                  Otomatis hilang dari layar
                </p>
              </div>
              <div className="expo-cd-done-countdown__timer">
                {formatCountdown(hideCountdown.remainingSeconds)}
              </div>
              <div
                className="expo-cd-done-countdown__sweep"
                aria-hidden="true"
              >
                <div
                  className="expo-cd-done-countdown__bar"
                  style={{ transform: `scaleX(${hideCountdown.ratio})` }}
                />
              </div>
            </div>
          </div>
        )}
      </article>
    </div>
  )
})

export default CustomerBillCard
