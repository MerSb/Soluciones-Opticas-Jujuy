import { describe, expect, it } from "vitest";
import {
  REFRESH,
  isSettledOrder,
  planNextOrderRefresh,
  reservationDeadlinePassed,
  type RefreshPlanInput,
} from "../src/lib/order-refresh-policy";

// BUG-MP-001 — the schedule of the buyer's order page, as a pure function.

const NOW = Date.parse("2026-12-03T03:00:00.000Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();

function pending(overrides: Partial<RefreshPlanInput["order"]> = {}): RefreshPlanInput["order"] {
  return {
    status: "PENDING_PAYMENT",
    paymentStatus: "NOT_STARTED",
    paymentInProgress: false,
    stockReservedUntil: at(20 * 60_000),
    fulfillmentStage: null,
    ...overrides,
  };
}

function plan(order: RefreshPlanInput["order"], extra: Partial<RefreshPlanInput> = {}) {
  return planNextOrderRefresh({ order, now: NOW, watchingSince: NOW, ...extra });
}

describe("planNextOrderRefresh", () => {
  it("a reserved order nobody is paying is asked about every 30 s", () => {
    expect(plan(pending())).toBe(REFRESH.RESERVED_MS);
  });

  it("asks again right after the reservation deadline (SOJ-000001)", () => {
    expect(plan(pending({ stockReservedUntil: at(12_000) }))).toBe(
      12_000 + REFRESH.DEADLINE_GRACE_MS,
    );
  });

  it("past the deadline, while the server still says pending, asks every 10 s", () => {
    expect(plan(pending({ stockReservedUntil: at(-5_000) }))).toBe(REFRESH.AFTER_DEADLINE_MS);
  });

  it("past the confirmation window it no longer insists", () => {
    expect(plan(pending({ stockReservedUntil: at(-10 * 60_000) }))).toBe(REFRESH.RESERVED_MS);
  });

  it("a long visit is slowed to once a minute, except while confirming the deadline", () => {
    const longAgo = NOW - 40 * 60_000;
    expect(plan(pending(), { watchingSince: longAgo })).toBe(REFRESH.SLOW_MS);
    expect(plan(pending({ stockReservedUntil: at(-5_000) }), { watchingSince: longAgo })).toBe(
      REFRESH.AFTER_DEADLINE_MS,
    );
  });

  it("back from Mercado Pago: every 5 s for two minutes, then calmer", () => {
    const order = pending({ paymentStatus: "PENDING" });
    expect(plan(order, { awaitingPaymentResult: true })).toBe(REFRESH.RETURN_FAST_MS);
    expect(plan(order, { awaitingPaymentResult: true, watchingSince: NOW - 3 * 60_000 })).toBe(
      REFRESH.PAYMENT_PENDING_MS,
    );
    expect(plan(order, { awaitingPaymentResult: true, watchingSince: NOW - 6 * 60_000 })).toBe(
      REFRESH.RESERVED_MS,
    );
  });

  it("a payment in process holds the reservation: the shown deadline is not chased", () => {
    const order = pending({ paymentInProgress: true, stockReservedUntil: at(-60 * 60_000) });
    expect(plan(order)).toBe(REFRESH.PAYMENT_PENDING_MS);
    expect(reservationDeadlinePassed(order, NOW)).toBe(false);
  });

  it("stops for terminal states", () => {
    expect(plan(pending({ status: "EXPIRED", paymentStatus: "CANCELLED" }))).toBeNull();
    expect(plan(pending({ status: "EXPIRED", paymentStatus: "NOT_STARTED" }))).toBeNull();
    expect(plan(pending({ status: "CANCELLED", paymentStatus: "NOT_STARTED" }))).toBeNull();
    expect(plan(pending({ status: "PAID", fulfillmentStage: "DELIVERED" }))).toBeNull();
  });

  it("an expired order with a payment still open keeps being followed (late approval)", () => {
    const order = pending({
      status: "EXPIRED",
      paymentStatus: "PENDING",
      stockReservedUntil: null,
    });
    expect(isSettledOrder(order)).toBe(false);
    expect(plan(order)).toBe(REFRESH.SLOW_MS);
    expect(plan(order, { awaitingPaymentResult: true })).toBe(REFRESH.RETURN_FAST_MS);
  });

  it("paid orders are followed slowly (preparation and pickup)", () => {
    expect(
      plan(pending({ status: "PAID", paymentStatus: "APPROVED", fulfillmentStage: "PREPARING" })),
    ).toBe(REFRESH.SLOW_MS);
    expect(plan(pending({ status: "PAID_NEEDS_REVIEW", paymentStatus: "APPROVED" }))).toBe(
      REFRESH.SLOW_MS,
    );
  });

  it("errors back off exponentially, capped", () => {
    const err = (consecutive: number) => ({
      lastError: { kind: "transient" as const, consecutive },
    });
    expect(plan(pending(), err(1))).toBe(10_000);
    expect(plan(pending(), err(2))).toBe(20_000);
    expect(plan(pending(), err(3))).toBe(40_000);
    expect(plan(pending(), err(10))).toBe(REFRESH.ERROR_MAX_MS);
  });

  it("a 429 waits the limiter's Retry-After (bounded); no access stops", () => {
    const limited = (retryAfterSeconds?: number) => ({
      lastError: { kind: "rate-limited" as const, retryAfterSeconds, consecutive: 1 },
    });
    expect(plan(pending(), limited(90))).toBe(90_000);
    expect(plan(pending(), limited())).toBe(REFRESH.RATE_LIMIT_DEFAULT_MS);
    expect(plan(pending(), limited(10_000))).toBe(REFRESH.RATE_LIMIT_MAX_MS);
    expect(plan(pending(), { lastError: { kind: "no-access", consecutive: 1 } })).toBeNull();
  });

  it("never asks sooner than the minimum", () => {
    expect(plan(pending({ stockReservedUntil: at(-1) }), {})).toBeGreaterThanOrEqual(
      REFRESH.MIN_MS,
    );
    expect(plan(pending({ stockReservedUntil: at(0) }))).toBeGreaterThanOrEqual(REFRESH.MIN_MS);
  });
});
