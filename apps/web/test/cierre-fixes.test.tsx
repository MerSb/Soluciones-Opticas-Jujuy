import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  CartCheckResponseDto,
  ProductDetail,
  ProductVariantDto,
} from "@soluciones-opticas/shared";
import { CartPage } from "../src/pages/CartPage";
import { CheckoutPage } from "../src/pages/CheckoutPage";
import { ProductDetailPage } from "../src/pages/ProductDetailPage";
import { AddToCartSection } from "../src/components/products/AddToCartSection";
import { FRAME_ONLY_SELECTION } from "../src/lib/lens-configuration";
import {
  cartLine,
  defaultQuote,
  requestsTo,
  resetBrowserState,
  seedCart,
  stubApi,
  type RouteTable,
} from "./order-fixtures";

// QA de cierre (D-1, D-2, O-4 y revisiones a–d): cada corrección con su prueba.

const BRANCH_ID = "66666666-6666-4666-8666-666666666666";
const GONE = "99999999-9999-4999-8999-999999999999";
const OPTIONS = {
  status: 200,
  body: {
    pickup: {
      branches: [{ id: BRANCH_ID, name: "Sucursal", address: "Calle 1" }],
      customerPrice: 0,
    },
    delivery: { enabled: false },
    paymentMethods: [
      { method: "MERCADOPAGO", label: "Mercado Pago", demo: false, transferPercentOff: null },
      {
        method: "BANK_TRANSFER",
        label: "Transferencia bancaria",
        demo: true,
        transferPercentOff: 20,
      },
    ],
  },
};

type Items = { productSlug: string; variantId: string; quantity: number }[];
const itemsOf = (init: RequestInit | undefined) =>
  (JSON.parse(String(init?.body)) as { items: Items }).items;

function cartCheck(problem: string | null): RouteTable[string] {
  return (init) => {
    const body: CartCheckResponseDto = {
      lines: itemsOf(init).map((item) => ({ ...item, problem: problem as never })),
    };
    return { status: 200, body };
  };
}

/** What the API quotes for a variant that is not there: no stock, price 0. */
function goneQuote(init: RequestInit | undefined) {
  const quote = defaultQuote(itemsOf(init), "MERCADOPAGO", 0);
  quote.lines.forEach((line) => {
    line.maxQuantity = 0;
    line.problem = "VARIANT_UNAVAILABLE" as never;
  });
  return { status: 200, body: quote };
}

