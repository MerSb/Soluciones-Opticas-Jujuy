import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CartCheckResponseDto } from "@soluciones-opticas/shared";
import {
  cartLine,
  defaultQuote,
  requestsTo,
  resetBrowserState,
  seedCart,
  stubApi,
  type RouteTable,
} from "./order-fixtures";

// RF-13: a cart line that cannot be bought any more is named — photo, name,
// color, SKU and why — before any order is attempted; the buyer fixes or
// removes only that line and keeps everything typed (RF-15). Each kind of
// error has its own box and leaves once fixed.

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { CheckoutPage } = await import("../src/pages/CheckoutPage");
const { CartPage } = await import("../src/pages/CartPage");

const BRANCH_ID = "66666666-6666-4666-8666-666666666666";
const OPTIONS = {
  status: 200,
  body: {
    pickup: {
      branches: [{ id: BRANCH_ID, name: "Soluciones Ópticas", address: "Alvear 732" }],
      customerPrice: 0,
    },
    delivery: { enabled: false },
  },
};
// The incident: Andina Redondo, Habano, 8 × $41.000, with an id from a
// previous database.
const STALE = cartLine({
  productSlug: "andina-redondo",
  productName: "Andina Redondo",
  variantId: "99999999-9999-4999-8999-999999999999",
  variantSku: "AND-RED-HAB",
  variantColor: "Habano",
  quantity: 8,
  unitPrice: 41000,
});
const GOOD = cartLine({
  productSlug: "cielo-runner",
  productName: "Cielo Runner",
  variantId: "11111111-1111-4111-8111-111111111111",
  variantSku: "CIE-RUN-NEG",
  unitPrice: 52000,
});

/** Cart check answering from a map variantId → problem. */
function cartCheck(problems: Record<string, string>): RouteTable[string] {
  return (init) => {
    const { items } = JSON.parse(String(init!.body)) as {
      items: { productSlug: string; variantId: string }[];
    };
    const body: CartCheckResponseDto = {
      lines: items.map((item) => ({
        ...item,
        problem: (problems[item.variantId] ?? null) as never,
      })),
    };
    return { status: 200, body };
  };
}

function renderShop(routes: RouteTable = {}, start = "/checkout") {
  const fetchMock = stubApi({ "GET /api/checkout/options": OPTIONS, ...routes });
  const router = createMemoryRouter(
    [
      { path: "/checkout", element: <CheckoutPage /> },
      { path: "/cart", element: <CartPage /> },
      { path: "/products/:slug", element: <p>Ficha del producto</p> },
      { path: "/login", element: <p>Ingresar</p> },
      { path: "/order/:orderNumber", element: <p>Pedido creado</p> },
    ],
    { initialEntries: [start] },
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

async function fillGuest(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Nombre"), "Ana");
  await user.type(screen.getByLabelText("Apellido"), "Paz");
  await user.type(screen.getByLabelText("Email"), "ana@example.test");
  await user.type(screen.getByLabelText("Teléfono"), "3885123456");
}

const confirm = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Confirmar pedido" }));

beforeEach(() => {
  resetBrowserState();
  seedCart([STALE, GOOD]);
});
afterEach(() => vi.unstubAllGlobals());

describe("RF-13 — a stale cart is caught before the order", () => {
  it("names the line, sends nothing, and the fix keeps the form and the other product", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock, router } = renderShop({
      "POST /api/checkout/quote": (init) => ({
        status: 200,
        body: defaultQuote(JSON.parse(String(init!.body)).items, "MERCADOPAGO", 52000),
      }),
      "POST /api/checkout/cart-check": cartCheck({ [STALE.variantId]: "VARIANT_UNAVAILABLE" }),
    });
    await fillGuest(user);

    const box = await screen.findByText("Revisá tu carrito");
    expect(box.closest("[role=alert]")).toHaveTextContent(
      "La variante que seleccionaste ya no está disponible. Revisá este producto en tu carrito para continuar con la compra.",
    );
    // The affected line, identified in the summary.
    const summary = screen.getByRole("complementary", { name: "Tu pedido" });
    const item = within(summary).getByText("Andina Redondo").closest("li")!;
    expect(item).toHaveTextContent(/Habano/);
    expect(item).toHaveTextContent(/AND-RED-HAB/);
    expect(item).toHaveTextContent(/ya no está disponible/);

    await confirm(user);
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);
    await waitFor(() => expect(box.closest("[role=alert]")).toHaveFocus());

    // The cart: only that line is marked, with its fix.
    await user.click(
      within(box.closest("[role=alert]")!).getByRole("link", { name: "Revisar el carrito" }),
    );
    expect(await screen.findByText("Un producto necesita revisión.")).toBeInTheDocument();
    const rows = screen.getAllByRole("listitem");
    const stale = rows.find((row) => row.textContent?.includes("Andina Redondo"))!;
    const good = rows.find((row) => row.textContent?.includes("Cielo Runner"))!;
    expect(stale).toHaveAttribute("data-problem", "VARIANT_UNAVAILABLE");
    expect(within(stale).getByRole("link", { name: "Ver el producto" })).toHaveAttribute(
      "href",
      "/products/andina-redondo",
    );
    expect(good).not.toHaveAttribute("data-problem");

    await user.click(within(stale).getByRole("button", { name: /Quitar Andina Redondo/ }));
    expect(screen.queryByText(/necesita revisión/)).toBeNull();
    expect(screen.getByText("Cielo Runner")).toBeInTheDocument();

    await act(() => router.navigate("/checkout"));
    expect(await screen.findByLabelText("Nombre")).toHaveValue("Ana");
    expect(screen.getByLabelText("Teléfono")).toHaveValue("3885123456");
    expect(screen.queryByText("Revisá tu carrito")).toBeNull();
    // Total recalculated without the removed line: 1 × $52.000.
    const totalsBox = screen.getByRole("complementary", { name: "Tu pedido" });
    await waitFor(() => expect(totalsBox).toHaveAttribute("aria-busy", "false"));
    expect(
      within(totalsBox)
        .getByText(/^Total/)
        .closest("div")!,
    ).toHaveTextContent(/52\.000/);
  });

  it("a refusal at confirmation marks the exact line instead of a form error", async () => {
    const user = userEvent.setup({ delay: null });
    renderShop({
      // The check found nothing (or could not run): the API still refuses.
      "POST /api/checkout/cart-check": cartCheck({}),
      "POST /api/checkout/orders": {
        status: 409,
        body: {
          error: {
            code: "CART_ITEM_UNAVAILABLE",
            message: "La variante que seleccionaste ya no está disponible.",
            details: {
              productSlug: STALE.productSlug,
              variantId: STALE.variantId,
              reason: "VARIANT_UNAVAILABLE",
            },
          },
        },
      },
    });
    await fillGuest(user);
    await confirm(user);
    const summary = screen.getByRole("complementary", { name: "Tu pedido" });
    const item = within(summary).getByText("Andina Redondo").closest("li")!;
    await waitFor(() => expect(item).toHaveTextContent(/ya no está disponible/));
    expect(screen.getByText("Revisá tu carrito")).toBeInTheDocument();
    expect(screen.queryByText("Revisá los datos del pedido")).toBeNull();
    expect(screen.getByLabelText("Nombre")).toHaveValue("Ana");
  });

  it("a variant of another product says so — never «not available»", async () => {
    renderShop({
      "POST /api/checkout/cart-check": cartCheck({
        [STALE.variantId]: "VARIANT_PRODUCT_MISMATCH",
      }),
    });
    const summary = await screen.findByRole("complementary", { name: "Tu pedido" });
    const item = within(summary).getByText("Andina Redondo").closest("li")!;
    await waitFor(() => expect(item).toHaveTextContent(/no coinciden con el catálogo/));
    expect(item).not.toHaveTextContent(/ya no está disponible/);
  });
});

