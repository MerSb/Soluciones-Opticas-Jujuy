import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AdminFiscalOrderDto, FiscalCapabilitiesDto } from "@soluciones-opticas/shared";
import { requestsTo, stubApi, type RouteTable } from "./order-fixtures";

// Manual invoice register (ADR-0041): pending list, counter, edit, void,
// permission and ARCA messages, export history. All data is fictitious.

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { AdminFiscalSection, AdminFiscalOrderPanel } =
  await import("../src/pages/admin/AdminFiscalPanels");
const { AdminLayout } = await import("../src/pages/admin/AdminLayout");
const { AdminOnlineOrdersPage } = await import("../src/pages/admin/AdminOnlineOrdersPage");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const CAPS: FiscalCapabilitiesDto = {
  fiscalAccess: true,
  manualRegistrationEnabled: true,
  voucherTypes: [1, 6, 11],
};
const NO_CAPS: FiscalCapabilitiesDto = {
  fiscalAccess: false,
  manualRegistrationEnabled: false,
  voucherTypes: [],
};

function order(overrides: Partial<AdminFiscalOrderDto> = {}): AdminFiscalOrderDto {
  return {
    status: "PENDING",
    orderStatus: "PAID",
    canRegister: true,
    canModify: false,
    blockReason: null,
    requested: true,
    name: "Comprador Ficticio",
    taxId: "20111111112",
    address: null,
    docType: 80,
    ivaConditionCode: 5,
    reference: null,
    voided: null,
    revisions: [],
    ...overrides,
  };
}

const registered = order({
  status: "REGISTERED_EXTERNAL",
  canRegister: false,
  canModify: true,
  reference: { voucherType: 11, pointOfSale: 7, number: 1234, issuedOn: "2026-11-30", note: null },
  revisions: [
    {
      action: "REGISTERED",
      createdAt: "2026-11-30T15:00:00.000Z",
      actorEmail: "roberto@example.test",
      previous: null,
      next: { voucherType: 11, pointOfSale: 7, number: 1234, issuedOn: "2026-11-30", note: null },
    },
  ],
});

function pendingPage(page: number, totalPages: number) {
  return {
    pending: 22,
    data: [
      {
        orderNumber: `SOJ-0000${page}1`,
        paidAt: "2026-11-30T15:00:00.000Z",
        grandTotal: 45000,
        currency: "ARS",
        invoiceRequested: page === 1,
      },
    ],
    pagination: { page, limit: 20, total: 22, totalPages },
  };
}

