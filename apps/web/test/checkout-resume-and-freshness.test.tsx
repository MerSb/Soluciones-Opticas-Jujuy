import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OnlineOrdersPausedNotice } from "../src/components/checkout/OnlineOrdersPausedNotice";
import { unavailableLines } from "../src/lib/cart/unavailable-lines";
import { noteRevalidation } from "../src/lib/cart/quote-freshness";
import {
  GUEST_TOKEN,
  cartLine,
  orderDto,
  requestsTo,
  resetBrowserState,
  seedCart,
  stubApi,
  type Reply,
  type RouteTable,
} from "./order-fixtures";

// RF-18 / RF-13 final fixes: a checkout left open while the shop resumes,
// the whole 503 → resume → retry flow with ONE idempotency key, the notice
// text, and the freshness of the cart after a stock refusal.

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
vi.mock("../src/content/site-content", async (original) => {
  const mod = await original<typeof import("../src/content/site-content")>();
  return { ...mod, siteContent: { ...mod.siteContent, whatsappNumber: "5493880000000" } };
});
const { CheckoutPage } = await import("../src/pages/CheckoutPage");
const { CartPage } = await import("../src/pages/CartPage");

vi.setConfig({ testTimeout: 20000 });

const BRANCH_ID = "66666666-6666-4666-8666-666666666666";
const options = (open: boolean): Reply => ({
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
const PAUSED_503: Reply = {
  status: 503,
  body: { error: { code: "ONLINE_ORDERS_PAUSED", message: "Las compras online están pausadas." } },
};
const CREATED = {
  orderNumber: "SOJ-000123",
  accessToken: GUEST_TOKEN,
  status: "PENDING_PAYMENT",
  paymentStatus: "NOT_STARTED",
  currency: "ARS",
  itemsSubtotal: 1000,
  customerShippingPrice: 0,
  grandTotal: 1000,
  requiresOpticalConsultation: false,
  stockReservedUntil: "2026-09-25T15:30:00.000Z",
};
type Items = { productSlug: string; variantId: string; quantity: number }[];
const cartCheckOk = (init?: RequestInit): Reply => ({
  status: 200,
  body: {
    lines: (JSON.parse(String(init?.body)) as { items: Items }).items.map((i) => ({
      ...i,
      problem: null,
    })),
  },
});

function renderApp(initial: string, routes: RouteTable) {
  const fetchMock = stubApi({
    "POST /api/checkout/cart-check": cartCheckOk,
    "GET /api/orders/SOJ-000123": { status: 200, body: orderDto() },
    ...routes,
  });
  const router = createMemoryRouter(
    [
      { path: "/cart", element: <CartPage /> },
      { path: "/checkout", element: <CheckoutPage /> },
      { path: "/order/:n", element: <p>Pedido creado</p> },
    ],
    { initialEntries: [initial] },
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

describe("RF-18 — checkout abierto mientras se reanudan las ventas", () => {
  it("al volver el foco o la conexión vuelve a leer las opciones y destraba el checkout", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    let open = false;
    const { fetchMock } = renderApp("/checkout", {
      "GET /api/checkout/options": () => options(open),
    });
    await screen.findByText(/Las compras online están pausadas en este momento/);
    const reads = () => requestsTo(fetchMock, "GET", "/api/checkout/options").length;
    const before = reads();

    open = true; // the shop resumes while the tab is in the background
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await waitFor(() => expect(document.querySelector("[data-notice]")).toBeNull());
    expect(screen.getByRole("button", { name: "Confirmar pedido" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("«Volver a intentar» relee las opciones; si siguen pausadas lo dice y mantiene el foco", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    const user = userEvent.setup({ delay: null });
    let open = false;
    const { fetchMock } = renderApp("/checkout", {
      "GET /api/checkout/options": () => options(open),
    });
    const retry = await screen.findByRole("button", { name: "Volver a intentar" });
    const before = requestsTo(fetchMock, "GET", "/api/checkout/options").length;
    retry.focus();
    await user.click(retry);
    expect(await screen.findByText(/Seguimos con las compras pausadas/)).toBeInTheDocument();
    expect(requestsTo(fetchMock, "GET", "/api/checkout/options").length).toBe(before + 1);
    expect(screen.getByRole("button", { name: "Volver a intentar" })).toHaveFocus();

    open = true;
    await user.click(screen.getByRole("button", { name: "Volver a intentar" }));
    await waitFor(() => expect(document.querySelector("[data-notice]")).toBeNull());
  });

  it("de punta a punta: 503 → options abre → reintentar → misma Idempotency-Key y un solo POST exitoso", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    const user = userEvent.setup({ delay: null });
    let open = true;
    const posts: { key: string | null; status: number }[] = [];
    const { fetchMock } = renderApp("/checkout", {
      "GET /api/checkout/options": () => options(open),
      "POST /api/checkout/orders": (init): Reply => {
        const reply: Reply = open ? { status: 201, body: CREATED } : PAUSED_503;
        posts.push({
          key: new Headers(init?.headers).get("Idempotency-Key"),
          status: reply.status,
        });
        return reply;
      },
    });
    await fillContact(user);
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).not.toHaveAttribute("aria-disabled", "true"));

    open = false; // the shop pauses between the options read and the click
    await user.click(confirm);
    await screen.findByText(/Las compras online están pausadas en este momento/);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.status).toBe(503);

    open = true; // the shop resumes; the buyer asks again
    await user.click(screen.getByRole("button", { name: "Volver a intentar" }));
    await waitFor(() => expect(document.querySelector("[data-notice]")).toBeNull());
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    expect(await screen.findByText("Pedido creado")).toBeInTheDocument();

    expect(posts.map((p) => p.status)).toEqual([503, 201]);
    expect(posts[0]?.key).toBeTruthy();
    expect(posts[1]?.key).toBe(posts[0]?.key);
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(2);
  });
});

describe("RF-18 — texto del aviso sobre un pedido existente", () => {
  it("no afirma que no hubo cobro", () => {
    render(<OnlineOrdersPausedNotice order />);
    expect(screen.getByText(/No iniciamos un nuevo pago/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/No se cobró nada/);
  });
});

describe("RF-13 — después de un rechazo por stock el carrito pide datos frescos", () => {
  it("OUT_OF_STOCK invalida la cotización y la verificación (no se reusan 20 s)", async () => {
    const line = cartLine({ quantity: 2 });
    seedCart([line]);
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderApp("/checkout", {
      "GET /api/checkout/options": options(true),
      "POST /api/checkout/orders": {
        status: 409,
        body: {
          error: {
            code: "OUT_OF_STOCK",
            message: "No hay stock.",
            details: { variantId: line.variantId },
          },
        },
      },
    });
    await fillContact(user);
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).not.toHaveAttribute("aria-disabled", "true"));
    const quotes = () => requestsTo(fetchMock, "POST", "/api/checkout/quote").length;
    const checks = () => requestsTo(fetchMock, "POST", "/api/checkout/cart-check").length;
    const [q0, c0] = [quotes(), checks()];
    await user.click(confirm);
    await waitFor(() => expect(quotes()).toBeGreaterThan(q0));
    await waitFor(() => expect(checks()).toBeGreaterThan(c0));
  });
});

describe("RF-13 — una respuesta que empezó antes de mirar de nuevo no destraba la línea", () => {
  it("la verificación en vuelo al volver a la pestaña no cuenta; una posterior sí", async () => {
    const line = cartLine({ quantity: 1 });
    seedCart([line]);
    unavailableLines.mark(line.variantId, "INSUFFICIENT_STOCK");
    const user = userEvent.setup({ delay: null });
    const release: Array<() => void> = [];
    let calls = 0;
    renderApp("/cart", {
      "GET /api/checkout/options": options(true),
      "POST /api/checkout/cart-check": (init) => {
        calls += 1;
        if (calls === 1) {
          // started when the cart was entered; answers (healthy) later
          return new Promise<Reply>((resolve) => release.push(() => resolve(cartCheckOk(init))));
        }
        return cartCheckOk(init);
      },
    });
    await screen.findByText(/No hay stock suficiente de esta variante/);
    await waitFor(() => expect(calls).toBe(1));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
      noteRevalidation(); // the buyer looks again after that request started
      release.splice(0).forEach((fn) => fn());
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    // That healthy answer is older than the second look: the mark stays.
    expect(screen.getByText(/No hay stock suficiente de esta variante/)).toBeInTheDocument();

    // A check asked after looking again does lift it.
    await user.click(screen.getByRole("button", { name: "Actualizar disponibilidad" }));
    await waitFor(() =>
      expect(screen.queryByText(/No hay stock suficiente de esta variante/)).toBeNull(),
    );
  });
});
