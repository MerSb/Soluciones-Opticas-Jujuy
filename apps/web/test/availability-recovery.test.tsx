import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { parseStoredCart } from "../src/lib/cart/cart";
import { CART_STORAGE_KEY } from "../src/lib/cart/cart-store";
import { CartPage } from "../src/pages/CartPage";
import { unavailableLines } from "../src/lib/cart/unavailable-lines";
import { clearRateLimitPause } from "../src/lib/cart/quote-freshness";
import {
  cartLine,
  defaultQuote,
  requestsTo,
  resetBrowserState,
  seedCart,
  stubApi,
} from "./order-fixtures";

// Stock that comes back, and how many questions the cart asks the API
// (quote + cart-check share a limit of 120 per 15 min per IP).

const V1 = "11111111-1111-4111-8111-111111111111";
type Sent = { items: { productSlug: string; variantId: string; quantity: number }[] };

/** The API's side: how much stock the variant has right now. */
function shop(state: { left: number; status?: number; retryAfter?: number }) {
  const limited = () =>
    state.status === 429
      ? {
          status: 429,
          headers: { "Retry-After": String(state.retryAfter ?? 30) },
          body: {
            error: {
              code: "RATE_LIMITED",
              message: "Demasiadas consultas.",
              details: { retryAfterSeconds: state.retryAfter ?? 30 },
            },
          },
        }
      : null;
  return stubApi({
    "POST /api/checkout/quote": (init) => {
      const sent = JSON.parse(String(init?.body)) as Sent;
      const rejected = limited();
      if (rejected) return rejected;
      const quote = defaultQuote(sent.items);
      quote.lines.forEach((line) => {
        line.maxQuantity = Math.min(10, state.left);
        if (state.left < line.quantity) line.problem = "INSUFFICIENT_STOCK" as never;
      });
      return { status: 200, body: quote };
    },
    "POST /api/checkout/cart-check": (init) => {
      const sent = JSON.parse(String(init?.body)) as Sent;
      const rejected = limited();
      if (rejected) return rejected;
      return {
        status: 200,
        body: {
          lines: sent.items.map((item) => ({
            productSlug: item.productSlug,
            variantId: item.variantId,
            problem: item.quantity > state.left ? "INSUFFICIENT_STOCK" : null,
          })),
        },
      };
    },
  });
}