const HISTORY = {
  data: [
    {
      id: "e1",
      createdAt: "2026-11-30T15:00:00.000Z",
      actorEmail: "roberto@example.test",
      rangeFrom: "2026-11-01",
      rangeTo: "2026-11-30",
      rowCount: 12,
    },
  ],
  pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
};

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderRoutes(routes: RouteTable, element: React.ReactNode, path = "/x") {
  const fetchMock = stubApi(routes);
  const router = createMemoryRouter(
    [
      { path, element },
      { path: "/admin/orders/:orderNumber", element: <p>Detalle del pedido</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { fetchMock, router };
}

const ok = <T,>(body: T) => ({ status: 200, body });

describe("fiscal section (invoicing page)", () => {
  it("shows a clear message and asks nothing fiscal without permission", async () => {
    const { fetchMock } = renderRoutes(
      { "GET /api/admin/fiscal/capabilities": ok(NO_CAPS) },
      <AdminFiscalSection />,
    );
    expect(
      await screen.findByText(/no tiene permiso para ver ni registrar datos fiscales/),
    ).toBeInTheDocument();
    for (const path of ["pending", "pending-orders", "exports"]) {
      expect(requestsTo(fetchMock, "GET", `/api/admin/fiscal/${path}`)).toHaveLength(0);
    }
    expect(screen.queryByRole("button", { name: "Descargar CSV fiscal" })).not.toBeInTheDocument();
  });

  it("shows the counter without clicking, a paged table linked to the order, and the history", async () => {
    const user = userEvent.setup();
    const { fetchMock, router } = renderRoutes(
      {
        "GET /api/admin/fiscal/capabilities": ok(CAPS),
        "GET /api/admin/fiscal/pending": ok({ pending: 22 }),
        "GET /api/admin/fiscal/pending-orders": (_init, url) =>
          ok(pendingPage(Number(url.searchParams.get("page")), 2)),
        "GET /api/admin/fiscal/exports": ok(HISTORY),
      },
      <AdminFiscalSection />,
    );
    expect(await screen.findByText("Pedidos pagados sin comprobante: 22")).toBeInTheDocument();
    const table = await screen.findByRole("table", { name: "Pedidos pagados sin comprobante" });
    expect(within(table).getByRole("columnheader", { name: "Pedido" })).toBeInTheDocument();
    // Narrow screens scroll the table inside its box instead of the page.
    expect(table.parentElement).toHaveClass("overflow-x-auto");
    expect(within(table).getByRole("link", { name: "SOJ-000011" })).toHaveAttribute(
      "href",
      "/admin/orders/SOJ-000011",
    );
    await user.click(screen.getByRole("button", { name: "Siguiente" }));
    expect(await screen.findByRole("link", { name: "SOJ-000021" })).toBeInTheDocument();
    expect(screen.getByText("Página 2 de 2")).toBeInTheDocument();
    expect(requestsTo(fetchMock, "GET", "/api/admin/fiscal/pending-orders")).toHaveLength(2);
    const history = await screen.findByRole("table", { name: "Exportaciones fiscales realizadas" });
    expect(history).toHaveTextContent("roberto@example.test");
    expect(history).toHaveTextContent("12");
    await user.click(screen.getByRole("link", { name: "SOJ-000021" }));
    expect(router.state.location.pathname).toBe("/admin/orders/SOJ-000021");
  });

  it("explains that the register is closed while the integrated flow is active", async () => {
    renderRoutes(
      {
        "GET /api/admin/fiscal/capabilities": ok({ ...CAPS, manualRegistrationEnabled: false }),
        "GET /api/admin/fiscal/pending": ok({ pending: 0 }),
        "GET /api/admin/fiscal/pending-orders": ok({
          pending: 0,
          data: [],
          pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
        }),
        "GET /api/admin/fiscal/exports": ok({
          data: [],
          pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        }),
      },
      <AdminFiscalSection />,
    );
    expect(
      await screen.findByText(/facturación integrada \(ARCA\) está activada/),
    ).toBeInTheDocument();
    expect(await screen.findByText("No hay pedidos pendientes.")).toBeInTheDocument();
    expect(await screen.findByText("Todavía no se exportó nada.")).toBeInTheDocument();
  });

  it("downloads with the chosen separator and refreshes the history", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }),
    );
    const { fetchMock } = renderRoutes(
      {
        "GET /api/admin/fiscal/capabilities": ok(CAPS),
        "GET /api/admin/fiscal/pending": ok({ pending: 1 }),
        "GET /api/admin/fiscal/pending-orders": ok(pendingPage(1, 1)),
        "GET /api/admin/fiscal/exports": ok(HISTORY),
        "POST /api/admin/fiscal/export.csv": () => ({ status: 200, body: {} }),
      },
      <AdminFiscalSection />,
    );
    const form = await screen.findByRole("form", { name: "Exportar pedidos para el contador" });
    await user.type(within(form).getByLabelText("Desde"), "2026-11-01");
    await user.type(within(form).getByLabelText("Hasta"), "2026-11-30");
    await user.selectOptions(within(form).getByLabelText("Separador de columnas"), "semicolon");
    await user.click(within(form).getByRole("button", { name: "Descargar CSV fiscal" }));
    await waitFor(() =>
      expect(requestsTo(fetchMock, "POST", "/api/admin/fiscal/export.csv")).toHaveLength(1),
    );
    const call = requestsTo(fetchMock, "POST", "/api/admin/fiscal/export.csv")[0]!;
    expect(JSON.parse(String(call[1]?.body))).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
      separator: "semicolon",
    });
  });
});

describe("admin navigation indicator", () => {
  function layout(caps: FiscalCapabilitiesDto) {
    return renderRoutes(
      {
        "GET /api/admin/fiscal/capabilities": ok(caps),
        "GET /api/admin/fiscal/pending": ok({ pending: 5 }),
      },
      <AdminLayout />,
      "/",
    );
  }
  it("shows the pending count next to Facturación only with fiscal permission", async () => {
    const { fetchMock } = layout(CAPS);
    const badge = await screen.findByTestId("fiscal-nav-badge");
    expect(badge).toHaveTextContent("5");
    expect(badge).toHaveAttribute("aria-label", "5 pedidos pagados sin comprobante");
    expect(requestsTo(fetchMock, "GET", "/api/admin/fiscal/pending")).toHaveLength(1);
  });
  it("announces unacknowledged payment anomalies in the alerts entry (live region)", async () => {
    renderRoutes(
      {
        "GET /api/admin/fiscal/capabilities": ok(NO_CAPS),
        "GET /api/admin/alerts/counters": ok({
          unread: 0,
          pendingPreparation: 0,
          paymentAnomalies: 3,
        }),
      },
      <AdminLayout />,
      "/",
    );
    const alerts = await screen.findByRole("link", { name: /^Alertas/ });
    await waitFor(() => expect(alerts).toHaveTextContent("(3 anomalías de pago sin reconocer)"));
    expect(alerts.querySelector('[aria-live="polite"]')).not.toBeNull();
  });
  it("shows nothing and requests nothing without permission", async () => {
    const { fetchMock } = layout(NO_CAPS);
    await screen.findByRole("link", { name: "Facturación" });
    await waitFor(() =>
      expect(requestsTo(fetchMock, "GET", "/api/admin/fiscal/capabilities")).toHaveLength(1),
    );
    expect(screen.queryByTestId("fiscal-nav-badge")).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, "GET", "/api/admin/fiscal/pending")).toHaveLength(0);
  });
});

