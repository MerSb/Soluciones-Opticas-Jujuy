import type { PublicOrderDto } from "@soluciones-opticas/shared";

// BUG-MP-001 — when the buyer's order page asks the API again.
//
// The API is the only source of truth: it expires reservations (a sweep
// every minute), applies Mercado Pago's notifications and records the
// shop's preparation stages. The page never decides any of that; it only
// re-reads the order often enough that a change shows up without a manual
// reload, and rarely enough to stay cheap:
//
// - Never two requests at once: the next one is planned only after the
//   previous answer (see useOrderAutoRefresh).
// - Terminal states (EXPIRED, CANCELLED, delivered) stop asking.
// - Right after the reservation deadline the page asks again, then every
//   few seconds until the server confirms the outcome (its sweep runs once
//   a minute, so the change can lag the clock by up to ~1 minute).
// - Errors back off; a 429 waits for the limiter's Retry-After; an order
//   this browser can no longer read (401/403/404) stops asking.
// - Long visits slow down to one request a minute. Hidden tabs ask nothing
//   (the hook pauses them) and ask once as soon as they are visible again.

export type RefreshErrorKind = "rate-limited" | "no-access" | "transient";

export interface RefreshPlanInput {
  order: Pick<
    PublicOrderDto,
    "status" | "paymentStatus" | "paymentInProgress" | "stockReservedUntil" | "fulfillmentStage"
  >;
  now: number;
  /** When this page started watching the order (ms). */
  watchingSince: number;
  /** Back from Mercado Pago and the result is not known yet: ask often. */
  awaitingPaymentResult?: boolean;
  lastError?: { kind: RefreshErrorKind; retryAfterSeconds?: number; consecutive: number } | null;
}

export const REFRESH = {
  /** Back from Mercado Pago: the notification usually lands in seconds. */
  RETURN_FAST_MS: 5_000,
  RETURN_FAST_WINDOW_MS: 2 * 60_000,
  /** A payment was started and its result is pending. */
  PAYMENT_PENDING_MS: 10_000,
  PAYMENT_PENDING_WINDOW_MS: 5 * 60_000,
  /** A reserved order nobody is paying right now. */
  RESERVED_MS: 30_000,
  /** The clock passed the deadline but the server has not expired it yet. */
  AFTER_DEADLINE_MS: 10_000,
  /** Asked again this long after the deadline (server clock / sweep lag). */
  DEADLINE_GRACE_MS: 3_000,
  /** Past this, a reservation still shown as pending is asked about only
   * once a minute (the server's sweep runs every minute; something else is
   * going on, e.g. the API is restarting). */
  DEADLINE_CONFIRM_WINDOW_MS: 3 * 60_000,
  /** Paid orders: preparation and pickup stages change slowly. */
  SLOW_MS: 60_000,
  /** After this long on the page, never more than one request a minute. */
  LONG_VISIT_MS: 30 * 60_000,
  MIN_MS: 2_000,
  ERROR_BASE_MS: 10_000,
  ERROR_MAX_MS: 2 * 60_000,
  RATE_LIMIT_DEFAULT_MS: 60_000,
  RATE_LIMIT_MAX_MS: 15 * 60_000,
} as const;

/** The order will not change any more as far as the buyer's page goes.
 * An expired or cancelled order whose Mercado Pago payment is still open
 * is NOT settled: a late approval turns it into PAID or PAID_NEEDS_REVIEW
 * on the server (order.service.ts markOrderPaid), so the page keeps asking,
 * slowly. */
export function isSettledOrder(order: RefreshPlanInput["order"]): boolean {
  if (order.status === "EXPIRED" || order.status === "CANCELLED") {
    return order.paymentStatus !== "PENDING" && !order.paymentInProgress;
  }
  return order.fulfillmentStage === "DELIVERED";
}

/** True once the local clock passed the reservation while the server still
 * shows the order pending: the outcome is being confirmed, not known. */
export function reservationDeadlinePassed(
  order: Pick<PublicOrderDto, "status" | "stockReservedUntil" | "paymentInProgress">,
  now: number,
): boolean {
  return (
    order.status === "PENDING_PAYMENT" &&
    !order.paymentInProgress &&
    order.stockReservedUntil !== null &&
    Date.parse(order.stockReservedUntil) <= now
  );
}

/** Milliseconds until the next read, or null to stop asking. */
export function planNextOrderRefresh(input: RefreshPlanInput): number | null {
  const { order, now, watchingSince, awaitingPaymentResult = false, lastError } = input;

  if (lastError?.kind === "no-access") return null;
  if (lastError?.kind === "rate-limited") {
    const s = lastError.retryAfterSeconds;
    const wait =
      s && Number.isFinite(s) && s > 0 ? s * 1000 : (REFRESH.RATE_LIMIT_DEFAULT_MS as number);
    return Math.min(Math.max(wait, REFRESH.MIN_MS), REFRESH.RATE_LIMIT_MAX_MS);
  }
  if (isSettledOrder(order)) return null;
  if (lastError?.kind === "transient") {
    const n = Math.max(1, lastError.consecutive);
    return Math.min(REFRESH.ERROR_BASE_MS * 2 ** (n - 1), REFRESH.ERROR_MAX_MS);
  }

  const watched = now - watchingSince;
  let delay: number;
  // Waiting for the server to confirm an expiry is time-boxed, not slowed
  // down by a long visit: a buyer who kept the page open for 30 minutes is
  // exactly the one waiting for it.
  let confirmingDeadline = false;

  if (order.status !== "PENDING_PAYMENT") {
    // PAID (preparation / ready for pickup), PAID_NEEDS_REVIEW, or an
    // expired/cancelled order with a payment still open. Just back from
    // Mercado Pago the answer is due any second, so ask often at first.
    delay =
      awaitingPaymentResult && watched < REFRESH.RETURN_FAST_WINDOW_MS && order.status !== "PAID"
        ? REFRESH.RETURN_FAST_MS
        : REFRESH.SLOW_MS;
  } else {
    const paymentPending =
      order.paymentInProgress ||
      order.paymentStatus === "PENDING" ||
      order.paymentStatus === "APPROVED";
    if (awaitingPaymentResult && watched < REFRESH.RETURN_FAST_WINDOW_MS) {
      delay = REFRESH.RETURN_FAST_MS;
    } else if (paymentPending && watched < REFRESH.PAYMENT_PENDING_WINDOW_MS) {
      delay = REFRESH.PAYMENT_PENDING_MS;
    } else {
      delay = REFRESH.RESERVED_MS;
    }

    // A processing payment holds the reservation (48 h policy, server side):
    // the deadline shown is not the one that decides, so it is not chased.
    if (!order.paymentInProgress && order.stockReservedUntil) {
      const left = Date.parse(order.stockReservedUntil) - now;
      if (left > 0) {
        delay = Math.min(delay, left + REFRESH.DEADLINE_GRACE_MS);
        confirmingDeadline = left + REFRESH.DEADLINE_GRACE_MS <= REFRESH.SLOW_MS;
      } else if (-left < REFRESH.DEADLINE_CONFIRM_WINDOW_MS) {
        delay = Math.min(delay, REFRESH.AFTER_DEADLINE_MS);
        confirmingDeadline = true;
      }
    }
  }

  if (watched >= REFRESH.LONG_VISIT_MS && !confirmingDeadline) {
    delay = Math.max(delay, REFRESH.SLOW_MS);
  }
  return Math.max(delay, REFRESH.MIN_MS);
}