function renderCart() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: "/cart", element: <CartPage /> },
      { path: "/elsewhere", element: <p>otra página</p> },
    ],
    { initialEntries: ["/cart"] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

const quantityInCart = () =>
  parseStoredCart(window.localStorage.getItem(CART_STORAGE_KEY)).map((line) => line.quantity);
const asks = (fetchMock: ReturnType<typeof stubApi>) =>
  requestsTo(fetchMock, "POST", "/api/checkout/quote").length +
  requestsTo(fetchMock, "POST", "/api/checkout/cart-check").length;

/** Time the API-side caches see pass, without waiting for it. */
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  resetBrowserState();
  clearRateLimitPause();
  seedCart([cartLine({ quantity: 5 })]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

describe("la línea sin stock se recupera sola cuando vuelve a haber", () => {
  it("al volver a la pestaña: vuelve el selector, sin tocar la cantidad pedida", async () => {
    const state = { left: 0 };
    shop(state);
    renderCart();
    expect(await screen.findByText(/^Sin stock/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Cantidad")).toBeNull();

    state.left = 10;
    later(9_000);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    const select = (await screen.findByLabelText("Cantidad")) as HTMLSelectElement;
    expect(select.value).toBe("5");
    expect(screen.queryByText(/^Sin stock/)).toBeNull();
    expect(quantityInCart()).toEqual([5]);
    expect(await screen.findByText(/ya hay stock de un producto/)).toBeInTheDocument();
  });

  it("al recuperar la conexión", async () => {
    const state = { left: 0 };
    shop(state);
    renderCart();
    await screen.findByText(/^Sin stock/);
    state.left = 10;
    later(9_000);
    act(() => onlineManager.setOnline(false));
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByLabelText("Cantidad")).toBeInTheDocument();
    expect(quantityInCart()).toEqual([5]);
  });

  it("al entrar de nuevo al carrito", async () => {
    const state = { left: 0 };
    const fetchMock = shop(state);
    const { router } = renderCart();
    await screen.findByText(/^Sin stock/);
    await act(() => router.navigate("/elsewhere"));
    state.left = 10;
    later(9_000);
    await act(() => router.navigate("/cart"));
    expect(await screen.findByLabelText("Cantidad")).toBeInTheDocument();
    expect(asks(fetchMock)).toBe(4); // two on the first visit, two on coming back
  });

  it("con «Actualizar disponibilidad», aunque la respuesta sea reciente", async () => {
    const user = userEvent.setup({ delay: null });
    const state = { left: 0 };
    shop(state);
    renderCart();
    await screen.findByText(/^Sin stock/);
    state.left = 10;
    await user.click(screen.getByRole("button", { name: "Actualizar disponibilidad" }));
    expect(await screen.findByLabelText("Cantidad")).toBeInTheDocument();
    expect(quantityInCart()).toEqual([5]);
    // The refresh button is only for lines that need it.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Actualizar disponibilidad" })).toBeNull(),
    );
  });

  it("si todavía no alcanza, mantiene el aviso y no cambia la cantidad", async () => {
    const user = userEvent.setup({ delay: null });
    const state = { left: 2 };
    shop(state);
    renderCart();
    expect(await screen.findByText("Pediste 5, quedan 2 disponibles.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Actualizar disponibilidad" }));
    expect(await screen.findByText(/todavía no hay stock suficiente/)).toBeInTheDocument();
    expect(screen.getByText("Pediste 5, quedan 2 disponibles.")).toBeInTheDocument();
    expect((screen.getByLabelText("Cantidad") as HTMLSelectElement).value).toBe("5");
    expect(quantityInCart()).toEqual([5]);
  });

  it("una línea que el pedido rechazó se recupera al volver a mirar, no antes", async () => {
    const state = { left: 10 };
    const fetchMock = shop(state);
    unavailableLines.mark(V1);
    later(10); // the buyer looks again after the refusal, not in the same instant
    renderCart();
    // Entering the cart asks again and the answer is clean: the mark goes.
    await waitFor(() => expect(screen.queryByText(/No hay stock suficiente/)).toBeNull());
    expect(requestsTo(fetchMock, "POST", "/api/checkout/cart-check").length).toBeGreaterThan(0);
    expect(quantityInCart()).toEqual([5]);
  });
});

describe("cuántas consultas cuesta el carrito", () => {
  it("un carrito sano no se vuelve a consultar al volver en pocos segundos", async () => {
    const fetchMock = shop({ left: 10 });
    const { router } = renderCart();
    await waitFor(() => expect(asks(fetchMock)).toBe(2));
    await act(() => router.navigate("/elsewhere"));
    await act(() => router.navigate("/cart"));
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await screen.findByLabelText("Cantidad");
    expect(asks(fetchMock)).toBe(2);
    // ...but it is asked again once the answer is old.
    later(25_000);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(asks(fetchMock)).toBe(4));
  });

  it("cambios rápidos de cantidad: una sola consulta de cada tipo al terminar", async () => {
    const fetchMock = shop({ left: 10 });
    renderCart();
    await waitFor(() => expect(asks(fetchMock)).toBe(2));
    const select = screen.getByLabelText("Cantidad");
    for (const value of ["2", "3", "4", "6", "7"]) {
      fireEvent.change(select, { target: { value } });
    }
    // Nothing is asked while the buyer is still choosing...
    expect(asks(fetchMock)).toBe(2);
    // ...and the old answer is not shown for the new quantity.
    expect(screen.getAllByText(/estimado/).length).toBeGreaterThan(0);
    await waitFor(() => expect(asks(fetchMock)).toBe(4));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(asks(fetchMock)).toBe(4);
    expect(quantityInCart()).toEqual([7]);
    const quotes = requestsTo(fetchMock, "POST", "/api/checkout/quote");
    expect((JSON.parse(String(quotes.at(-1)![1]!.body)) as Sent).items[0]!.quantity).toBe(7);
  });
});

describe("429: se respeta el tiempo que pide la API", () => {
  it("muestra un mensaje claro, no consulta antes y retoma cuando pasa el tiempo", async () => {
    const user = userEvent.setup({ delay: null });
    const state = { left: 0, status: 429, retryAfter: 2 };
    const fetchMock = shop(state);
    renderCart();
    expect(await screen.findByText(/Hay muchas consultas en este momento/)).toBeInTheDocument();
    const before = asks(fetchMock);
    expect(before).toBe(2); // one of each: no retry by itself
    const refresh = screen.getByRole("button", { name: "Actualizar disponibilidad" });
    expect(refresh).toHaveAttribute("aria-disabled", "true");
    refresh.focus();
    expect(refresh).toHaveFocus(); // not disabled: keeps the keyboard focus

    // Focus, reconnect and the button do not reach the network during the wait.
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    act(() => onlineManager.setOnline(false));
    act(() => onlineManager.setOnline(true));
    await user.click(screen.getByRole("button", { name: "Actualizar disponibilidad" }));
    expect(asks(fetchMock)).toBe(before);

    // When the wait is over the cart asks again by itself.
    state.status = 200;
    state.left = 10;
    later(2_000);
    await waitFor(() => expect(asks(fetchMock)).toBe(before + 2), { timeout: 3000 });
    expect(await screen.findByLabelText("Cantidad")).toBeInTheDocument();
    expect(screen.queryByText(/Hay muchas consultas/)).toBeNull();
  });
});
