import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AdminOrderDetailDto } from "@soluciones-opticas/shared";
import { requestsTo, stubApi, type RouteTable } from "./order-fixtures";

// Roberto's online orders (docs/PEDIDOS_Y_PAGOS.md): filters kept in the URL,
// the order with photo, SKU and color, three separate states, and only the
// actions the API allows — never "mark as paid".

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { AdminOnlineOrdersPage } = await import("../src/pages/admin/AdminOnlineOrdersPage");
const { AdminOrderDetailPage } = await import("../src/pages/admin/AdminOrderDetailPage");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const LIST = {
  data: [
    {
      orderNumber: "SOJ-000042",
      createdAt: "2026-11-26T15:00:00.000Z",
      buyerName: "Cliente Ficticio",
      buyerEmail: "cliente@example.test",
      grandTotal: 45000,
      orderStatus: "PAID_NEEDS_REVIEW",
      payment: { status: "APPROVED", failureCode: null, provider: "MERCADOPAGO" },
      paymentState: "APPROVED",
      fulfillment: { stage: null, preparingAt: null, readyAt: null, fulfilledAt: null },
      invoice: null,
      emailStatus: null,
      reservationStatus: "RELEASED",
      reviewReason: "LATE_PAYMENT_NO_STOCK",
      deliveryMethod: "PICKUP",
      itemCount: 1,
    },
  ],
  counts: { PENDING: 3, PAID: 5, REVIEW: 1, CANCELLED: 2, EXPIRED: 4 },
  pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
};

function detail(overrides: Partial<AdminOrderDetailDto> = {}): AdminOrderDetailDto {
  return {
    orderNumber: "SOJ-000042",
    createdAt: "2026-11-26T15:00:00.000Z",
    status: "PAID_NEEDS_REVIEW",
    reservationStatus: "RELEASED",
    stockReservedUntil: null,
    paidAt: "2026-11-26T16:00:00.000Z",
    cancelledAt: null,
    cancelReason: null,
    fulfilledAt: null,
    stockReturnedAt: null,
    reviewReason: "LATE_PAYMENT_NO_STOCK",
    reviewResolvedAt: null,
    customer: {
      firstName: "Cliente",
      lastName: "Ficticio",
      email: "cliente@example.test",
      phone: "3884000000",
    },
    delivery: { method: "PICKUP", branchName: "Sucursal Centro", address: "Calle Ficticia 1" },
    items: [
      {
        productName: "Armazón Demo",
        productSlug: "armazon-demo",
        productKind: "FRAME",
        variantId: "v1",
        variantSku: "1007-C3",
        variantColor: "Negro",
        variantMaterial: "Acetato",
        photoPublicId: "soluciones-opticas/products/p1/v1/a",
        lensTypeName: null,
        lensOptionName: null,
        graduationMode: "NONE",
        quantity: 1,
        unitPrice: 45000,
        lineTotal: 45000,
        discountAmount: 0,
        bonifiedQuantity: 0,
        benefitLabel: null,
      },
    ],
    currency: "ARS",
    itemsSubtotal: 45000,
    customerShippingPrice: 0,
    grandTotal: 45000,
    discountTotal: 0,
    paymentMethod: "MERCADOPAGO",
    benefits: [],
    pricingRules: null,
    paymentState: "APPROVED",
    fulfillment: { stage: null, preparingAt: null, readyAt: null, fulfilledAt: null },
    history: [],
    payments: [
      {
        provider: "MERCADOPAGO",
        status: "APPROVED",
        providerOrderId: "ORD01TESTREF",
        providerPaymentId: "PAY-1",
        providerStatus: "processed",
        providerStatusDetail: "accredited",
        amount: 45000,
        currency: "ARS",
        method: "credit_card/visa",
        approvedAt: "2026-11-26T16:00:00.000Z",
        failureCode: null,
        createdAt: "2026-11-26T15:01:00.000Z",
      },
    ],
    actions: {
      confirmTransfer: false,
      cancel: false,
      fulfill: false,
      resolveReview: true,
      keepAllowed: true,
      registerReturn: false,
      markPreparing: false,
      markReady: false,
    },
    ...overrides,
  };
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
  return { fetchMock, router };
}

