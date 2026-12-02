import { describe, expect, it } from "vitest";
import { ApiClientError } from "../src/services/api-client";
import { presentCheckoutError } from "../src/lib/checkout-errors";

function err(code: string) {
  return new ApiClientError(400, code, "msg de la API");
}

describe("checkout error copy for promotions and transfer", () => {
  it.each([
    ["PRICE_CHANGED", /precio de tu compra cambió/],
    ["ZERO_TOTAL_NOT_SUPPORTED", /total \$0/],
    ["PAYMENT_METHOD_NOT_AVAILABLE", /medio de pago no está disponible/],
    ["PAYMENT_METHOD_IS_TRANSFER", /transferencia bancaria/],
  ])("%s has its own buyer copy", (code, re) => {
    const p = presentCheckoutError(err(code));
    expect(p.message).toMatch(re);
    expect(p.message).not.toContain("msg de la API");
  });
});
