import { describe, expect, it } from "vitest";
import { hasMoneyMovingPayment } from "../../src/lib/order-policy.js";

const pay = (status: string, providerStatus: string | null = null) => ({ status, providerStatus });

describe("hasMoneyMovingPayment (shared by cancelPendingOrder and the admin's actions.cancel)", () => {
  it("is false with no payments, or only open / failed attempts that moved nothing", () => {
    expect(hasMoneyMovingPayment([])).toBe(false);
    expect(hasMoneyMovingPayment([pay("PENDING"), pay("PENDING", "created")])).toBe(false);
    expect(hasMoneyMovingPayment([pay("FAILED", "failed"), pay("CANCELLED", "processing")])).toBe(
      false,
    );
  });

  it("is true for an attempt in process or in review at the provider", () => {
    expect(hasMoneyMovingPayment([pay("PENDING", "processing")])).toBe(true);
    expect(hasMoneyMovingPayment([pay("PENDING", "in_review")])).toBe(true);
    expect(hasMoneyMovingPayment([pay("PENDING", "processed")])).toBe(true);
  });

  it("is true for an approved, refunded or charged-back attempt", () => {
    for (const status of ["APPROVED", "REFUNDED", "CHARGED_BACK"]) {
      expect(hasMoneyMovingPayment([pay(status)])).toBe(true);
    }
  });
});
