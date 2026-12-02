import { describe, expect, it } from "vitest";
import { formatInstallmentAmount } from "../src/lib/format-price";

// RF-21 QA: 38.000 / 3 was shown «$ 12.667» (3 × 12.667 = 38.001 > total).
const plain = (s: string) => s.replace(/\s/g, " ");

describe("formatInstallmentAmount", () => {
  it("keeps the cents of a non-whole installment", () => {
    expect(plain(formatInstallmentAmount(12666.67))).toBe("$ 12.666,67");
  });
  it("whole pesos stay without decimals", () => {
    expect(plain(formatInstallmentAmount(30000))).toBe("$ 30.000");
  });
});
