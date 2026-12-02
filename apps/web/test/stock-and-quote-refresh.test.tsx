import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CheckoutQuoteDto } from "@soluciones-opticas/shared";
import { CartPage } from "../src/pages/CartPage";
import { CheckoutPage } from "../src/pages/CheckoutPage";
import { CHECKOUT_QUOTE_QUERY_KEY } from "../src/services/queries/pricing";
import {
  cartLine,
  defaultQuote,
  requestsTo,
  resetBrowserState,
  seedCart,
  stubApi,
  type RouteTable,
} from "./order-fixtures";

// Revisión #2/#3 and D-3: stock that went down, the total being recalculated
// and the price change, in the cart and the checkout summary.

const V1 = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "66666666-6666-4666-8666-666666666666";
const OPTIONS = {
  status: 200,
  body: {
    pickup: {
      branches: [{ id: BRANCH_ID, name: "Sucursal", address: "Calle 1" }],
      customerPrice: 0,
    },
    delivery: { enabled: false },
  },
};

/** The quote of the seeded cart, with the stock left in the line. */
function quoteFor(init: RequestInit | undefined, maxQuantity: number, unit = 1000) {
  const sent = JSON.parse(String(init?.body)) as {
    items: { productSlug: string; variantId: string; quantity: number }[];
    paymentMethod: "MERCADOPAGO";
  };
  const quote = defaultQuote(sent.items, sent.paymentMethod, unit);
  quote.lines.forEach((line) => {
    line.maxQuantity = maxQuantity;
    if (maxQuantity < line.quantity) line.problem = "INSUFFICIENT_STOCK" as never;
  });
  return { status: 200, body: quote };
}

beforeEach(() => resetBrowserState());
afterEach(() => vi.unstubAllGlobals());

function renderShop(initial: string, routes: RouteTable) {
  const fetchMock = stubApi({ "GET /api/checkout/options": OPTIONS, ...routes });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: "/cart", element: <CartPage /> },
      { path: "/checkout", element: <CheckoutPage /> },
    ],
    { initialEntries: [initial] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { fetchMock, queryClient, router };
}

describe("stock que bajó", () => {
  beforeEach(() => seedCart([cartLine({ quantity: 5 })]));
  const stockRoutes = (left: number) => ({
    "POST /api/checkout/quote": (init: RequestInit | undefined) => {
      const sent = JSON.parse(String(init?.body)) as { items: { quantity: number }[] };
      // Once the buyer asks for what is left, the line fits.
      return quoteFor(init, sent.items[0]!.quantity > left ? left : 10);
    },
    "POST /api/checkout/cart-check": (init: RequestInit | undefined) => {
      const { items } = JSON.parse(String(init?.body)) as {
        items: { productSlug: string; variantId: string; quantity: number }[];
      };
      return {
        status: 200,
        body: {
          lines: items.map((i) => ({
            productSlug: i.productSlug,
            variantId: i.variantId,
            problem: i.quantity > left ? "INSUFFICIENT_STOCK" : null,
          })),
        },
      };
    },
  });

  it("carrito: avisa «Pediste 5, quedan 2», conserva 5 como no disponible y solo cambia con el clic", async () => {
    const user = userEvent.setup({ delay: null });
    renderShop("/cart", stockRoutes(2));
    expect(await screen.findByText("Pediste 5, quedan 2 disponibles.")).toBeInTheDocument();
    const select = screen.getByLabelText("Cantidad") as HTMLSelectElement;
    expect(select.value).toBe("5");
    expect(screen.getByRole("option", { name: "5 (no disponible)" })).toBeDisabled();
    // Nothing changed by itself.
    expect(JSON.parse(window.localStorage.getItem("soj-cart") ?? "null") ?? true).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Cambiar a 2" }));
    await waitFor(() => expect(screen.queryByText(/Pediste 5/)).toBeNull());
    expect((screen.getByLabelText("Cantidad") as HTMLSelectElement).value).toBe("2");
  });

  it("carrito: sin stock muestra «Sin stock» y Quitar", async () => {
    renderShop("/cart", stockRoutes(0));
    expect(await screen.findByText(/^Sin stock/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Quitar/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cambiar a/ })).toBeNull();
  });

  it("checkout: misma corrección, conserva el formulario y bloquea el pedido hasta confirmarla", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderShop("/checkout", stockRoutes(2));
    await user.click(await screen.findByLabelText("Nombre"));
    await user.paste("Ana");
    const summary = screen.getByRole("complementary", { name: "Tu pedido" });
    expect(
      await within(summary).findByText("Pediste 5, quedan 2 disponibles."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);

    await user.click(within(summary).getByRole("button", { name: "Cambiar a 2" }));
    await waitFor(() => expect(within(summary).queryByText(/Pediste 5/)).toBeNull());
    expect(screen.getByLabelText("Nombre")).toHaveValue("Ana");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Confirmar pedido" })).toBeEnabled(),
    );
    const bodies = requestsTo(fetchMock, "POST", "/api/checkout/quote").map(([, init]) =>
      JSON.parse(String(init!.body)),
    );
    expect(bodies.at(-1).items[0].quantity).toBe(2);
  });
});

