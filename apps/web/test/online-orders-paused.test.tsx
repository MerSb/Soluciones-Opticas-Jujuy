import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { OnlineSalesStateDto } from "@soluciones-opticas/shared";
import { CartPage } from "../src/pages/CartPage";
import { CheckoutPage } from "../src/pages/CheckoutPage";
import { PaymentCta } from "../src/components/orders/PaymentCta";
import { CART_STORAGE_KEY } from "../src/lib/cart/cart-store";
import {
  cartLine,
  defaultQuote,
  orderDto,
  requestsTo,
  resetBrowserState,
  seedCart,
  stubApi,
  type Reply,
  type RouteTable,
} from "./order-fixtures";

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
vi.mock("../src/content/site-content", async (original) => {
  const mod = await original<typeof import("../src/content/site-content")>();
  return { ...mod, siteContent: { ...mod.siteContent, whatsappNumber: "5493880000000" } };
});
const { AdminOnlineSalesPage } = await import("../src/pages/admin/AdminOnlineSalesPage");

vi.setConfig({ testTimeout: 20000 });

const BRANCH_ID = "66666666-6666-4666-8666-666666666666";
const options = (open: boolean) => ({
  status: 200,
  body: {
    pickup: {
      branches: [{ id: BRANCH_ID, name: "Sucursal", address: "Calle 1" }],
      customerPrice: 0,
    },
    delivery: { enabled: false },
    paymentMethods: [
      { method: "MERCADOPAGO", label: "Mercado Pago", demo: false, transferPercentOff: null },
    ],
    onlineOrders: { open },
  },
});
const PAUSED_503 = {
  status: 503,
  body: { error: { code: "ONLINE_ORDERS_PAUSED", message: "Las compras online están pausadas." } },
};
type Items = { productSlug: string; variantId: string; quantity: number }[];
const quoteRoute: RouteTable = {
  "POST /api/checkout/quote": (init) => ({
    status: 200,
    body: defaultQuote((JSON.parse(String(init?.body)) as { items: Items }).items),
  }),
  "POST /api/checkout/cart-check": (init) => ({
    status: 200,
    body: {
      lines: (JSON.parse(String(init?.body)) as { items: Items }).items.map((i) => ({
        ...i,
        problem: null,
      })),
    },
  }),
};