describe("RF-13 D — independent errors", () => {
  it("form, cart and connection errors are told apart and leave once fixed", async () => {
    const user = userEvent.setup({ delay: null });
    let refuse = true;
    renderShop({
      "POST /api/checkout/cart-check": cartCheck({}),
      "POST /api/checkout/orders": () => {
        if (refuse) throw new TypeError("Failed to fetch");
        return { status: 201, body: {} };
      },
    });
    await fillGuest(user);
    await confirm(user);
    const connection = await screen.findByText("No pudimos completar el pedido");
    expect(connection.closest("[role=alert]")).toHaveAttribute("data-error-kind", "retry");

    // The buyer asks for an invoice: its fields are a form problem, and the
    // old connection message (about another attempt) is gone.
    await user.click(screen.getByRole("checkbox", { name: "Necesito factura con mis datos" }));
    expect(screen.queryByText("No pudimos completar el pedido")).toBeNull();
    expect(
      screen.getByText("Completá los campos obligatorios para continuar."),
    ).toBeInTheDocument();

    // Filled but wrong is not "missing".
    await user.type(screen.getByLabelText("Nombre completo"), "Ana Paz");
    await user.type(screen.getByLabelText("DNI o CUIL"), "20111111111");
    expect(
      screen.getByText("Revisá los datos marcados en rojo para continuar."),
    ).toBeInTheDocument();
    await user.clear(screen.getByLabelText("DNI o CUIL"));
    await user.type(screen.getByLabelText("DNI o CUIL"), "30111222");
    expect(screen.queryByText(/para continuar\.$/)).toBeNull();
    refuse = false;
  });
});

describe("RF-13 B — buying as a guest", () => {
  it("says no account is needed and offers signing in as an option that comes back here", async () => {
    const user = userEvent.setup({ delay: null });
    const { router } = renderShop({ "POST /api/checkout/cart-check": cartCheck({}) });
    expect(
      await screen.findByText("No necesitás crear una cuenta para comprar."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "ingresar" }));
    expect(router.state.location.pathname).toBe("/login");
    expect(router.state.location.state).toEqual({ from: "/checkout" });
  });

  it("the cart says it too", async () => {
    renderShop({ "POST /api/checkout/cart-check": cartCheck({}) }, "/cart");
    expect(
      await screen.findByText("No necesitás crear una cuenta para comprar."),
    ).toBeInTheDocument();
  });
});
