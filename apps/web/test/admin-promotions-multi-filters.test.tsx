import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PromotionCatalogRowDto } from "@soluciones-opticas/shared";
import { requestsTo, stubApi } from "./order-fixtures";

// RF-22 — the wizard's bulk selector filters by several colors, materials,
// brands and categories at once (repeated params in GET, arrays in POST ids).

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { AdminPromotionWizardPage } =
  await import("../src/pages/admin/promotions/AdminPromotionWizardPage");

vi.setConfig({ testTimeout: 30000 });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SETTINGS = {
  enabledPresets: [10],
  customPercent1: null,
  customPercent2: null,
  transfer: { enabled: true, percentOff: 20 },
  installments: {
    enabled: false,
    maxInstallments: null,
    interestFree: false,
    verifiedAt: null,
    verificationNote: null,
    appliesToDiscounted: false,
    note: null,
  },
  version: 1,
  updatedAt: "2026-11-27T10:00:00.000Z",
};

const ROWS: PromotionCatalogRowDto[] = [1, 2, 3].map((n) => ({
  variantId: `v${n}`,
  productId: `p${n}`,
  productName: `Modelo ${n}`,
  productSlug: `modelo-${n}`,
  brandName: "Unicity",
  categoryName: "Sol",
  modelCode: `M${n}`,
  sku: `M${n}-C1`,
  color: "Negro",
  regularPrice: 1000,
  stock: 1,
  inStock: true,
  photoPublicIds: [],
  promotions: [],
}));

const FACETS = {
  colors: [
    {
      key: "negro",
      label: "Negro",
      variants: 10,
      products: 4,
      spellings: ["Negro"],
      tone: "NEGRO",
    },
    { key: "carey", label: "Carey", variants: 4, products: 2, spellings: ["Carey"], tone: null },
    {
      key: "__none__",
      label: "Sin cargar",
      variants: 2,
      products: 2,
      spellings: [],
      tone: null,
    },
  ],
  materials: [
    { key: "acetato", label: "Acetato", variants: 9, products: 3, spellings: [], tone: null },
  ],
};

function setup() {
  const fetchMock = stubApi({
    "GET /api/admin/promotions/settings": { status: 200, body: SETTINGS },
    "GET /api/admin/brands": {
      status: 200,
      body: [
        { id: "b1", name: "Unicity", deletedAt: null },
        { id: "b2", name: "Ray-Ban", deletedAt: null },
      ],
    },
    "GET /api/admin/categories": {
      status: 200,
      body: [{ id: "c1", name: "Sol", deletedAt: null }],
    },
    "GET /api/admin/promotions/catalog/facets": { status: 200, body: FACETS },
    "GET /api/admin/promotions/catalog": {
      status: 200,
      body: { rows: ROWS, page: 1, pageSize: 24, total: 3, totalProducts: 3 },
    },
    "POST /api/admin/promotions/catalog/ids": {
      status: 200,
      body: { variantIds: ["v1", "v2", "v3"], productCount: 3, truncated: false },
    },
    "POST /api/admin/promotions/catalog/by-ids": (init) => {
      const ids = (JSON.parse(String(init?.body)) as { variantIds: string[] }).variantIds;
      return { status: 200, body: { rows: ROWS.filter((r) => ids.includes(r.variantId)) } };
    },
  });
  const router = createMemoryRouter(
    [{ path: "/admin/promotions/new", element: <AdminPromotionWizardPage /> }],
    { initialEntries: ["/admin/promotions/new"] },
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return fetchMock;
}

async function toStep3(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /Porcentaje/ }));
  await user.type(screen.getByLabelText("Nombre (solo lo ves vos)"), "Demo");
  await user.click(screen.getByRole("button", { name: "Continuar" }));
  await user.click(await screen.findByRole("button", { name: "10 %" }));
  await user.click(screen.getByRole("button", { name: "Continuar" }));
  await screen.findByRole("heading", { name: "Elegí los anteojos" });
}

async function pick(user: ReturnType<typeof userEvent.setup>, field: string, names: RegExp[]) {
  await user.click(screen.getByRole("button", { name: new RegExp(`^${field}`) }));
  for (const name of names) await user.click(await screen.findByRole("option", { name }));
  await user.keyboard("{Escape}");
}

const catalogCalls = (f: ReturnType<typeof stubApi>) =>
  requestsTo(f, "GET", "/api/admin/promotions/catalog").map(
    ([input]) => new URL(input as string).searchParams,
  );
const apply = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Buscar" }));

describe("asistente — filtros múltiples", () => {
  it("un color: un parámetro colors", async () => {
    const f = setup();
    const user = userEvent.setup();
    await toStep3(user);
    await pick(user, "Color", [/Negro/]);
    await apply(user);
    await waitFor(() => expect(catalogCalls(f).at(-1)!.getAll("colors")).toEqual(["negro"]));
  });

  it("varios colores + material + marca + categoría: parámetros repetidos", async () => {
    const f = setup();
    const user = userEvent.setup();
    await toStep3(user);
    await pick(user, "Color", [/Negro/, /Carey/, /Sin color cargado/]);
    await pick(user, "Material", [/Acetato/]);
    await pick(user, "Marca", [/Unicity/, /Ray-Ban/]);
    await pick(user, "Categoría", [/Sol/]);
    // Nothing is asked until «Buscar».
    const before = catalogCalls(f).length;
    await apply(user);
    await waitFor(() => expect(catalogCalls(f).length).toBeGreaterThan(before));
    const last = catalogCalls(f).at(-1)!;
    expect(last.getAll("colors")).toEqual(["negro", "carey", "__none__"]);
    expect(last.getAll("materials")).toEqual(["acetato"]);
    expect(last.getAll("brandIds")).toEqual(["b1", "b2"]);
    expect(last.getAll("categoryIds")).toEqual(["c1"]);
    expect(last.has("color")).toBe(false);
  });

  it("la selección previa se conserva al cambiar filtros y «todos los filtrados» envía los mismos filtros", async () => {
    const f = setup();
    const user = userEvent.setup();
    await toStep3(user);
    await user.click(await screen.findByRole("checkbox", { name: /SKU M1-C1$/ }));
    await pick(user, "Color", [/Negro/, /Carey/]);
    await pick(user, "Marca", [/Unicity/]);
    await apply(user);
    await screen.findByText(/3 variantes de 3 productos con esta búsqueda/);
    expect(screen.getByText(/1 variante de 1 producto seleccionadas?/)).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Seleccionar los 3 resultados filtrados" }),
    );
    await waitFor(() =>
      expect(screen.getByText(/3 variantes de 3 productos seleccionadas/)).toBeTruthy(),
    );
    const [post] = requestsTo(f, "POST", "/api/admin/promotions/catalog/ids");
    const body = JSON.parse(String(post![1]!.body)) as { filters: Record<string, unknown> };
    expect(body.filters.colors).toEqual(["negro", "carey"]);
    expect(body.filters.brandIds).toEqual(["b1"]);
    expect(body.filters).not.toHaveProperty("page");
  });

  it("las facetas se piden una sola vez aunque se abra y cierre el combo", async () => {
    const f = setup();
    const user = userEvent.setup();
    await toStep3(user);
    const color = () => screen.getByRole("button", { name: /^Color/ });
    for (let i = 0; i < 3; i++) {
      await user.click(color());
      const list = await screen.findByRole("listbox", { name: "Color" });
      expect(within(list).getByRole("option", { name: /Negro/ })).toBeTruthy();
      await user.keyboard("{Escape}");
    }
    expect(requestsTo(f, "GET", "/api/admin/promotions/catalog/facets")).toHaveLength(1);
  });
});
