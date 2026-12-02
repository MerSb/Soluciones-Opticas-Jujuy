import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { VariantPricingDto } from "@soluciones-opticas/shared";
import { ProductDetailPage } from "../src/pages/ProductDetailPage";
import { parseStoredCart } from "../src/lib/cart/cart";
import { CART_STORAGE_KEY } from "../src/lib/cart/cart-store";
import { resetBrowserState, stubApi } from "./order-fixtures";

// RF-16 — the product page shows the variant's prices exactly as the API
// sends them: struck-out regular price, final price, «−X %», installments,
// transfer and the 2x1 condition. Nothing is computed in the browser.

const features = vi.hoisted(() => ({ lens: true }));
vi.mock("../src/lib/features", () => ({
  get LENS_COMPATIBILITY_ENABLED() {
    return features.lens;
  },
}));

const NO_BENEFIT: VariantPricingDto = {
  regularPrice: 50000,
  finalPrice: 50000,
  discountPercent: null,
  promotion: null,
  transfer: null,
  installments: null,
};

const DISCOUNTED: VariantPricingDto = {
  regularPrice: 100000,
  finalPrice: 90000,
  discountPercent: 10,
  promotion: { kind: "PERCENTAGE", label: "10 % OFF", conditional: false, endsAt: null },
  transfer: { price: 80000, percentOff: 20, demo: true },
  installments: {
    count: 3,
    interestFree: true,
    amount: 30000,
    demo: true,
    note: "Tarjetas seleccionadas. No participan tarjetas provinciales.",
  },
};

const TWO_FOR_ONE: VariantPricingDto = {
  regularPrice: 60000,
  finalPrice: 60000,
  discountPercent: null,
  promotion: { kind: "TWO_FOR_ONE", label: "2x1", conditional: true, endsAt: null },
  transfer: null,
  installments: null,
};

function variant(id: string, color: string, pricing: VariantPricingDto, extra = {}) {
  return {
    id,
    color,
    material: "Acetato",
    sku: `TJ8604 c${id}`,
    price: pricing.regularPrice,
    inStock: true,
    images: [{ publicId: `img-${id}`, alt: color, isPrimary: true }],
    pricing,
    maxQuantity: 3,
    modelCode: "TJ8604",
    ...extra,
  };
}

function product(variants: ReturnType<typeof variant>[]) {
  return {
    name: "Aviador Demo",
    slug: "aviador-demo",
    kind: "FRAME",
    accessoryRole: null,
    brand: { name: "Marca Demo", slug: "marca-demo" },
    category: { name: "Anteojos", slug: "anteojos" },
    shape: null,
    styles: [],
    price: variants[0]!.price,
    frameMeasurements: {
      lensWidth: null,
      bridgeWidth: null,
      templeLength: null,
      lensHeight: null,
      frameWidth: null,
    },
    variants,
    lensTypes: [
      { id: "l1", name: "Monofocal", slug: "monofocal", description: null },
      { id: "l2", name: "Progresivo", slug: "progresivo", description: null },
    ],
  };
}

function renderPage(body: unknown) {
  const fetchMock = stubApi({
    "GET /api/products/aviador-demo": { status: 200, body },
    "GET /api/products/aviador-demo/related": { status: 200, body: { data: [] } },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: "/products/:slug", element: <ProductDetailPage /> },
      { path: "/checkout", element: <p>Pantalla de checkout</p> },
    ],
    { initialEntries: ["/products/aviador-demo"] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { fetchMock, router };
}

const storedCart = () => parseStoredCart(window.localStorage.getItem(CART_STORAGE_KEY));

beforeEach(() => resetBrowserState());
afterEach(() => vi.unstubAllGlobals());

describe("RF-16 ficha — precios", () => {
  it("sin descuento: un solo precio, sin tachado, sin «−X %», sin cuotas ni transferencia", async () => {
    renderPage(product([variant("1", "Negro", NO_BENEFIT)]));
    const block = await screen.findByTestId("price-block");
    expect(within(block).getByTestId("final-price")).toHaveTextContent("$ 50.000");
    expect(within(block).queryByTestId("regular-price")).toBeNull();
    expect(block).not.toHaveTextContent("%");
    expect(block).not.toHaveTextContent(/cuotas|transferencia/i);
  });

  it("con descuento: regular tachado, final, «−10 %», cuotas, transferencia y jamás «Ahorrás»", async () => {
    renderPage(product([variant("1", "Negro", DISCOUNTED)]));
    const block = await screen.findByTestId("price-block");
    expect(within(block).getByTestId("regular-price").tagName).toBe("S");
    expect(within(block).getByTestId("regular-price")).toHaveTextContent("$ 100.000");
    expect(within(block).getByTestId("final-price")).toHaveTextContent("$ 90.000");
    expect(block).toHaveTextContent("−10 %");
    expect(block).toHaveTextContent("3 cuotas sin interés de $ 30.000");
    expect(block).toHaveTextContent("(demostración)");
    expect(block).toHaveTextContent("No participan tarjetas provinciales.");
    expect(block).toHaveTextContent("$ 80.000 con transferencia");
    expect(block).toHaveTextContent("(simulado)");
    expect(block).toHaveTextContent("Beneficio alternativo, no acumulable.");
    expect(document.body).not.toHaveTextContent(/ahorr/i);
  });

  it("al cambiar de variante cambian todos los precios", async () => {
    const user = userEvent.setup();
    renderPage(product([variant("1", "Negro", DISCOUNTED), variant("2", "Carey", NO_BENEFIT)]));
    const block = await screen.findByTestId("price-block");
    expect(within(block).getByTestId("final-price")).toHaveTextContent("$ 90.000");
    await user.click(screen.getByRole("button", { name: "Carey" }));
    const next = screen.getByTestId("price-block");
    expect(within(next).getByTestId("final-price")).toHaveTextContent("$ 50.000");
    expect(next).not.toHaveTextContent(/cuotas|transferencia|−/);
  });

  it("2x1: una línea condicional, sin precio tachado ni porcentaje", async () => {
    renderPage(product([variant("1", "Negro", TWO_FOR_ONE)]));
    const block = await screen.findByTestId("price-block");
    expect(block).toHaveTextContent("2x1: llevando 2, el de menor precio sin cargo");
    expect(within(block).queryByTestId("regular-price")).toBeNull();
    expect(within(block).getByTestId("final-price")).toHaveTextContent("$ 60.000");
    expect(block).not.toHaveTextContent("%");
  });

  it("cantidad: ofrece 1..maxQuantity de la variante", async () => {
    renderPage(product([variant("1", "Negro", NO_BENEFIT)]));
    const select = await screen.findByLabelText("Cantidad");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["1", "2", "3"]);
  });
});

