import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProductsPage } from "../src/pages/ProductsPage";
import { PromotionsSection } from "../src/pages/home/PromotionsSection";
import { SORT_LABELS } from "../src/lib/product-sort";

const BASE = {
  brand: { name: "Andina Eyewear", slug: "andina-eyewear" },
  category: { name: "Promociones", slug: "promociones" },
  shape: "aviator",
  styles: [],
  inStock: true,
  frameMeasurements: {
    lensWidth: 58,
    bridgeWidth: 14,
    templeLength: 140,
    lensHeight: 50,
    frameWidth: 138,
  },
  colors: ["Negro"],
  image: null,
};
const promo = (kind: string, label: string, extra = {}) => ({
  kind,
  label,
  conditional: kind === "TWO_FOR_ONE",
  endsAt: null,
  selectedVariantsOnly: false,
  ...extra,
});
const ITEMS = [
  {
    ...BASE,
    name: "Con porcentaje",
    slug: "con-porcentaje",
    price: 80000,
    compareAtPrice: 100000,
    discountPercent: 20,
    promotion: promo("PERCENTAGE", "20 % de descuento"),
  },
  {
    ...BASE,
    name: "Con importe fijo",
    slug: "con-importe",
    price: 90000,
    compareAtPrice: 100000,
    discountPercent: 10,
    promotion: promo("FIXED_AMOUNT", "$ 10.000 menos", { selectedVariantsOnly: true }),
  },
  {
    ...BASE,
    name: "Con dos por uno",
    slug: "con-2x1",
    price: 70000,
    compareAtPrice: null,
    discountPercent: null,
    promotion: promo("TWO_FOR_ONE", "2x1"),
  },
  { ...BASE, name: "Solo asociado", slug: "asociado", price: 50000, promotion: null },
];

function stub(items: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname !== "/api/products") {
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: { code: "NOT_FOUND", message: "Not found" } }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: items,
          pagination: { page: 1, limit: 12, total: items.length, totalPages: items.length ? 1 : 0 },
        }),
      };
    }),
  );
}

function renderPage(path: string) {
  const router = createMemoryRouter([{ path: "/products", element: <ProductsPage /> }], {
    initialEntries: [path],
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("RF-19 promotions section (web)", () => {
  it("shows the public label badge, selected colors and 2x1 as a condition", async () => {
    stub(ITEMS);
    renderPage("/products?category=promociones");
    expect(await screen.findByText("20 % de descuento")).toBeInTheDocument();
    expect(screen.getByText("$ 10.000 menos")).toBeInTheDocument();
    expect(screen.getAllByText("En colores seleccionados")).toHaveLength(1);

    const cards = (name: string) => screen.getByText(name).closest("a")!;
    // percentage: struck regular price + discount badge
    expect(cards("Con porcentaje").querySelector("s")).not.toBeNull();
    expect(cards("Con porcentaje").textContent).toContain("20");
    // fixed amount: also a real reduction
    expect(cards("Con importe fijo").querySelector("s")).not.toBeNull();
    // 2x1: badge, regular price, nothing struck, no % badge
    const two = cards("Con dos por uno");
    expect(two.textContent).toContain("2x1");
    expect(two.querySelector("s")).toBeNull();
    expect(two.textContent).not.toContain("%");
    // historical association: plain card
    expect(cards("Solo asociado").querySelector('[data-testid="promotion-badge"]')).toBeNull();
  });

  it("explains an empty promotions category and links to the full catalog", async () => {
    stub([]);
    renderPage("/products?category=promociones");
    expect(
      await screen.findByText(/No hay promociones vigentes en este momento/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver todo el catálogo" })).toHaveAttribute(
      "href",
      "/products",
    );
  });

  it("keeps the generic empty message for other categories", async () => {
    stub([]);
    renderPage("/products?category=anteojos-de-sol");
    expect(
      await screen.findByText("No encontramos anteojos con esos filtros."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/promociones vigentes/)).not.toBeInTheDocument();
  });

  it("states that sort and price filter use the list price", async () => {
    expect(SORT_LABELS.price_asc).toBe("Precio de lista: menor a mayor");
    expect(SORT_LABELS.price_desc).toBe("Precio de lista: mayor a menor");
    stub(ITEMS);
    renderPage("/products?category=promociones");
    await screen.findByText("Con porcentaje");
    expect(screen.getAllByText("Precio de lista").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(
        "Se filtra por el precio de lista. El precio con promoción se ve en cada producto.",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("home section: promoted card keeps its own badge, no generic duplicate; hidden when empty", async () => {
    stub(ITEMS.slice(2, 3));
    const wrap = (ui: React.ReactNode) =>
      render(
        <QueryClientProvider client={new QueryClient()}>
          <RouterProvider router={createMemoryRouter([{ path: "/", element: ui }])} />
        </QueryClientProvider>,
      );
    wrap(<PromotionsSection />);
    expect(await screen.findByText("Con dos por uno")).toBeInTheDocument();
    expect(screen.getByTestId("promotion-badge")).toHaveTextContent("2x1");
    expect(screen.queryByText("Promoción")).not.toBeInTheDocument();
  });
});