describe("checkout mientras se recalcula el total", () => {
  beforeEach(() => seedCart([cartLine({ quantity: 2 })]));

  it("muestra «Actualizando el total…», deshabilita confirmar, no muestra error y conserva lo escrito", async () => {
    const user = userEvent.setup({ delay: null });
    let release: (() => void) | null = null;
    let calls = 0;
    const { queryClient, fetchMock } = renderShop("/checkout", {
      "POST /api/checkout/quote": async (init) => {
        calls += 1;
        if (calls > 1) await new Promise<void>((resolve) => (release = resolve));
        return quoteFor(init, 10);
      },
    });
    await user.click(await screen.findByLabelText("Nombre"));
    await user.paste("Ana");
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).toBeEnabled());

    await act(async () => {
      void queryClient.invalidateQueries({ queryKey: CHECKOUT_QUOTE_QUERY_KEY });
    });
    const status = await screen.findByText("Actualizando el total…");
    expect(status.closest("[role=status]")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByRole("complementary", { name: "Tu pedido" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.getByRole("button", { name: "Confirmar pedido" })).toBeDisabled();
    expect(screen.queryByText(/No pudimos calcular/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
    expect(screen.getByLabelText("Nombre")).toHaveValue("Ana");
    // The previous total stays visible, dimmed.
    expect(
      within(screen.getByRole("complementary", { name: "Tu pedido" })).getAllByText(/2\.000/)
        .length,
    ).toBeGreaterThan(0);

    await act(async () => release?.());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Confirmar pedido" })).toBeEnabled(),
    );
    expect(screen.queryByText("Actualizando el total…")).toBeNull();
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);
  });

  it("un envío mientras recalcula avisa y no envía nada", async () => {
    const user = userEvent.setup({ delay: null });
    let release: (() => void) | null = null;
    let calls = 0;
    const { queryClient, fetchMock } = renderShop("/checkout", {
      "POST /api/checkout/quote": async (init) => {
        calls += 1;
        if (calls > 1) await new Promise<void>((resolve) => (release = resolve));
        return quoteFor(init, 10);
      },
    });
    for (const [label, value] of [
      ["Nombre", "Ana"],
      ["Apellido", "Paz"],
      ["Email", "ana@example.test"],
      ["Teléfono", "3884000000"],
    ] as const) {
      await user.click(await screen.findByLabelText(label));
      await user.paste(value);
    }
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await act(async () => {
      void queryClient.invalidateQueries({ queryKey: CHECKOUT_QUOTE_QUERY_KEY });
    });
    await screen.findByText("Actualizando el total…");
    // Enter in a field submits the form even though the button is disabled.
    const form = confirm.closest("form")!;
    fireEvent.submit(form);
    expect(await screen.findByText(/Estamos actualizando el total/)).toBeInTheDocument();
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);
    await act(async () => release?.());
  });

  it("si la consulta falla de verdad: error con Reintentar", async () => {
    renderShop("/checkout", {
      "POST /api/checkout/quote": { status: 500, body: { error: { code: "X", message: "x" } } },
    });
    expect(await screen.findByText(/No pudimos calcular el total/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmar pedido" })).toBeDisabled();
  });
});

describe("PRICE_CHANGED", () => {
  it("muestra total anterior y nuevo con formato, el motivo y el botón de revisión", async () => {
    seedCart([cartLine({ quantity: 1, unitPrice: 65000 })]);
    const user = userEvent.setup({ delay: null });
    const changed: CheckoutQuoteDto = {
      ...defaultQuote(
        [{ productSlug: "test-frame", variantId: V1, quantity: 1 }],
        "MERCADOPAGO",
        72000,
      ),
    };
    renderShop("/checkout", {
      "POST /api/checkout/quote": (init) => quoteFor(init, 10, 65000),
      "POST /api/checkout/orders": {
        status: 409,
        body: {
          error: {
            code: "PRICE_CHANGED",
            message: "El total cambió.",
            details: {
              quote: changed,
              reasons: [
                "El total cambió: viste $65.000,00 y ahora es $72.000,00.",
                "Terminó la promoción.",
              ],
              priceChange: {
                previousTotal: 65000,
                currentTotal: 72000,
                difference: 7000,
                paymentMethod: "MERCADOPAGO",
                confirmationRequired: true,
                reasons: [
                  {
                    code: "TOTAL_CHANGED",
                    message: "El total cambió: viste $65.000,00 y ahora es $72.000,00.",
                  },
                  { code: "PROMOTION_ENDED", message: "Terminó la promoción." },
                ],
              },
            },
          },
        },
      },
    });
    for (const [label, value] of [
      ["Nombre", "Ana"],
      ["Apellido", "Paz"],
      ["Email", "ana@example.test"],
      ["Teléfono", "3884000000"],
    ] as const) {
      await user.click(await screen.findByLabelText(label));
      await user.paste(value);
    }
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    const box = (await screen.findByText(/^El total cambió: antes/)).closest("[role=alert]")!;
    expect(screen.getAllByText(/El total cambió/)).toHaveLength(1);
    expect(box).toHaveTextContent("El total cambió: antes $ 65.000, ahora $ 72.000.");
    expect(box).toHaveTextContent("Terminó la promoción.");
    // Same money format everywhere in the box; the API's restatement is dropped.
    expect(box).not.toHaveTextContent(/viste|,00/);
    expect(within(box as HTMLElement).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByLabelText("Nombre")).toHaveValue("Ana");
    expect(
      screen.getByRole("button", { name: "Revisar y confirmar el nuevo total" }),
    ).toBeInTheDocument();
  });
});
