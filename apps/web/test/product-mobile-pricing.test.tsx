import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  ProductDetail,
  ProductVariantDto,
  PublicLensTypeDto,
  VariantPricingDto,
} from "@soluciones-opticas/shared";
import { AddToCartSection } from "../src/components/products/AddToCartSection";
import { parseStoredCart } from "../src/lib/cart/cart";
import { CART_STORAGE_KEY } from "../src/lib/cart/cart-store";
import { env } from "../src/lib/env";
import { FRAME_ONLY_SELECTION } from "../src/lib/lens-configuration";
import { resetBrowserState, stubApi } from "./order-fixtures";

// RF-14 D-1/Revisión #4 — fixed purchase bar with the promotion, and the
// cart's informative unit price (final frame price + lens, never mixing the
// regular price in).

const LENS_ID = "22222222-2222-4222-8222-222222222222";

const DISCOUNTED: VariantPricingDto = {
  regularPrice: 100000,
  finalPrice: 90000,
  discountPercent: 10,
  promotion: { kind: "PERCENTAGE", label: "10 % OFF", conditional: false, endsAt: null },
  transfer: null,
  installments: null,
};
const PLAIN: VariantPricingDto = {
  regularPrice: 50000,
  finalPrice: 50000,
  discountPercent: null,
  promotion: null,
  transfer: null,
  installments: null,
};

const variantOf = (pricing: VariantPricingDto) =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
    color: "Negro",
    material: "Acetato",
    sku: "SKU-1",
    price: pricing.regularPrice,
    inStock: true,
    images: [],
    pricing,
    maxQuantity: 3,
  }) as unknown as ProductVariantDto;

const PRODUCT = {
  name: "Aviador Demo",
  slug: "aviador-demo",
  brand: { name: "Marca Demo", slug: "marca-demo" },
} as unknown as ProductDetail;

const LENS = {
  id: LENS_ID,
  name: "Monofocal",
  slug: "monofocal",
  description: null,
  price: 20000,
  supportsCustomGraduation: false,
  isFeatured: false,
  treatments: [],
  options: [],
  available: true,
} as unknown as PublicLensTypeDto;

function renderSection(pricing: VariantPricingDto, { lens = false }: { lens?: boolean } = {}) {
  stubApi({
    // The quote carries the REGULAR frame price on purpose: it must not leak in.
    "GET /api/products/aviador-demo/quote": {
      status: 200,
      body: {
        product: { name: "Aviador Demo", slug: "aviador-demo" },
        frame: {
          variantId: variantOf(pricing).id,
          sku: "SKU-1",
          color: "Negro",
          material: null,
          inStock: true,
        },
        lens: {
          lensTypeId: LENS_ID,
          lensTypeName: "Monofocal",
          lensOptionId: null,
          lensOptionName: null,
          treatments: [],
        },
        graduation: { mode: "NONE", requiresOpticalConsultation: false },
        framePrice: pricing.regularPrice,
        lensPrice: 20000,
        total: pricing.regularPrice + 20000,
      },
    },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AddToCartSection
          product={PRODUCT}
          variant={variantOf(pricing)}
          lensTypes={lens ? [LENS] : []}
          selection={lens ? { ...FRAME_ONLY_SELECTION, lensTypeId: LENS_ID } : FRAME_ONLY_SELECTION}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const storedCart = () => parseStoredCart(window.localStorage.getItem(CART_STORAGE_KEY));

let callback: IntersectionObserverCallback | null = null;
beforeEach(() => {
  resetBrowserState();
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
afterEach(() => {
  vi.unstubAllGlobals();
  env.onlineLensSales = false;
});

const report = (isIntersecting: boolean) =>
  act(() => {
    callback?.([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
  });

describe("barra fija en celular con promoción", () => {
  it("muestra el precio anterior tachado, el −10 % y el final", () => {
    renderSection(DISCOUNTED);
    report(false);
    const bar = screen.getByTestId("sticky-buy-bar");
    expect(within(bar).getByTestId("sticky-regular-price").tagName).toBe("S");
    expect(bar).toHaveTextContent("$ 100.000");
    expect(bar).toHaveTextContent("−10 %");
    expect(bar).toHaveTextContent("$ 90.000");
    expect(within(bar).getByRole("button", { name: "Comprar ahora" })).toBeEnabled();
  });

  it("sin promoción: solo el precio final, sin tachado ni porcentaje", () => {
    renderSection(PLAIN);
    report(false);
    const bar = screen.getByTestId("sticky-buy-bar");
    expect(bar).toHaveTextContent("$ 50.000");
    expect(within(bar).queryByTestId("sticky-regular-price")).toBeNull();
    expect(bar).not.toHaveTextContent("%");
  });

  it("aparece solo cuando el botón principal no se ve", () => {
    renderSection(DISCOUNTED);
    report(true);
    expect(screen.queryByTestId("sticky-buy-bar")).toBeNull();
    report(false);
    expect(screen.getByTestId("sticky-buy-bar")).toBeInTheDocument();
  });
});

describe("precio unitario informativo del carrito", () => {
  it("armazón solo: el precio final con promoción, nunca el regular", async () => {
    const user = userEvent.setup();
    renderSection(DISCOUNTED);
    await user.click(screen.getByRole("button", { name: "Agregar al carrito" }));
    expect(storedCart()).toEqual([expect.objectContaining({ unitPrice: 90000 })]);
  });

  it("con cristal: precio final del armazón + cristal (no el total cotizado con el regular)", async () => {
    env.onlineLensSales = true;
    const user = userEvent.setup();
    renderSection(DISCOUNTED, { lens: true });
    const add = screen.getByRole("button", { name: "Agregar al carrito" });
    await waitFor(() => expect(add).toBeEnabled());
    await user.click(add);
    expect(storedCart()).toEqual([
      expect.objectContaining({ lensTypeId: LENS_ID, unitPrice: 110000 }),
    ]);
  });
});
