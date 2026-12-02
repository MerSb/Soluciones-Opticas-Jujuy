import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  AdminOnlineOrderDto,
  AdminOrderDetailDto,
  AdminPaymentState,
} from "@soluciones-opticas/shared";
import { requestsTo, stubApi, type RouteTable } from "./order-fixtures";

// RF-20: payment, order and preparation/delivery are three separate badges;
// the preparation buttons ask first, never touch the payment, and the
// history says who did what and when.

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { AdminOnlineOrdersPage } = await import("../src/pages/admin/AdminOnlineOrdersPage");
const { AdminOrderDetailPage } = await import("../src/pages/admin/AdminOrderDetailPage");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const NO_FULFILLMENT = { stage: null, preparingAt: null, readyAt: null, fulfilledAt: null };
const NO_ACTIONS = {
  confirmTransfer: false,
  cancel: false,
  fulfill: false,
  resolveReview: false,
  keepAllowed: false,
  registerReturn: false,
  markPreparing: false,
  markReady: false,
};

function listRow(overrides: Partial<AdminOnlineOrderDto> = {}) {
  return {
    orderNumber: "SOJ-000042",
    createdAt: "2026-11-26T15:00:00.000Z",
    buyerName: "Cliente Ficticio",
    buyerEmail: "cliente@example.test",
    grandTotal: 45000,
    orderStatus: "PAID",
    payment: { status: "APPROVED", failureCode: null, provider: "MERCADOPAGO" },
    paymentState: "APPROVED",
    fulfillment: NO_FULFILLMENT,
    invoice: null,
    emailStatus: null,
    reservationStatus: "SOLD",
    reviewReason: null,
    deliveryMethod: "PICKUP",
    itemCount: 1,
    ...overrides,
  };
}

function detail(overrides: Partial<AdminOrderDetailDto> = {}): AdminOrderDetailDto {
  return {
    orderNumber: "SOJ-000042",
    createdAt: "2026-11-26T15:00:00.000Z",
    status: "PAID",
    reservationStatus: "SOLD",
    stockReservedUntil: null,
    paidAt: "2026-11-26T16:00:00.000Z",
    cancelledAt: null,
    cancelReason: null,
    fulfilledAt: null,
    stockReturnedAt: null,
    reviewReason: null,
    reviewResolvedAt: null,
    customer: { firstName: "Cliente", lastName: "Ficticio", email: "c@example.test", phone: null },
    delivery: { method: "PICKUP", branchName: "Sucursal Centro", address: "Calle Ficticia 1" },
    items: [],
    currency: "ARS",
    itemsSubtotal: 45000,
    customerShippingPrice: 0,
    grandTotal: 45000,
    discountTotal: 0,
    paymentMethod: "MERCADOPAGO",
    benefits: [],
    pricingRules: null,
    payments: [],
    paymentState: "APPROVED",
    fulfillment: NO_FULFILLMENT,
    history: [],
    actions: NO_ACTIONS,
    ...overrides,
  } as AdminOrderDetailDto;
}