function renderApp(initial: string, routes: RouteTable) {
  const fetchMock = stubApi({ ...quoteRoute, ...routes });
  const router = createMemoryRouter(
    [
      { path: "/cart", element: <CartPage /> },
      { path: "/checkout", element: <CheckoutPage /> },
      { path: "/order/:n", element: <p>Order page</p> },
    ],
    { initialEntries: [initial] },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { fetchMock };
}

async function fillContact(user: ReturnType<typeof userEvent.setup>) {
  for (const [label, value] of [
    ["Nombre", "Ana"],
    ["Apellido", "Paz"],
    ["Email", "ana@example.test"],
    ["Teléfono", "3884000000"],
  ] as const) {
    await user.click(await screen.findByLabelText(label));
    await user.paste(value);
  }
}

beforeEach(() => resetBrowserState());
afterEach(() => vi.unstubAllGlobals());

describe("RF-18 — tienda con ventas pausadas", () => {
  it("checkout: avisa, ofrece WhatsApp, deshabilita confirmar y conserva carrito y datos", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderApp("/checkout", { "GET /api/checkout/options": options(false) });
    await fillContact(user);
    const notice = await screen.findByText(/Las compras online están pausadas en este momento/);
    const box = notice.closest("[data-notice]") as HTMLElement;
    const link = within(box).getByRole("link", { name: /Consultar por WhatsApp/ });
    expect(link.getAttribute("href")).toMatch(/^https:\/\/wa\.me\/5493880000000/);
    const confirmPaused = screen.getByRole("button", { name: "Confirmar pedido" });
    expect(confirmPaused).toHaveAttribute("aria-disabled", "true");
    expect(confirmPaused).toHaveAccessibleDescription(/Las compras online están pausadas/);
    confirmPaused.focus();
    expect(confirmPaused).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);
    expect(screen.getByLabelText("Nombre")).toHaveValue("Ana");
    expect(window.localStorage.getItem(CART_STORAGE_KEY)).not.toBeNull();
    // Prices keep working while paused.
    expect(requestsTo(fetchMock, "POST", "/api/checkout/quote").length).toBeGreaterThan(0);
  });

  it("checkout abierto: sin aviso", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    renderApp("/checkout", { "GET /api/checkout/options": options(true) });
    await screen.findByRole("button", { name: "Confirmar pedido" });
    expect(document.querySelector("[data-notice]")).toBeNull();
  });

  it("carrito: avisa, deja ir al checkout y no cambia el carrito", async () => {
    seedCart([cartLine({ quantity: 2 })]);
    renderApp("/cart", { "GET /api/checkout/options": options(false) });
    await screen.findByText(/Las compras online están pausadas en este momento/);
    expect(screen.getByRole("link", { name: "Ir al checkout" })).toHaveAttribute(
      "href",
      "/checkout",
    );
  });

  it("503 al confirmar: aviso, carrito, datos e Idempotency-Key intactos y options se vuelve a leer", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    const user = userEvent.setup({ delay: null });
    const keys: Array<string | null> = [];
    let open = true;
    const { fetchMock } = renderApp("/checkout", {
      "GET /api/checkout/options": () => options(open),
      "POST /api/checkout/orders": (init): Reply => {
        keys.push(new Headers(init?.headers).get("Idempotency-Key"));
        return PAUSED_503;
      },
    });
    await fillContact(user);
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).toBeEnabled());
    open = false; // the shop pauses while the buyer is here
    await user.click(confirm);
    await screen.findByText(/Las compras online están pausadas en este momento/);
    expect(screen.getByRole("button", { name: "Confirmar pedido" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByLabelText("Nombre")).toHaveValue("Ana");
    expect(window.localStorage.getItem(CART_STORAGE_KEY)).not.toBeNull();
    expect(requestsTo(fetchMock, "GET", "/api/checkout/options").length).toBeGreaterThan(1);
    // The Idempotency-Key is kept: a retry of an order made before the
    // pause returns that order instead of creating another.
    expect(keys[0]).toBeTruthy();
    expect(JSON.parse(window.sessionStorage.getItem("soj.checkout.idempotency")!).key).toBe(
      keys[0],
    );
  });
});

describe("RF-18 — pago de un pedido existente con ventas pausadas", () => {
  it("503: aviso con WhatsApp, no «pago fallido»", async () => {
    stubApi({
      "GET /api/auth/session": { status: 200, body: { user: null, canRefresh: false } },
      "POST /api/orders/SOJ-000123/payment": PAUSED_503,
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <PaymentCta order={orderDto()} token={"T".repeat(43)} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Pagar con Mercado Pago" }));
    await screen.findByText(/Las compras online están pausadas en este momento/);
    expect(screen.getByRole("link", { name: /Consultar por WhatsApp/ })).toBeInTheDocument();
    expect(screen.queryByText(/No pudimos conectar con Mercado Pago/)).toBeNull();
    expect(screen.getByRole("button", { name: "Pagar con Mercado Pago" })).toBeEnabled();
  });
});

describe("Punto 6 — motivos de PRICE_CHANGED por código", () => {
  async function trigger(details: Record<string, unknown>) {
    seedCart([cartLine({ quantity: 1 })]);
    const user = userEvent.setup({ delay: null });
    renderApp("/checkout", {
      "GET /api/checkout/options": options(true),
      "POST /api/checkout/orders": {
        status: 409,
        body: { error: { code: "PRICE_CHANGED", message: "x", details } },
      },
    });
    await fillContact(user);
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    return waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-error-kind=price-changed]");
      expect(el).not.toBeNull();
      return el!;
    });
  }
  const quote = defaultQuote([], "MERCADOPAGO", 2000);

  it("filtra por código: un motivo de otro código con texto «El total cambió…» se muestra", async () => {
    const box = await trigger({
      quote,
      reasons: ["x"],
      priceChange: {
        previousTotal: 1000,
        currentTotal: 2000,
        difference: 1000,
        paymentMethod: "MERCADOPAGO",
        confirmationRequired: true,
        reasons: [
          { code: "TOTAL_CHANGED", message: "Texto del total que no se repite." },
          { code: "PROMOTION_ENDED", message: "El total cambió porque terminó la promoción." },
        ],
      },
    });
    const items = within(box)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(items).toEqual(["El total cambió porque terminó la promoción."]);
    expect(box).not.toHaveTextContent("Texto del total que no se repite.");
    expect(box).toHaveTextContent(/antes \$\s?1\.000, ahora \$\s?2\.000/);
  });

  it("sin priceChange (respuesta legada): lista los motivos legados enteros", async () => {
    const box = await trigger({
      quote,
      reasons: ["El total cambió: viste $1.000,00 y ahora es $2.000,00.", "Otro motivo."],
    });
    expect(
      within(box)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["El total cambió: viste $1.000,00 y ahora es $2.000,00.", "Otro motivo."]);
  });

  it("DISCOUNT_NOT_CONFIRMED (sin total previo): no inventa «antes»", async () => {
    const box = await trigger({
      quote,
      reasons: ["Confirmá el nuevo total."],
      priceChange: {
        previousTotal: null,
        currentTotal: 2000,
        difference: null,
        paymentMethod: "MERCADOPAGO",
        confirmationRequired: true,
        reasons: [{ code: "DISCOUNT_NOT_CONFIRMED", message: "Confirmá el nuevo total." }],
      },
    });
    expect(box).toHaveTextContent(/El total ahora es/);
    expect(box).not.toHaveTextContent(/antes/);
    expect(box).toHaveTextContent("Confirmá el nuevo total.");
  });
});