describe("fiscal panel on the order", () => {
  const path = "/api/admin/fiscal/orders/SOJ-000042";
  const panel = <AdminFiscalOrderPanel orderNumber="SOJ-000042" />;

  it("without permission shows the message and never reads fiscal data", async () => {
    const { fetchMock } = renderRoutes(
      { "GET /api/admin/fiscal/capabilities": ok(NO_CAPS) },
      panel,
    );
    expect(
      await screen.findByText(/no tiene permiso para ver ni registrar datos fiscales/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Consultar datos fiscales" }),
    ).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, "GET", path)).toHaveLength(0);
  });

  it("registers an invoice with labelled fields and a note", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderRoutes(
      {
        "GET /api/admin/fiscal/capabilities": ok(CAPS),
        [`GET ${path}`]: ok(order()),
        [`POST ${path}`]: ok(registered),
      },
      panel,
    );
    await user.click(await screen.findByRole("button", { name: "Consultar datos fiscales" }));
    expect(await screen.findByText("Comprobante pendiente")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Tipo de comprobante"), "11");
    await user.type(screen.getByLabelText("Punto de venta"), "7");
    await user.type(screen.getByLabelText("Número"), "1234");
    await user.type(screen.getByLabelText("Fecha de emisión"), "2026-11-30");
    await user.type(screen.getByLabelText(/Nota \(opcional\)/), "Factura del mostrador");
    await user.click(screen.getByRole("button", { name: "Registrar comprobante ya emitido" }));
    await waitFor(() => expect(requestsTo(fetchMock, "POST", path)).toHaveLength(1));
    expect(JSON.parse(String(requestsTo(fetchMock, "POST", path)[0]![1]?.body))).toEqual({
      voucherType: 11,
      pointOfSale: 7,
      number: 1234,
      issuedOn: "2026-11-30",
      note: "Factura del mostrador",
    });
    expect(await screen.findByText("Comprobante externo registrado")).toBeInTheDocument();
  });

  it("corrects only what changed, then voids with a reason", async () => {
    const user = userEvent.setup();
    const corrected = {
      ...registered,
      reference: { ...registered.reference!, number: 1300 },
    };
    const voided = order({
      voided: { at: "2026-11-30T18:00:00.000Z", reason: "Pedido equivocado" },
    });
    const { fetchMock } = renderRoutes(
      {
        "GET /api/admin/fiscal/capabilities": ok(CAPS),
        [`GET ${path}`]: ok(registered),
        [`PATCH ${path}`]: ok(corrected),
        [`POST ${path}/void`]: ok(voided),
      },
      panel,
    );
    await user.click(await screen.findByRole("button", { name: "Consultar datos fiscales" }));
    await user.click(await screen.findByRole("button", { name: "Corregir comprobante" }));
    const number = screen.getByLabelText("Número");
    expect(number).toHaveValue(1234);
    await user.clear(number);
    await user.type(number, "1300");
    await user.click(screen.getByRole("button", { name: "Guardar corrección" }));
    await waitFor(() => expect(requestsTo(fetchMock, "PATCH", path)).toHaveLength(1));
    expect(JSON.parse(String(requestsTo(fetchMock, "PATCH", path)[0]![1]?.body))).toEqual({
      number: 1300,
    });
    expect(await screen.findByText(/número 1300/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Anular comprobante" }));
    await user.type(screen.getByLabelText("Motivo de la anulación"), "Pedido equivocado");
    await user.click(screen.getByRole("button", { name: "Confirmar anulación" }));
    await waitFor(() => expect(requestsTo(fetchMock, "POST", `${path}/void`)).toHaveLength(1));
    expect(JSON.parse(String(requestsTo(fetchMock, "POST", `${path}/void`)[0]![1]?.body))).toEqual({
      reason: "Pedido equivocado",
    });
    expect(await screen.findByText(/Comprobante anulado el/)).toHaveTextContent(
      "Pedido equivocado",
    );
    expect(
      screen.getByRole("button", { name: "Registrar comprobante ya emitido" }),
    ).toBeInTheDocument();
  });

  it("shows the revision history and the reason edits are blocked", async () => {
    const user = userEvent.setup();
    renderRoutes(
      {
        "GET /api/admin/fiscal/capabilities": ok(CAPS),
        [`GET ${path}`]: ok({
          ...registered,
          canModify: false,
          blockReason: "ARCA_ACTIVE",
        }),
      },
      panel,
    );
    await user.click(await screen.findByRole("button", { name: "Consultar datos fiscales" }));
    expect(
      await screen.findByText(/facturación integrada \(ARCA\) está activada/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Corregir comprobante" })).not.toBeInTheDocument();
    await user.click(screen.getByText(/Historial del comprobante \(1\)/));
    expect(screen.getByText(/Registrado · /)).toHaveTextContent("roberto@example.test");
  });

  it("shows the current order status and keeps editing a voucher of a cancelled order", async () => {
    const user = userEvent.setup();
    renderRoutes(
      {
        "GET /api/admin/fiscal/capabilities": ok(CAPS),
        [`GET ${path}`]: ok({ ...registered, orderStatus: "CANCELLED" }),
      },
      panel,
    );
    await user.click(await screen.findByRole("button", { name: "Consultar datos fiscales" }));
    expect(await screen.findByText("Estado del pedido")).toBeInTheDocument();
    expect(screen.getByText("Cancelado")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Corregir comprobante" })).toBeInTheDocument();
  });

  it("explains an order that belongs to the integrated flow", async () => {
    const user = userEvent.setup();
    renderRoutes(
      {
        "GET /api/admin/fiscal/capabilities": ok(CAPS),
        [`GET ${path}`]: ok(
          order({ status: "INTEGRATED", canRegister: false, blockReason: "INTEGRATED" }),
        ),
      },
      panel,
    );
    await user.click(await screen.findByRole("button", { name: "Consultar datos fiscales" }));
    expect(
      await screen.findByText(/ya está asociado a la facturación integrada/),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Tipo de comprobante")).not.toBeInTheDocument();
  });
});

describe("fiscal status in the orders list", () => {
  const listBody = {
    data: [
      {
        orderNumber: "SOJ-000042",
        createdAt: "2026-11-26T15:00:00.000Z",
        buyerName: "Cliente Ficticio",
        buyerEmail: "cliente@example.test",
        grandTotal: 45000,
        orderStatus: "PAID",
        payment: { status: "APPROVED", failureCode: null, provider: "MERCADOPAGO" },
        paymentState: "APPROVED",
        fulfillment: { stage: null, preparingAt: null, readyAt: null, fulfilledAt: null },
        invoice: null,
        emailStatus: null,
        reservationStatus: "CONSUMED",
        reviewReason: null,
        deliveryMethod: "PICKUP",
        itemCount: 1,
      },
    ],
    counts: { PENDING: 0, PAID: 1, REVIEW: 0, CANCELLED: 0, EXPIRED: 0 },
    pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
  };
  it("adds a column for fiscal admins only", async () => {
    const { fetchMock } = renderRoutes(
      {
        "GET /api/admin/orders": ok(listBody),
        "GET /api/admin/fiscal/capabilities": ok(CAPS),
        "GET /api/admin/fiscal/order-statuses": ok({ statuses: { "SOJ-000042": "PENDING" } }),
      },
      <AdminOnlineOrdersPage />,
    );
    expect(
      await screen.findByRole("columnheader", { name: "Comprobante externo" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("Comprobante pendiente")).toBeInTheDocument();
    expect(requestsTo(fetchMock, "GET", "/api/admin/fiscal/order-statuses")).toHaveLength(1);
  });
  it("does not add the column or ask for statuses without permission", async () => {
    const { fetchMock } = renderRoutes(
      {
        "GET /api/admin/orders": ok(listBody),
        "GET /api/admin/fiscal/capabilities": ok(NO_CAPS),
      },
      <AdminOnlineOrdersPage />,
    );
    await screen.findByRole("link", { name: "SOJ-000042" });
    await waitFor(() =>
      expect(requestsTo(fetchMock, "GET", "/api/admin/fiscal/capabilities")).toHaveLength(1),
    );
    expect(
      screen.queryByRole("columnheader", { name: "Comprobante externo" }),
    ).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, "GET", "/api/admin/fiscal/order-statuses")).toHaveLength(0);
  });
});