function renderAt(path: string, routes: RouteTable) {
  const fetchMock = stubApi(routes);
  const router = createMemoryRouter(
    [
      { path: "/admin/orders", element: <AdminOnlineOrdersPage /> },
      { path: "/admin/orders/:orderNumber", element: <AdminOrderDetailPage /> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return fetchMock;
}

const PAYMENT_LABELS: Record<AdminPaymentState, string> = {
  NONE: "Sin iniciar",
  AWAITING_TRANSFER: "Esperando acreditación",
  PENDING: "Pendiente",
  IN_PROCESS: "En proceso",
  UNDER_REVIEW: "Requiere revisión",
  APPROVED: "Aprobado",
  REJECTED: "Rechazado",
  CANCELLED: "Cancelado",
  REFUNDED: "Reembolsado",
  CHARGED_BACK: "Contracargo",
};

describe("admin list: three separate states", () => {
  it.each(Object.entries(PAYMENT_LABELS))("payment state %s reads «%s»", async (state, label) => {
    renderAt("/admin/orders", {
      "GET /api/admin/orders": {
        status: 200,
        body: {
          data: [
            listRow({ paymentState: state as AdminPaymentState, orderStatus: "PENDING_PAYMENT" }),
          ],
          counts: { PENDING: 1, PAID: 0, REVIEW: 0, CANCELLED: 0, EXPIRED: 0 },
          pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
        },
      },
    });
    const row = (await screen.findByRole("link", { name: "SOJ-000042" })).closest("tr")!;
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual(expect.arrayContaining(["Pago", "Pedido", "Preparación y entrega"]));
    const cells = within(row).getAllByRole("cell");
    expect(cells[headers.indexOf("Pago")]).toHaveTextContent(label);
    expect(cells[headers.lastIndexOf("Pedido")]).toHaveTextContent("Pendiente de pago");
    expect(cells[headers.indexOf("Preparación y entrega")]).toHaveTextContent("—");
  });

  it("READY reads by delivery method", async () => {
    renderAt("/admin/orders", {
      "GET /api/admin/orders": {
        status: 200,
        body: {
          data: [
            listRow({ fulfillment: { ...NO_FULFILLMENT, stage: "READY" } }),
            listRow({
              orderNumber: "SOJ-000043",
              deliveryMethod: "DELIVERY",
              fulfillment: { ...NO_FULFILLMENT, stage: "READY" },
            }),
          ],
          counts: { PENDING: 0, PAID: 2, REVIEW: 0, CANCELLED: 0, EXPIRED: 0 },
          pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
        },
      },
    });
    const first = (await screen.findByRole("link", { name: "SOJ-000042" })).closest("tr")!;
    const second = screen.getByRole("link", { name: "SOJ-000043" }).closest("tr")!;
    expect(first).toHaveTextContent("Listo para retirar");
    expect(second).toHaveTextContent("Listo para despachar");
  });
});

describe("admin detail: badges, stage buttons, history", () => {
  const header = () => screen.getByRole("heading", { name: "Pedido SOJ-000042" }).parentElement!;

  it.each(Object.entries(PAYMENT_LABELS))(
    "shows payment state %s as «%s»",
    async (state, label) => {
      renderAt("/admin/orders/SOJ-000042", {
        "GET /api/admin/orders/SOJ-000042": {
          status: 200,
          body: detail({ paymentState: state as AdminPaymentState }),
        },
      });
      await screen.findByRole("heading", { name: "Pedido SOJ-000042" });
      const term = within(header()).getByText("Pago");
      expect(term.closest("div")).toHaveTextContent(label);
      expect(within(header()).getByText("Pedido").closest("div")).toHaveTextContent("Pagado");
      expect(within(header()).getByText("Preparación y entrega").closest("div")).toHaveTextContent(
        "—",
      );
    },
  );

  it("no stage buttons unless the API allows them", async () => {
    renderAt("/admin/orders/SOJ-000042", {
      "GET /api/admin/orders/SOJ-000042": { status: 200, body: detail() },
    });
    await screen.findByRole("heading", { name: "Pedido SOJ-000042" });
    expect(screen.queryByRole("button", { name: /Marcar en preparación|Marcar listo/ })).toBeNull();
  });

  it("asks first; confirming marks preparing and leaves the payment badge alone", async () => {
    const preparing = detail({
      fulfillment: {
        stage: "PREPARING",
        preparingAt: "2026-11-27T10:00:00.000Z",
        readyAt: null,
        fulfilledAt: null,
      },
      history: [
        {
          kind: "FULFILLMENT_PREPARING",
          at: "2026-11-27T10:00:00.000Z",
          actor: { name: "Roberto", email: "roberto@example.test" },
        },
      ],
      actions: { ...NO_ACTIONS, markReady: true },
    });
    let current = detail({ actions: { ...NO_ACTIONS, markPreparing: true, markReady: true } });
    const fetchMock = renderAt("/admin/orders/SOJ-000042", {
      "GET /api/admin/orders/SOJ-000042": () => ({ status: 200, body: current }),
      "POST /api/admin/orders/SOJ-000042/fulfillment-stage": () => {
        current = preparing;
        return { status: 200, body: preparing };
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Marcar en preparación" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(/no cambia el pago ni el stock/);
    expect(
      requestsTo(fetchMock, "POST", "/api/admin/orders/SOJ-000042/fulfillment-stage"),
    ).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Sí, marcar en preparación" }));
    await waitFor(() =>
      expect(within(header()).getByText("Preparación y entrega").closest("div")).toHaveTextContent(
        "En preparación",
      ),
    );
    const [, init] = requestsTo(
      fetchMock,
      "POST",
      "/api/admin/orders/SOJ-000042/fulfillment-stage",
    )[0]!;
    expect(JSON.parse(String(init!.body))).toEqual({ stage: "PREPARING" });
    expect(within(header()).getByText("Pago").closest("div")).toHaveTextContent("Aprobado");
    expect(screen.queryByRole("button", { name: "Marcar en preparación" })).toBeNull();
    const history = screen.getByRole("heading", { name: "Historial" }).closest("section")!;
    expect(history).toHaveTextContent("Marcado en preparación");
    expect(history).toHaveTextContent("Roberto");
  });

  it("cancelling the dialog sends nothing; READY wording follows the delivery method", async () => {
    const fetchMock = renderAt("/admin/orders/SOJ-000042", {
      "GET /api/admin/orders/SOJ-000042": {
        status: 200,
        body: detail({
          delivery: {
            method: "DELIVERY",
            recipient: "Cliente",
            address: "Calle 1",
            city: "Jujuy",
            provinceCode: "Y",
            postalCode: "4600",
            references: null,
          },
          actions: { ...NO_ACTIONS, markReady: true },
        }),
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Marcar listo para despachar" }));
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      requestsTo(fetchMock, "POST", "/api/admin/orders/SOJ-000042/fulfillment-stage"),
    ).toHaveLength(0);
  });

  it("a 409 shows the server's message", async () => {
    renderAt("/admin/orders/SOJ-000042", {
      "GET /api/admin/orders/SOJ-000042": {
        status: 200,
        body: detail({ actions: { ...NO_ACTIONS, markReady: true } }),
      },
      "POST /api/admin/orders/SOJ-000042/fulfillment-stage": {
        status: 409,
        body: {
          error: { code: "ORDER_STAGE_NOT_ALLOWED", message: "Ese pedido ya no admite ese paso." },
        },
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Marcar listo para retirar" }));
    await user.click(screen.getByRole("button", { name: "Sí, marcar listo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ese pedido ya no admite ese paso.");
  });

  it("shows «Registrada por» for a confirmed transfer and the history", async () => {
    renderAt("/admin/orders/SOJ-000042", {
      "GET /api/admin/orders/SOJ-000042": {
        status: 200,
        body: detail({
          paymentMethod: "BANK_TRANSFER",
          history: [
            {
              kind: "TRANSFER_CONFIRMED",
              at: "2026-11-27T12:00:00.000Z",
              actor: { name: "", email: "roberto@example.test" },
            },
          ],
        }),
      },
    });
    await screen.findByRole("heading", { name: "Pedido SOJ-000042" });
    expect(screen.getByText(/Registrada por roberto@example\.test el/)).toBeInTheDocument();
    const history = screen.getByRole("heading", { name: "Historial" }).closest("section")!;
    expect(history).toHaveTextContent("Acreditación de transferencia registrada");
  });

  it("the transfer dialog says a receipt is not money received", async () => {
    renderAt("/admin/orders/SOJ-000042", {
      "GET /api/admin/orders/SOJ-000042": {
        status: 200,
        body: detail({
          status: "PENDING_PAYMENT",
          paymentState: "AWAITING_TRANSFER",
          paymentMethod: "BANK_TRANSFER",
          actions: { ...NO_ACTIONS, confirmTransfer: true },
        }),
      },
    });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Referencia del movimiento bancario"), "OP-1");
    await user.click(screen.getByRole("button", { name: "Registrar acreditación" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Un comprobante enviado por el cliente no es dinero acreditado: confirmá solo si viste el ingreso en la cuenta.",
    );
  });
});