describe("online orders list", () => {
  it("filters by state, number and date — in the URL — and shows the three states apart", async () => {
    const { fetchMock, router } = renderAt("/admin/orders", {
      "GET /api/admin/orders": { status: 200, body: LIST },
    });
    const row = (await screen.findByRole("link", { name: "SOJ-000042" })).closest("tr")!;
    expect(row).toHaveTextContent("Requiere revisión");
    expect(row).toHaveTextContent("Pagó después del vencimiento y ya no había stock");
    expect(row).toHaveTextContent("Aprobado"); // payment
    expect(row).toHaveTextContent("Liberado"); // stock
    expect(screen.getByRole("button", { name: "Requieren revisión (1)" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Requieren revisión (1)" }));
    await userEvent.type(screen.getByLabelText("Número de pedido"), "42");
    await userEvent.click(screen.getByRole("button", { name: "Buscar" }));
    await waitFor(() => expect(router.state.location.search).toBe("?vista=REVIEW&pedido=42"));
    const last = requestsTo(fetchMock, "GET", "/api/admin/orders").at(-1)!;
    const url = new URL(String(last[0]));
    expect(url.searchParams.get("view")).toBe("REVIEW");
    expect(url.searchParams.get("q")).toBe("42");
  });
});

describe("order detail", () => {
  it("shows photo, SKU, color, buyer, delivery and the Mercado Pago reference", async () => {
    renderAt("/admin/orders/SOJ-000042", {
      "GET /api/admin/orders/SOJ-000042": { status: 200, body: detail() },
    });
    expect(await screen.findByRole("heading", { name: "Pedido SOJ-000042" })).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Foto de Armazón Demo, SKU 1007-C3" }),
    ).toBeInTheDocument();
    expect(screen.getByText("SKU 1007-C3 · Negro · Acetato")).toBeInTheDocument();
    expect(screen.getByText("Retiro en Sucursal Centro")).toBeInTheDocument();
    expect(screen.getByText("ORD01TESTREF")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(/Confirmar venta/);
    // There is no way to approve a payment by hand.
    expect(screen.queryByRole("button", { name: /pagad|aprobar|marcar como pago/i })).toBeNull();
  });

  it("an action asks first; refused → explains; accepted → shows the new state", async () => {
    const kept = detail({
      status: "PAID",
      reservationStatus: "SOLD",
      reviewResolvedAt: "2026-11-26T17:00:00.000Z",
      actions: {
        confirmTransfer: false,
        cancel: false,
        fulfill: true,
        resolveReview: false,
        keepAllowed: false,
        registerReturn: false,
        markPreparing: false,
        markReady: false,
      },
    });
    let calls = 0;
    let current = detail();
    // A stateful stub: once the sale is confirmed, the API answers it.
    const { fetchMock } = renderAt("/admin/orders/SOJ-000042", {
      "GET /api/admin/orders/SOJ-000042": () => ({ status: 200, body: current }),
      "POST /api/admin/orders/SOJ-000042/review": () => {
        calls += 1;
        if (calls === 1) {
          return {
            status: 409,
            body: { error: { code: "OUT_OF_STOCK", message: "No hay stock suficiente." } },
          };
        }
        current = kept;
        return { status: 200, body: kept };
      },
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    const keep = await screen.findByRole("button", { name: "Confirmar venta" });
    await userEvent.click(keep);
    expect(requestsTo(fetchMock, "POST", "/api/admin/orders/SOJ-000042/review")).toHaveLength(0);

    await userEvent.click(keep);
    expect(await screen.findByRole("alert")).toHaveTextContent("No hay stock suficiente.");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar venta" }));
    expect(
      await screen.findByRole("button", { name: "Marcar como entregado" }),
    ).toBeInTheDocument();
    const header = screen.getByRole("heading", { name: "Pedido SOJ-000042" }).parentElement!;
    expect(within(header).getByText("Pagado")).toBeInTheDocument();
    const [, init] = requestsTo(fetchMock, "POST", "/api/admin/orders/SOJ-000042/review")[0]!;
    expect(JSON.parse(String(init!.body))).toEqual({ resolution: "KEEP" });
    expect(confirm).toHaveBeenCalledTimes(3);
  });

  it("after a refund, KEEP is not offered", async () => {
    renderAt("/admin/orders/SOJ-000042", {
      "GET /api/admin/orders/SOJ-000042": {
        status: 200,
        body: detail({
          reviewReason: "REFUNDED",
          actions: {
            confirmTransfer: false,
            cancel: false,
            fulfill: false,
            resolveReview: true,
            keepAllowed: false,
            registerReturn: false,
            markPreparing: false,
            markReady: false,
          },
        }),
      },
    });
    expect(await screen.findByRole("button", { name: "Cerrar sin entregar" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmar venta" })).toBeNull();
  });
});
