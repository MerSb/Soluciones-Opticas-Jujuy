import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AdminOrderDetailDto } from "@soluciones-opticas/shared";
import { requestsTo, stubApi, type Reply } from "./order-fixtures";

// Order detail (RF-14): frozen benefits and the manual «Registrar acreditación»
// of a bank transfer — only after seeing it credited in the bank.

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { AdminOrderDetailPage } = await import("../src/pages/admin/AdminOrderDetailPage");

vi.setConfig({ testTimeout: 20000 });
afterEach(() => {
  vi.unstubAllGlobals();
});

function detail(overrides: Partial<AdminOrderDetailDto> = {}): AdminOrderDetailDto {
  return {
    orderNumber: "SOJ-000050",
    createdAt: "2026-11-27T15:00:00.000Z",
    status: "PENDING_PAYMENT",
    reservationStatus: "HELD",
    stockReservedUntil: "2026-11-28T15:00:00.000Z",
    paidAt: null,
    cancelledAt: null,
    cancelReason: null,
    fulfilledAt: null,
    stockReturnedAt: null,
    reviewReason: null,
    reviewResolvedAt: null,
    customer: {
      firstName: "Cliente",
      lastName: "Ficticio",
      email: "cliente@example.test",
      phone: null,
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
        variantMaterial: null,
        photoPublicId: null,
        lensTypeName: null,
        lensOptionName: null,
        graduationMode: "NONE",
        quantity: 2,
        unitPrice: 50000,
        lineTotal: 50000,
        discountAmount: 50000,
        bonifiedQuantity: 1,
        benefitLabel: "2x1",
      },
    ],
    currency: "ARS",
    itemsSubtotal: 50000,
    customerShippingPrice: 0,
    grandTotal: 50000,
    discountTotal: 50000,
    paymentMethod: "BANK_TRANSFER",
    benefits: [
      {
        kind: "TWO_FOR_ONE",
        name: "2x1 de verano",
        label: "2x1",
        percentOff: null,
        amountOff: null,
        discountAmount: 50000,
      },
    ],
    pricingRules: "rules-2026-11-27",
    payments: [],
    paymentState: "AWAITING_TRANSFER",
    fulfillment: { stage: null, preparingAt: null, readyAt: null, fulfilledAt: null },
    history: [],
    actions: {
      confirmTransfer: true,
      cancel: true,
      fulfill: false,
      resolveReview: false,
      keepAllowed: false,
      registerReturn: false,
      markPreparing: false,
      markReady: false,
    },
    ...overrides,
  };
}

function renderOrder(routes: Parameters<typeof stubApi>[0]) {
  const fetchMock = stubApi(routes);
  const router = createMemoryRouter(
    [{ path: "/admin/orders/:orderNumber", element: <AdminOrderDetailPage /> }],
    { initialEntries: ["/admin/orders/SOJ-000050"] },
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

describe("order benefits", () => {
  it("shows regular subtotal, discount, total, payment method, benefits and rules", async () => {
    renderOrder({ "GET /api/admin/orders/SOJ-000050": { status: 200, body: detail() } });
    const section = (
      await screen.findByRole("heading", { name: "Beneficios y medio de pago" })
    ).closest("section")!;
    expect(within(section).getByText("Transferencia bancaria")).toBeTruthy();
    expect(within(section).getByText("2x1 de verano")).toBeTruthy();
    expect(within(section).getByText("rules-2026-11-27")).toBeTruthy();
    expect(section.textContent).toMatch(/Subtotal: \$\s?100\.000/);
    expect(section.textContent).toMatch(/Descuento: \$\s?50\.000/);
    expect(section.textContent).toMatch(/Total: \$\s?50\.000/);
    // Per item: discount and bonified units.
    expect(screen.getByText("1 bonificada")).toBeTruthy();
  });

  it("registers the credit only with a reference and after confirming", async () => {
    const paid = detail({
      status: "PAID",
      paidAt: "2026-11-27T18:00:00.000Z",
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
    let credited = false;
    const fetchMock = renderOrder({
      "GET /api/admin/orders/SOJ-000050": () => ({ status: 200, body: credited ? paid : detail() }),
      "POST /api/admin/orders/SOJ-000050/confirm-transfer": (): Reply => {
        credited = true;
        return { status: 200, body: paid };
      },
    });
    const user = userEvent.setup();
    const button = (await screen.findByRole("button", {
      name: "Registrar acreditación",
    })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await user.type(screen.getByLabelText("Referencia del movimiento bancario"), "OP-998877");
    await user.click(button);

    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toMatch(/solo después de verla acreditada en el banco/);
    await user.keyboard("{Escape}");
    expect(
      requestsTo(fetchMock, "POST", "/api/admin/orders/SOJ-000050/confirm-transfer"),
    ).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Registrar acreditación" }));
    await user.click(screen.getByRole("button", { name: "Sí, ya la vi acreditada" }));
    await waitFor(() =>
      expect(
        requestsTo(fetchMock, "POST", "/api/admin/orders/SOJ-000050/confirm-transfer"),
      ).toHaveLength(1),
    );
    const sent = JSON.parse(
      String(
        requestsTo(fetchMock, "POST", "/api/admin/orders/SOJ-000050/confirm-transfer")[0]![1]!.body,
      ),
    );
    expect(sent).toEqual({ reference: "OP-998877" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Registrar acreditación" })).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Marcar como entregado" })).toBeTruthy();
  });

  it("offers no acreditación when the API does not allow it", async () => {
    renderOrder({
      "GET /api/admin/orders/SOJ-000050": {
        status: 200,
        body: detail({
          paymentMethod: "MERCADOPAGO",
          actions: {
            confirmTransfer: false,
            cancel: true,
            fulfill: false,
            resolveReview: false,
            keepAllowed: false,
            registerReturn: false,
            markPreparing: false,
            markReady: false,
          },
        }),
      },
    });
    await screen.findByRole("button", { name: "Cancelar pedido" });
    expect(screen.queryByRole("button", { name: "Registrar acreditación" })).toBeNull();
  });
});
