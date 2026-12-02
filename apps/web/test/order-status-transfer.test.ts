import { describe, expect, it } from "vitest";
import { presentOrderState } from "../src/lib/order-status";
import { TRANSFER_PENDING } from "../src/components/orders/transfer-state";

const BASE = { paymentStatus: "NOT_STARTED", paymentInProgress: false } as const;

describe("order state copy for bank transfer", () => {
  it("pending is «Pendiente de acreditación», shared with transfer-state", () => {
    const s = presentOrderState({
      ...BASE,
      status: "PENDING_PAYMENT",
      paymentMethod: "BANK_TRANSFER",
    });
    expect(s).toBe(TRANSFER_PENDING);
    expect(s.label).toBe("Pendiente de acreditación");
  });
  it("paid is «Transferencia acreditada»; expired says nothing was credited", () => {
    expect(
      presentOrderState({ ...BASE, status: "PAID", paymentMethod: "BANK_TRANSFER" }).label,
    ).toBe("Transferencia acreditada");
    const expired = presentOrderState({
      ...BASE,
      status: "EXPIRED",
      paymentMethod: "BANK_TRANSFER",
    });
    expect(expired.description).toMatch(/sin que se acreditara/);
  });
  it("never mentions Mercado Pago nor bank details; Mercado Pago orders are unchanged", () => {
    for (const status of ["PENDING_PAYMENT", "PAID", "EXPIRED"] as const) {
      const s = presentOrderState({ ...BASE, status, paymentMethod: "BANK_TRANSFER" });
      expect(`${s.label} ${s.title} ${s.description}`).not.toMatch(/Mercado Pago|CBU|alias/i);
    }
    expect(presentOrderState({ ...BASE, status: "PAID", paymentMethod: "MERCADOPAGO" }).label).toBe(
      "Pago confirmado",
    );
  });
});