// ---------------- admin ----------------

const EVENT = {
  id: "e1",
  action: "PAUSE" as const,
  reasonCode: "PRICE_REVIEW" as const,
  note: "Revisamos precios",
  versionAfter: 2,
  actor: { id: "a1", name: "Roberto Admin" },
  createdAt: "2026-11-27T12:00:00.000Z",
};
const state = (over: Partial<OnlineSalesStateDto> = {}): OnlineSalesStateDto => ({
  open: true,
  lockedBy: null,
  env: "on",
  adminPaused: false,
  reasonCode: null,
  note: null,
  version: 1,
  updatedAt: "2026-11-27T10:00:00.000Z",
  updatedBy: { id: "a1", name: "Roberto Admin" },
  history: [],
  ...over,
});

function renderAdmin(routes: RouteTable) {
  const fetchMock = stubApi(routes);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <AdminOnlineSalesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return fetchMock;
}

describe("RF-18 — admin «Ventas online»", () => {
  it.each([
    [state(), /Abiertas/],
    [
      state({
        open: false,
        lockedBy: "ADMIN_PAUSED",
        adminPaused: true,
        reasonCode: "PRICE_REVIEW",
        version: 2,
        history: [EVENT],
      }),
      /Pausadas por administración/,
    ],
    [
      state({ open: false, lockedBy: "ENV_LOCK", env: "off" }),
      /Bloqueadas por la configuración del servidor/,
    ],
    [state({ open: false, lockedBy: "SAFETY_BREAKER" }), /Bloqueadas por una barrera de seguridad/],
  ])("muestra el estado %#", async (body, label) => {
    renderAdmin({ "GET /api/admin/online-sales": { status: 200, body } });
    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/ONLINE_ORDERS|PAYMENTS_MODE|env/i);
  });

  it("muestra quién, cuándo, motivo e historial", async () => {
    renderAdmin({
      "GET /api/admin/online-sales": {
        status: 200,
        body: state({
          open: false,
          lockedBy: "ADMIN_PAUSED",
          adminPaused: true,
          reasonCode: "PRICE_REVIEW",
          note: "Revisamos precios",
          version: 2,
          history: [EVENT],
        }),
      },
    });
    await screen.findByText(/Pausadas por administración/);
    expect(screen.getAllByText(/Roberto Admin/).length).toBeGreaterThan(1);
    expect(screen.getAllByText(/Revisión de precios/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Pausó las ventas/)).toBeInTheDocument();
  });

  it("pausar: el diálogo exige motivo, envía confirm y expectedVersion y refleja el nuevo estado", async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> = {};
    const fetchMock = renderAdmin({
      "GET /api/admin/online-sales": { status: 200, body: state() },
      "PUT /api/admin/online-sales": (init) => {
        body = JSON.parse(String(init?.body));
        return {
          status: 200,
          body: state({
            open: false,
            lockedBy: "ADMIN_PAUSED",
            adminPaused: true,
            reasonCode: "MAINTENANCE",
            version: 2,
            history: [{ ...EVENT, reasonCode: "MAINTENANCE" }],
          }),
        };
      },
    });
    await user.click(await screen.findByRole("button", { name: "Pausar ventas" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Pausar ventas" });
    expect(confirm).toBeDisabled();
    await user.selectOptions(within(dialog).getByLabelText(/Motivo/), "MAINTENANCE");
    await user.type(within(dialog).getByLabelText(/Nota/), "  Corte breve ");
    await user.click(confirm);
    await screen.findByText(/Pausadas por administración/);
    expect(body).toEqual({
      paused: true,
      expectedVersion: 1,
      confirm: true,
      reasonCode: "MAINTENANCE",
      note: "Corte breve",
    });
    expect(requestsTo(fetchMock, "PUT", "/api/admin/online-sales")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Reanudar ventas" })).toBeEnabled();
  });

  it("cancelar el diálogo no envía nada", async () => {
    const user = userEvent.setup();
    const fetchMock = renderAdmin({
      "GET /api/admin/online-sales": { status: 200, body: state() },
    });
    await user.click(await screen.findByRole("button", { name: "Pausar ventas" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancelar" }),
    );
    expect(requestsTo(fetchMock, "PUT", "/api/admin/online-sales")).toHaveLength(0);
  });

  it.each(["ENV_LOCK", "SAFETY_BREAKER"] as const)(
    "reanudar queda deshabilitado con explicación si lockedBy es %s",
    async (lockedBy) => {
      renderAdmin({
        "GET /api/admin/online-sales": {
          status: 200,
          body: state({
            open: false,
            lockedBy,
            adminPaused: true,
            reasonCode: "OTHER",
            version: 3,
          }),
        },
      });
      const button = await screen.findByRole("button", { name: "Reanudar ventas" });
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).not.toBeDisabled();
      expect(button).toHaveAccessibleDescription(/No se pueden reanudar desde acá/);
      button.focus();
      expect(button).toHaveFocus();
      await userEvent.click(button);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("409 VERSION_CONFLICT: avisa y recarga el estado actual", async () => {
    const user = userEvent.setup();
    let gets = 0;
    renderAdmin({
      "GET /api/admin/online-sales": () => {
        gets += 1;
        return {
          status: 200,
          body:
            gets === 1
              ? state()
              : state({
                  open: false,
                  lockedBy: "ADMIN_PAUSED",
                  adminPaused: true,
                  reasonCode: "OTHER",
                  version: 2,
                }),
        };
      },
      "PUT /api/admin/online-sales": {
        status: 409,
        body: { error: { code: "VERSION_CONFLICT", message: "x" } },
      },
    });
    await user.click(await screen.findByRole("button", { name: "Pausar ventas" }));
    const dialog = await screen.findByRole("dialog");
    await user.selectOptions(within(dialog).getByLabelText(/Motivo/), "OTHER");
    await user.click(within(dialog).getByRole("button", { name: "Pausar ventas" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Otra persona cambió el estado/);
    await user.click(within(alert).getByRole("button", { name: /Recargar/ }));
    await screen.findByText(/Pausadas por administración/);
    expect(gets).toBe(2);
  });

  it("409 ONLINE_ORDERS_LOCKED: explica que sigue cerrado por el servidor", async () => {
    const user = userEvent.setup();
    renderAdmin({
      "GET /api/admin/online-sales": {
        status: 200,
        body: state({
          open: false,
          lockedBy: "ADMIN_PAUSED",
          adminPaused: true,
          reasonCode: "OTHER",
          version: 2,
        }),
      },
      "PUT /api/admin/online-sales": {
        status: 409,
        body: { error: { code: "ONLINE_ORDERS_LOCKED", message: "x" } },
      },
    });
    await user.click(await screen.findByRole("button", { name: "Reanudar ventas" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Reanudar ventas" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/siguen cerradas por el servidor/);
  });
});