function renderApp(initial: string, routes: RouteTable) {
  const fetchMock = stubApi({ "GET /api/checkout/options": OPTIONS, ...routes });
  const router = createMemoryRouter(
    [
      { path: "/cart", element: <CartPage /> },
      { path: "/checkout", element: <CheckoutPage /> },
    ],
    { initialEntries: [initial] },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { fetchMock, client };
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
afterEach(() => {
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
});

describe("D-1 — línea con un problema que no es de stock, en el resumen del checkout", () => {
  it.each([
    ["VARIANT_UNAVAILABLE", /ya no está disponible/],
    ["VARIANT_PRODUCT_MISMATCH", /no coinciden con el catálogo/],
    ["PRODUCT_UNAVAILABLE", /producto ya no está disponible/],
  ])(
    "%s muestra su motivo real, sin «Sin stock» ni $ 0, y no deja confirmar",
    async (problem, copy) => {
      seedCart([cartLine({ productName: "Andina Redondo", variantId: GONE, quantity: 1 })]);
      const user = userEvent.setup({ delay: null });
      const { fetchMock } = renderApp("/checkout", {
        "POST /api/checkout/quote": goneQuote,
        "POST /api/checkout/cart-check": cartCheck(problem),
      });
      await fillContact(user);
      const summary = screen.getByRole("complementary", { name: "Tu pedido" });
      const item = within(summary).getByText("Andina Redondo").closest("li")!;
      await waitFor(() => expect(item).toHaveTextContent(copy));
      expect(item).not.toHaveTextContent(/Sin stock|pediste/i);
      expect(item).not.toHaveTextContent(/\$\s?0(?!\d|\.)/);
      expect(item).not.toHaveTextContent(/c\/u/);
      expect(within(item).getByRole("link", { name: "Corregilo en el carrito" })).toHaveAttribute(
        "href",
        "/cart",
      );
      await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
      expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);
    },
  );

  it("la falta de stock real sigue diciendo «Sin stock» (no se pierde)", async () => {
    seedCart([cartLine({ productName: "Andina Redondo", quantity: 3 })]);
    renderApp("/checkout", {
      "POST /api/checkout/quote": (init) => {
        const quote = defaultQuote(itemsOf(init));
        quote.lines.forEach((line) => (line.maxQuantity = 0));
        return { status: 200, body: quote };
      },
      "POST /api/checkout/cart-check": cartCheck(null),
    });
    const summary = await screen.findByRole("complementary", { name: "Tu pedido" });
    expect(await within(summary).findByText(/^Sin stock: pediste 3/)).toBeInTheDocument();
  });
});

describe("Revisión (a) — aviso de cambio de precio que ya no corresponde al carrito", () => {
  it("una respuesta tardía de otro medio de pago se descarta y no reaparece al volver", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    const user = userEvent.setup({ delay: null });
    let answer: ((reply: { status: number; body: unknown }) => void) | null = null;
    renderApp("/checkout", {
      "POST /api/checkout/quote": (init) => ({
        status: 200,
        body: defaultQuote(itemsOf(init), "MERCADOPAGO", 1000),
      }),
      "POST /api/checkout/cart-check": cartCheck(null),
      "POST /api/checkout/orders": () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    await fillContact(user);
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(answer).not.toBeNull());

    // The buyer switches method while the order is in flight, then the old
    // answer (PRICE_CHANGED for Mercado Pago) arrives.
    await user.click(screen.getByRole("radio", { name: /Transferencia/ }));
    await act(async () => {
      answer!({
        status: 409,
        body: {
          error: {
            code: "PRICE_CHANGED",
            message: "x",
            details: { quote: defaultQuote([], "MERCADOPAGO", 1000), reasons: ["Cambió."] },
          },
        },
      });
    });
    expect(screen.queryByText(/El total cambió/)).toBeNull();
    // Back to the method the answer was for: it must not come back.
    await user.click(screen.getByRole("radio", { name: /Mercado Pago/ }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/El total cambió/)).toBeNull();
  });
});

describe("Revisión — motivos del aviso de cambio de precio", () => {
  it("descarta solo el «El total cambió: …» repetido y conserva los demás motivos", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    const user = userEvent.setup({ delay: null });
    renderApp("/checkout", {
      "POST /api/checkout/quote": (init) => ({
        status: 200,
        body: defaultQuote(itemsOf(init), "MERCADOPAGO", 1000),
      }),
      "POST /api/checkout/cart-check": cartCheck(null),
      "POST /api/checkout/orders": {
        status: 409,
        body: {
          error: {
            code: "PRICE_CHANGED",
            message: "x",
            details: {
              quote: defaultQuote([], "MERCADOPAGO", 2000),
              reasons: [
                "El total cambió: viste $1.000,00 y ahora es $2.000,00.",
                "Cambió el medio de pago: ahora es Mercado Pago.",
                "Ya no hay una promoción vigente para este producto.",
              ],
              priceChange: {
                previousTotal: 1000,
                currentTotal: 2000,
                difference: 1000,
                paymentMethod: "MERCADOPAGO",
                confirmationRequired: true,
                reasons: [
                  {
                    code: "TOTAL_CHANGED",
                    message: "El total cambió: viste $1.000,00 y ahora es $2.000,00.",
                  },
                  {
                    code: "PAYMENT_METHOD_CHANGED",
                    message: "Cambió el medio de pago: ahora es Mercado Pago.",
                    matchesMethod: "MERCADOPAGO",
                  },
                  {
                    code: "PROMOTION_ENDED",
                    message: "Ya no hay una promoción vigente para este producto.",
                  },
                ],
              },
            },
          },
        },
      },
    });
    await fillContact(user);
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    const box = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-error-kind=price-changed]");
      expect(el).not.toBeNull();
      return el!;
    });
    const items = within(box)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(items).toEqual([
      "Cambió el medio de pago: ahora es Mercado Pago.",
      "Ya no hay una promoción vigente para este producto.",
    ]);
    // The first reason is not repeated as a list item (the header says it once).
    expect(within(box).getAllByText(/El total cambió/)).toHaveLength(1);
  });
});

describe("Revisión (b) — total pausado por falta de red", () => {
  it("confirmar no vuelve en silencio: avisa con un alert accesible y no envía nada", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderApp("/checkout", {
      "POST /api/checkout/quote": (init) => ({
        status: 200,
        body: defaultQuote(itemsOf(init)),
      }),
      "POST /api/checkout/cart-check": cartCheck(null),
    });
    await fillContact(user);
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).toBeEnabled());
    // The connection drops, then another method is chosen: its total has
    // never been asked and cannot be (paused: neither loading nor failed).
    onlineManager.setOnline(false);
    await user.click(screen.getByRole("radio", { name: /Transferencia/ }));
    await waitFor(() => expect(confirm).toBeDisabled());
    fireEvent.submit(confirm.closest("form")!);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "No pudimos actualizar el total. Revisá tu conexión e intentá de nuevo.",
    );
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);
  });
});

