import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "./test-utils";

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { AdminAlertsPage } = await import("../src/pages/admin/AdminAlertsPage");

afterEach(() => {
  vi.unstubAllGlobals();
  items = [anomaly("REVIEW_EXHAUSTED", "a1"), anomaly("LIVE_MODE_SIGNAL", "a2")];
});

const PAYMENT = "11111111-2222-3333-4444-555555555555";
const ORDER = "99999999-2222-3333-4444-555555555555";
const alertsBody = {
  data: [],
  total: 0,
  page: 1,
  limit: 20,
  counters: { unread: 0, pendingPreparation: 0, paymentAnomalies: 0 },
};
const anomaly = (kind: string, id: string) => ({
  id,
  kind,
  paymentId: PAYMENT,
  providerOrderId: "PROVIDER-REF-LONG",
  orderId: ORDER,
  orderNumber: "SOJ-0001",
  createdAt: "2026-12-01T10:00:00.000Z",
  acknowledgedAt: null as string | null,
  needsAttention: true,
});

let items = [anomaly("REVIEW_EXHAUSTED", "a1"), anomaly("LIVE_MODE_SIGNAL", "a2")];

function stubApi(reprocess: { status: number; body: unknown }) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      return {
        ok: reprocess.status < 400,
        status: reprocess.status,
        headers: new Headers(),
        json: async () => reprocess.body,
      };
    }
    const body = url.includes("/payments/anomalies")
      ? {
          items,
          pagination: { page: 1, limit: 10, total: items.length, totalPages: 1 },
        }
      : alertsBody;
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("AdminAlertsPage payment anomalies", () => {
  it("lists anomalies with short ids and an order link; only reprocessable kinds get the button", async () => {
    stubApi({ status: 200, body: {} });
    renderWithProviders(<AdminAlertsPage />);
    // Plain words first, the code still visible for support.
    expect(
      await screen.findByText(
        /No se pudo confirmar el estado de un pago después de varios intentos/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("(REVIEW_EXHAUSTED)")).toBeInTheDocument();
    expect(screen.getAllByText("Pago 11111111")).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "Pedido SOJ-0001" })[0]).toHaveAttribute(
      "href",
      "/admin/orders/SOJ-0001",
    );
    expect(screen.queryByText(/PROVIDER-REF-LONG/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Reprocesar el pago/ })).toHaveLength(1);
  });

  it("asks for confirmation and does not call the API when declined", async () => {
    const fetchMock = stubApi({ status: 200, body: {} });
    vi.spyOn(window, "confirm").mockReturnValue(false);
    renderWithProviders(<AdminAlertsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Reprocesar el pago/ }));
    expect(window.confirm).toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("reprocesses once confirmed and reports a 409 as an alert", async () => {
    const fetchMock = stubApi({
      status: 409,
      body: { error: { code: "PAYMENT_ALREADY_APPROVED", message: "El pago ya está aprobado." } },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderWithProviders(<AdminAlertsPage />);
    await userEvent.click(await screen.findByRole("button", { name: /Reprocesar el pago/ }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            init?.method === "POST" && String(url).endsWith(`/payments/${PAYMENT}/reprocess`),
        ),
      ).toBe(true),
    );
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});

describe("AdminAlertsPage anomaly acknowledgement", () => {
  it("offers Reconocer only on anomalies that need attention and posts the acknowledgement", async () => {
    items = [
      anomaly("REVIEW_EXHAUSTED", "a1"),
      {
        ...anomaly("APPROVED_REVIEW_CLOSED", "a2"),
        needsAttention: false,
      },
      {
        ...anomaly("LIVE_MODE_SIGNAL", "a3"),
        needsAttention: false,
        acknowledgedAt: "2026-12-01T11:00:00.000Z",
      },
    ];
    const fetchMock = stubApi({ status: 200, body: alertsBody.counters });
    renderWithProviders(<AdminAlertsPage />);
    const buttons = await screen.findAllByRole("button", { name: /Reconocer la anomalía/ });
    expect(buttons).toHaveLength(1);
    expect(screen.getByText(/Reconocida el/)).toBeInTheDocument();
    await userEvent.click(buttons[0]!);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            init?.method === "POST" && String(url).endsWith("/payments/anomalies/a1/acknowledge"),
        ),
      ).toBe(true),
    );
  });
});
