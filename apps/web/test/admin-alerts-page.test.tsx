import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { AdminAlertsPage } from "../src/pages/admin/AdminAlertsPage";
import { renderWithProviders } from "./test-utils";

afterEach(() => vi.unstubAllGlobals());

const alert = (id: string, reviewReason: string) => ({
  id,
  kind: "PAYMENT_REVIEW",
  reviewReason,
  createdAt: "2026-12-01T12:00:00.000Z",
  readAt: null,
  orderNumber: `SO-${id}`,
  grandTotal: "12500.00",
  deliveryMethod: "PICKUP",
  fulfillmentStage: null,
  lines: [],
});

describe("AdminAlertsPage review reasons", () => {
  it("shows the translated reason, and the raw code only when it is unknown", async () => {
    const list = {
      data: [
        alert("1", "PAID_AFTER_CANCEL"),
        alert("2", "AMOUNT_MISMATCH"),
        alert("3", "NEW_CODE"),
      ],
      total: 3,
      page: 1,
      limit: 20,
      counters: { unread: 3, total: 3 },
    };
    const empty = { items: [], pagination: { page: 1, totalPages: 1 } };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: true,
        status: 200,
        json: async () => (String(url).includes("anomalies") ? empty : list),
      })),
    );
    renderWithProviders(<AdminAlertsPage />);
    expect(await screen.findByText(/Pagó un pedido que ya estaba cancelado/)).toBeInTheDocument();
    expect(screen.getByText(/El importe pagado no coincide/)).toBeInTheDocument();
    expect(screen.getByText(/Motivo: NEW_CODE/)).toBeInTheDocument();
    expect(screen.queryByText(/Motivo: PAID_AFTER_CANCEL/)).not.toBeInTheDocument();
  });
});
