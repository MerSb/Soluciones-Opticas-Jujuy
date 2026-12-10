import { describe, expect, it } from "vitest";
import { ANOMALY_TEXT, anomalyText } from "../src/pages/admin/anomaly-labels";

// Mirror of PAYMENT_ANOMALY_KIND (apps/api/src/services/payment-anomaly.service.ts).
// ADR-0015: shared is types only, so the list is declared here. Update both together.
const KNOWN_ANOMALY_CODES = [
  "LIVE_MODE_SIGNAL",
  "REVIEW_EXHAUSTED",
  "STALE_PAYMENT",
  "PROCESSING_STUCK",
  "SETTLEMENT_FAILED",
  "EVENT_ID_CONFLICT",
  "ADMIN_REPROCESS",
  "APPROVED_REVIEW_CLOSED",
  "CANCEL_BLOCKED_UNKNOWN_STATE",
  "REVERSED_WITHOUT_APPROVAL",
  "PAYMENT_REVERSAL",
  "REVERSAL_WITHOUT_ID",
  "REFUND_EXCEEDS_PAID",
  "REFUND_ON_INVOICED_ORDER",
  "REVERSAL_CHECK_ABANDONED",
  "REVERSAL_AMOUNT_INVALID",
  "REVERSAL_REFUNDS_TRUNCATED",
  "UNKNOWN_ORDER_NOT_FOUND",
  "TERMINAL_ORDER_NOT_FOUND",
];

describe("anomalyText", () => {
  it.each(KNOWN_ANOMALY_CODES)("translates %s (never shows the raw code)", (code) => {
    expect(ANOMALY_TEXT[code]).toBeTruthy();
    expect(anomalyText(code)).not.toBe(code);
  });

  it("has no translation for codes that do not exist", () => {
    expect(Object.keys(ANOMALY_TEXT).sort()).toEqual([...KNOWN_ANOMALY_CODES].sort());
  });

  it("falls back to a generic text for REVIEW_<outcome> and to the code otherwise", () => {
    expect(anomalyText("REVIEW_KEPT")).toBe("Un pago necesita revisión manual");
    expect(anomalyText("SOMETHING_NEW")).toBe("SOMETHING_NEW");
  });
});