describe("Revisión (c) y O-4 — carrito", () => {
  it("sin stock: «Cantidad» no es una etiqueta de un span; el texto se lee entero", async () => {
    seedCart([cartLine({ quantity: 5 })]);
    renderApp("/cart", {
      "POST /api/checkout/quote": (init) => {
        const quote = defaultQuote(itemsOf(init));
        quote.lines.forEach((line) => (line.maxQuantity = 0));
        return { status: 200, body: quote };
      },
      "POST /api/checkout/cart-check": cartCheck("INSUFFICIENT_STOCK"),
    });
    expect(await screen.findByText("5 (no disponible)")).toBeInTheDocument();
    // Every <label for> points at a real form control.
    for (const label of Array.from(document.querySelectorAll("label[for]"))) {
      const target = document.getElementById(label.getAttribute("for")!);
      expect(target?.tagName).toMatch(/^(INPUT|SELECT|TEXTAREA|BUTTON)$/);
    }
    expect(screen.queryByLabelText("Cantidad")).toBeNull();
    expect(screen.getByText("Cantidad:")).toBeInTheDocument();
  });

  it("O-4: con una línea en revisión «Ir al checkout» no es un enlace: está deshabilitado y explica por qué", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderApp("/cart", {
      "POST /api/checkout/quote": (init) => ({ status: 200, body: defaultQuote(itemsOf(init)) }),
      "POST /api/checkout/cart-check": cartCheck("VARIANT_UNAVAILABLE"),
    });
    const button = await screen.findByRole("button", { name: "Ir al checkout" });
    expect(screen.queryByRole("link", { name: "Ir al checkout" })).toBeNull();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription(
      "Corregí o quitá el producto marcado para continuar.",
    );
    await user.click(button);
    expect(screen.getByRole("heading", { name: "Tu carrito" })).toBeInTheDocument();
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);
  });

  it("el foco no se pierde cuando «Ir al checkout» pasa de botón a enlace", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    let problem: string | null = "VARIANT_UNAVAILABLE";
    const { client } = renderApp("/cart", {
      "POST /api/checkout/quote": (init) => ({ status: 200, body: defaultQuote(itemsOf(init)) }),
      "POST /api/checkout/cart-check": (init) => ({
        status: 200,
        body: {
          lines: itemsOf(init).map((item) => ({ ...item, problem: problem as never })),
        } satisfies CartCheckResponseDto,
      }),
    });
    const button = await screen.findByRole("button", { name: "Ir al checkout" });
    act(() => button.focus());
    expect(button).toHaveFocus();
    problem = null;
    await act(async () => {
      await client.invalidateQueries();
    });
    const link = await screen.findByRole("link", { name: "Ir al checkout" });
    expect(link).toHaveFocus();
  });

  it("si «Ir al checkout» no tenía el foco, el cambio no se lo roba a otro elemento", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    let problem: string | null = "VARIANT_UNAVAILABLE";
    const { client } = renderApp("/cart", {
      "POST /api/checkout/quote": (init) => ({ status: 200, body: defaultQuote(itemsOf(init)) }),
      "POST /api/checkout/cart-check": (init) => ({
        status: 200,
        body: {
          lines: itemsOf(init).map((item) => ({ ...item, problem: problem as never })),
        } satisfies CartCheckResponseDto,
      }),
    });
    await screen.findByRole("button", { name: "Ir al checkout" });
    problem = null;
    await act(async () => {
      await client.invalidateQueries();
    });
    const link = await screen.findByRole("link", { name: "Ir al checkout" });
    expect(link).not.toHaveFocus();
  });

  it("O-4: con el carrito sano «Ir al checkout» sigue siendo un enlace", async () => {
    seedCart([cartLine({ quantity: 1 })]);
    renderApp("/cart", {
      "POST /api/checkout/quote": (init) => ({ status: 200, body: defaultQuote(itemsOf(init)) }),
      "POST /api/checkout/cart-check": cartCheck(null),
    });
    expect(await screen.findByRole("link", { name: "Ir al checkout" })).toHaveAttribute(
      "href",
      "/checkout",
    );
    expect(screen.queryByRole("button", { name: "Ir al checkout" })).toBeNull();
  });
});

