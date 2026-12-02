// RF-20 — preparation stages of a PAID order and the read-only payment state
// shown to the admin. Pure helpers shared by the admin and buyer DTOs, so the
// list, the detail and the buyer view can never disagree.

import type {
  AdminOrderFulfillmentDto,
  AdminPaymentState,
  OrderFulfillmentStage,
  OrderFulfillmentView,
} from "@soluciones-opticas/shared";
import { PROCESSING_PROVIDER_STATUSES } from "./order-policy.js";

interface StageFields {
  status: string;
  fulfilledAt: Date | null;
  fulfillmentStage: OrderFulfillmentStage;
}

/** What may be shown: delivery (fulfilledAt) wins; the stored stage only
 * while the order is PAID; anything else (review, cancelled, expired,
 * pending) shows none, even if a stage was stored before. */
export function visibleFulfillmentStage(order: StageFields): OrderFulfillmentView | null {
  if (order.fulfilledAt) return "DELIVERED";
  if (order.status === "PAID") return order.fulfillmentStage;
  return null;
}

export function fulfillmentDtoOf(
  order: StageFields & { preparingAt: Date | null; readyAt: Date | null },
): AdminOrderFulfillmentDto {
  const stage = visibleFulfillmentStage(order);
  return {
    stage,
    preparingAt: stage ? (order.preparingAt?.toISOString() ?? null) : null,
    readyAt: stage ? (order.readyAt?.toISOString() ?? null) : null,
    fulfilledAt: order.fulfilledAt?.toISOString() ?? null,
  };
}

/** A stage can still move: PAID, not delivered, units not given back. The
 * same guard as «Marcar como entregado». */
export function stageMovable(order: {
  status: string;
  fulfilledAt: Date | null;
  stockReleasedAt: Date | null;
}): boolean {
  return order.status === "PAID" && order.fulfilledAt === null && order.stockReleasedAt === null;
}

/** Stages each target may be reached from (forward only; READY may be
 * reached directly from NOT_STARTED). */
export const STAGE_ORIGINS: Record<"PREPARING" | "READY", OrderFulfillmentStage[]> = {
  PREPARING: ["NOT_STARTED"],
  READY: ["NOT_STARTED", "PREPARING"],
};

const MISMATCH_CODES = ["AMOUNT_MISMATCH", "CURRENCY_MISMATCH", "REFERENCE_MISMATCH"];

interface PaymentFields {
  status: string;
  providerStatus: string | null;
  failureCode: string | null;
  createdAt: Date;
}

/** Payment state of an order from its attempts. Priority: APPROVED >
 * UNDER_REVIEW (PENDING with a mismatch code) > IN_PROCESS (PENDING while
 * the provider processes it) > PENDING > the newest closed attempt. The
 * attempt's own `status` decides; providerStatus only refines PENDING.
 * Without attempts: AWAITING_TRANSFER for a pending bank-transfer order,
 * else NONE. Read-only: nothing branches on it. */
export function paymentStateOf(
  order: { status: string; paymentMethod: string },
  payments: PaymentFields[],
): AdminPaymentState {
  if (payments.length === 0) {
    return order.paymentMethod === "BANK_TRANSFER" && order.status === "PENDING_PAYMENT"
      ? "AWAITING_TRANSFER"
      : "NONE";
  }
  if (payments.some((p) => p.status === "APPROVED")) return "APPROVED";
  const pending = payments.filter((p) => p.status === "PENDING");
  if (pending.some((p) => p.failureCode !== null && MISMATCH_CODES.includes(p.failureCode))) {
    return "UNDER_REVIEW";
  }
  if (
    pending.some((p) =>
      (PROCESSING_PROVIDER_STATUSES as readonly string[]).includes(p.providerStatus ?? ""),
    )
  ) {
    return "IN_PROCESS";
  }
  if (pending.length > 0) return "PENDING";
  const newest = [...payments].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]!;
  return newest.status as AdminPaymentState;
}
