// Payments V1 order policy — ADR-0025, docs/PAYMENTS.md. Every tunable
// of the order lifecycle lives here, never as a literal elsewhere.

import { env } from "./env.js";

/** How long a PENDING_PAYMENT order keeps its stock reserved (the stock
 * is decremented at creation). After this the expiry sweep gives it
 * back and marks the order EXPIRED. */
export const PAYMENT_STOCK_RESERVATION_MINUTES = 30;

/** Reservation deadline by payment method: a transfer needs more time than
 * a card (TRANSFER_RESERVATION_MINUTES, docs/PROMOCIONES.md §8). */
export function stockReservedUntil(
  from: Date,
  method: "MERCADOPAGO" | "BANK_TRANSFER" = "MERCADOPAGO",
): Date {
  const minutes =
    method === "BANK_TRANSFER"
      ? env.TRANSFER_RESERVATION_MINUTES
      : PAYMENT_STOCK_RESERVATION_MINUTES;
  return new Date(from.getTime() + minutes * 60_000);
}

/** How often the API process sweeps expired reservations
 * (lib/reservation-expiry-scheduler.ts). Every sweep is idempotent and
 * safe from several instances at once. */
export const RESERVATION_SWEEP_INTERVAL_MS = 60_000;

/** A reservation whose payment Mercado Pago reports as being processed
 * (processing / in_review) is not released at its normal deadline — the
 * money may be on its way — but only up to this many hours after it ran
 * out. After that it expires like any other; a later approval goes
 * through the late-payment path (re-take or review). */
export const PROCESSING_PAYMENT_HOLD_HOURS = 48;

/** Remote statuses (Payment.providerStatus) meaning "money may be moving". */
export const PROCESSING_PROVIDER_STATUSES = ["processing", "in_review"] as const;

/** Remote statuses of a provider order that mean money moved or may be moving. */
export const MONEY_MOVING_PROVIDER_STATUSES: readonly string[] = [
  ...PROCESSING_PROVIDER_STATUSES,
  "processed",
  "refunded",
  "charged_back",
];

/** Local payment statuses that are money moved, whatever the remote says. */
const MONEY_MOVED_PAYMENT_STATUSES: readonly string[] = ["APPROVED", "REFUNDED", "CHARGED_BACK"];

/** True when an order has a payment that approved, was returned, or is (or may
 * be) moving money at the provider. The ONE rule behind both the refusal of
 * cancelPendingOrder (409 PAYMENT_IN_PROGRESS) and the admin's `actions.cancel`
 * flag: they must not drift, or the admin is offered an action that fails. */
export function hasMoneyMovingPayment(
  payments: readonly { status: string; providerStatus: string | null }[],
): boolean {
  return payments.some(
    (p) =>
      MONEY_MOVED_PAYMENT_STATUSES.includes(p.status) ||
      (p.status === "PENDING" && MONEY_MOVING_PROVIDER_STATUSES.includes(p.providerStatus ?? "")),
  );
}

/** Upper bound of expired orders released by the opportunistic sweep a
 * checkout runs before reserving (no scheduler yet, see docs/PAYMENTS.md). */
export const OPPORTUNISTIC_SWEEP_BATCH_SIZE = 25;

/** Every order is priced in pesos in V1; the column exists so a future
 * currency is data, not a migration. */
export const ORDER_CURRENCY = "ARS";

const ORDER_NUMBER_PREFIX = "SOJ";

/** `SOJ-000042` from the Postgres sequence value. Readable and stable,
 * but public: it identifies an order, it never grants access to one. */
export function formatOrderNumber(sequenceValue: bigint): string {
  return `${ORDER_NUMBER_PREFIX}-${sequenceValue.toString().padStart(6, "0")}`;
}