describe("D-2 — barra fija con el botón parcialmente visible", () => {
  let callback: IntersectionObserverCallback | null = null;
  let options: IntersectionObserverInit | undefined;
  beforeEach(() => {
    class FakeObserver {
      constructor(cb: IntersectionObserverCallback, opts?: IntersectionObserverInit) {
        callback = cb;
        options = opts;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("IntersectionObserver", FakeObserver);
  });
  const variant = {
    id: "11111111-1111-4111-8111-111111111111",
    color: "Negro",
    material: "Acetato",
    sku: "SKU-1",
    price: 50000,
    inStock: true,
    images: [],
    pricing: {
      regularPrice: 50000,
      finalPrice: 50000,
      discountPercent: null,
      promotion: null,
      transfer: null,
      installments: null,
    },
    maxQuantity: 3,
  } as unknown as ProductVariantDto;
  const product = {
    name: "Cielo Runner",
    slug: "cielo-runner",
    brand: { name: "Marca", slug: "marca" },
  } as unknown as ProductDetail;
  const report = (isIntersecting: boolean, intersectionRatio: number) =>
    act(() => {
      callback?.(
        [{ isIntersecting, intersectionRatio } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

  function renderSection() {
    stubApi({});
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <AddToCartSection
            product={product}
            variant={variant}
            lensTypes={[]}
            selection={FRAME_ONLY_SELECTION}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("6 px visibles de un botón de 44 (≈14 %): la barra aparece", () => {
    renderSection();
    expect(options?.threshold).toEqual(expect.arrayContaining([0, 0.98, 1]));
    report(true, 6 / 44);
    expect(screen.getByTestId("sticky-buy-bar")).toBeInTheDocument();
  });

  it("botón completo (100 %): no hay barra", () => {
    renderSection();
    report(false, 0);
    expect(screen.getByTestId("sticky-buy-bar")).toBeInTheDocument();
    report(true, 1);
    expect(screen.queryByTestId("sticky-buy-bar")).toBeNull();
  });
});

describe("Revisión (d) — orden de foco igual al visual en celular", () => {
  const PRODUCT_DETAIL = {
    name: "Cielo Runner",
    slug: "cielo-runner",
    kind: "FRAME",
    brand: { name: "Marca", slug: "marca" },
    category: { name: "Sol", slug: "sol" },
    shape: null,
    styles: [],
    price: 45000,
    frameMeasurements: {
      lensWidth: 58,
      bridgeWidth: 14,
      templeLength: 140,
      lensHeight: 50,
      frameWidth: 138,
    },
    variants: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        color: "Negro",
        material: "Metal",
        sku: "CIE-1",
        price: 45000,
        inStock: true,
        images: [{ publicId: "img1", alt: "Negro", isPrimary: true }],
      },
    ],
  };

  function stubMatchMedia(phone: boolean) {
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: phone && query.includes("max-width"),
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
  }

  async function renderPage() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const path = new URL(url).pathname;
        const json = (body: unknown, ok = true, status = 200) => ({
          ok,
          status,
          json: async () => body,
        });
        if (path === "/api/auth/me")
          return json({ error: { code: "UNAUTHENTICATED" } }, false, 401);
        if (path === "/api/favorites") return json([]);
        if (path.endsWith("/related")) return json({ data: [] });
        if (path === "/api/accessories/included") {
          return json({
            case: { configured: false, options: [] },
            cord: { configured: false, options: [] },
            customCord: { configured: false, options: [], surcharge: 4000 },
          });
        }
        return json(PRODUCT_DETAIL);
      }),
    );
    const router = createMemoryRouter(
      [{ path: "/products/:slug", element: <ProductDetailPage /> }],
      { initialEntries: ["/products/cielo-runner"] },
    );
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { level: 1, name: "Cielo Runner" });
    const slot = document.querySelector("[data-slot=included-accessories]")!;
    const add = screen.getAllByRole("button", { name: "Agregar al carrito" })[0]!;
    return { slot, add };
  }

  it("celular: el botón de compra queda antes en el DOM (Tab = orden visual) y ya no se usa order-first", async () => {
    stubMatchMedia(true);
    const { slot, add } = await renderPage();
    expect(add.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector(".max-sm\\:order-first")).toBeNull();
  });

  it("pantalla ancha: se mantiene el orden de siempre (accesorios, luego compra)", async () => {
    stubMatchMedia(false);
    const { slot, add } = await renderPage();
    expect(slot.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("celular: el evento change de matchMedia reordena y el listener se quita al desmontar", async () => {
    let listener: (() => void) | null = null;
    const removed: unknown[] = [];
    const state = { matches: false };
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return state.matches && query.includes("max-width");
      },
      media: query,
      addEventListener: (_: string, cb: () => void) => {
        listener = cb;
      },
      removeEventListener: (_: string, cb: () => void) => removed.push(cb),
    }));
    const { slot, add } = await renderPage();
    expect(slot.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(listener).not.toBeNull();
    state.matches = true;
    act(() => listener!());
    const slot2 = document.querySelector("[data-slot=included-accessories]")!;
    const add2 = screen.getAllByRole("button", { name: "Agregar al carrito" })[0]!;
    expect(add2.compareDocumentPosition(slot2) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    expect(removed).toContain(listener);
  });
});