describe("RF-16 ficha — comprar", () => {
  it("«Comprar ahora» agrega al carrito y va al checkout, sin crear pedidos", async () => {
    const user = userEvent.setup();
    const { fetchMock, router } = renderPage(product([variant("1", "Negro", DISCOUNTED)]));
    await user.selectOptions(await screen.findByLabelText("Cantidad"), "2");
    await user.click(screen.getByRole("button", { name: "Comprar ahora" }));

    expect(router.state.location.pathname).toBe("/checkout");
    expect(storedCart()).toEqual([expect.objectContaining({ variantId: "1", quantity: 2 })]);
    // No order, payment or quote is requested from the product page.
    const writes = fetchMock.mock.calls.filter(([input, init]) => {
      const path = new URL(input).pathname;
      return init?.method === "POST" && /\/(orders|checkout|payment)/.test(path);
    });
    expect(writes).toHaveLength(0);
  });

  it("«Agregar al carrito» es secundario, confirma con aria-live y no navega", async () => {
    const user = userEvent.setup();
    const { router } = renderPage(product([variant("1", "Negro", NO_BENEFIT)]));
    await user.click(await screen.findByRole("button", { name: "Agregar al carrito" }));
    expect(await screen.findByText(/Agregado al carrito/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/products/aviador-demo");
  });

  it("sin stock: ambos botones deshabilitados", async () => {
    renderPage(product([variant("1", "Negro", NO_BENEFIT, { inStock: false, maxQuantity: 0 })]));
    expect(await screen.findByRole("button", { name: "Comprar ahora" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Agregar al carrito" })).toBeDisabled();
  });
});

describe("RF-16 ficha — barra fija en celular", () => {
  let callback: IntersectionObserverCallback | null = null;
  beforeEach(() => {
    callback = null;
    class FakeObserver {
      constructor(cb: IntersectionObserverCallback) {
        callback = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("IntersectionObserver", FakeObserver);
  });

  const report = (isIntersecting: boolean) =>
    act(() => {
      callback?.([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
    });

  it("aparece solo cuando el botón principal no se ve, con el precio final", async () => {
    renderPage(product([variant("1", "Negro", DISCOUNTED)]));
    await screen.findByTestId("price-block");
    report(true);
    expect(screen.queryByTestId("sticky-buy-bar")).toBeNull();
    report(false);
    const bar = screen.getByTestId("sticky-buy-bar");
    expect(bar).toHaveTextContent("$ 90.000");
    expect(within(bar).getByRole("button", { name: "Comprar ahora" })).toBeEnabled();
    report(true);
    expect(screen.queryByTestId("sticky-buy-bar")).toBeNull();
  });

  it("sin stock la barra queda deshabilitada", async () => {
    renderPage(product([variant("1", "Negro", NO_BENEFIT, { inStock: false, maxQuantity: 0 })]));
    await screen.findByTestId("price-block");
    report(false);
    expect(
      within(screen.getByTestId("sticky-buy-bar")).getByRole("button", { name: "Comprar ahora" }),
    ).toBeDisabled();
  });
});

describe("RF-16 ficha — consulta de cristales por WhatsApp", () => {
  it("las opciones son aria-pressed y el mensaje usa la elegida; no hay pedidos ni stock", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderPage(product([variant("1", "Negro", NO_BENEFIT)]));
    const link = await screen.findByRole("link", { name: /Consultar por cristales especiales/ });
    const decode = (href: string) => decodeURIComponent(href.split("?text=")[1]!);
    expect(decode(link.getAttribute("href")!)).toContain(
      "Hola! Estoy interesado en el armazón Aviador Demo de Marca Demo, modelo TJ8604, color Negro, SKU TJ8604 c1. " +
        "Quisiera consultar el precio del anteojo completo con cristales especiales.",
    );

    const chip = screen.getByRole("button", { name: "Progresivo" });
    expect(chip).toHaveAttribute("aria-pressed", "false");
    await user.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(decode(link.getAttribute("href")!)).toContain("con cristales Progresivo.");

    const orderCalls = fetchMock.mock.calls.filter(([input, init]) => {
      const path = new URL(input).pathname;
      return (
        /\/(orders|checkout|payment)/.test(path) || (init?.method === "POST" && /stock/.test(path))
      );
    });
    expect(orderCalls).toHaveLength(0);
    expect(storedCart()).toEqual([]);
  });
});
