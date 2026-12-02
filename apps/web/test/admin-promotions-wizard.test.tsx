import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PromotionCatalogRowDto, PromotionPreviewDto } from "@soluciones-opticas/shared";
import { requestsTo, stubApi, type Reply, type RouteTable } from "./order-fixtures";

// The promotions wizard and the bulk selector (docs/PROMOCIONES.md §9). The
// API does not exist yet: fetch is stubbed with the contract in §12.

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { AdminPromotionWizardPage } =
  await import("../src/pages/admin/promotions/AdminPromotionWizardPage");
const { AdminPromotionsPage } = await import("../src/pages/admin/promotions/AdminPromotionsPage");

// Long click-through flows: generous limit so a slow machine does not flake.
vi.setConfig({ testTimeout: 30000 });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SETTINGS = {
  enabledPresets: [10, 20],
  customPercent1: 12.5,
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

// 30 variants (2 per product, 15 products) + 3 of model H3533 (product PH).
function makeRows(): PromotionCatalogRowDto[] {
  const rows: PromotionCatalogRowDto[] = [];
  for (let i = 1; i <= 30; i++) {
    const n = String(i).padStart(2, "0");
    rows.push({
      variantId: `v${n}`,
      productId: `p${Math.ceil(i / 2)}`,
      productName: `Modelo ${Math.ceil(i / 2)}`,
      productSlug: `modelo-${Math.ceil(i / 2)}`,
      brandName: "Marca Demo",
      categoryName: "Anteojos de sol",
      modelCode: `A${Math.ceil(i / 2)}`,
      sku: `A${Math.ceil(i / 2)}-C${i % 2 === 0 ? 2 : 1}`,
      color: i % 2 === 0 ? "Negro" : "Carey",
      regularPrice: 50000,
      stock: 5,
      inStock: true,
      photoPublicIds: [`soluciones-opticas/dev-seed/${n}-a`, `soluciones-opticas/dev-seed/${n}-b`],
      promotions: [],
    });
  }
  for (const [i, color] of ["Gris", "Azul", "Rojo"].entries()) {
    rows.push({
      variantId: `vh${i + 1}`,
      productId: "pH",
      productName: "Clip On Infantil",
      productSlug: "clip-on",
      brandName: "Unicity",
      categoryName: "Anteojos de sol",
      modelCode: "H3533",
      sku: `H3533C${i + 1}`,
      color,
      regularPrice: 100000,
      stock: 3,
      inStock: true,
      photoPublicIds: [`soluciones-opticas/dev-seed/h${i + 1}`],
      promotions: [],
    });
  }
  return rows;
}
const ROWS = makeRows();

function filtered(url: URL, body?: { filters?: Record<string, string> }): PromotionCatalogRowDto[] {
  const model = url.searchParams.get("modelCode") ?? body?.filters?.modelCode;
  return model ? ROWS.filter((row) => row.modelCode === model) : ROWS;
}

function previewFor(conflicts: PromotionPreviewDto["conflicts"] = []): PromotionPreviewDto {
  return {
    productCount: 2,
    variantCount: 3,
    rows: [
      {
        variantId: "v01",
        productName: "Modelo 1",
        sku: "A1-C1",
        color: "Carey",
        photoPublicId: "soluciones-opticas/dev-seed/01-a",
        regularPrice: 50000,
        newPrice: 45000,
        discountPercent: 10,
      },
    ],
    truncated: false,
    conflicts,
  };
}

function api(overrides: RouteTable = {}, conflicts: PromotionPreviewDto["conflicts"] = []) {
  return stubApi({
    "GET /api/admin/promotions/settings": { status: 200, body: SETTINGS },
    "GET /api/admin/brands": {
      status: 200,
      body: [{ id: "b1", name: "Unicity", deletedAt: null }],
    },
    "GET /api/admin/categories": {
      status: 200,
      body: [{ id: "c1", name: "Sol", deletedAt: null }],
    },
    "GET /api/admin/promotions/catalog": (_init, url) => {
      const all = filtered(url);
      const page = Number(url.searchParams.get("page") ?? 1);
      return {
        status: 200,
        body: {
          rows: all.slice((page - 1) * 24, page * 24),
          page,
          pageSize: 24,
          total: all.length,
          totalProducts: new Set(all.map((r) => r.productId)).size,
        },
      };
    },
    "POST /api/admin/promotions/catalog/ids": (init): Reply => {
      const body = JSON.parse(String(init?.body)) as { filters?: Record<string, string> };
      const all = filtered(new URL("http://x/"), body);
      return {
        status: 200,
        body: {
          variantIds: all.map((r) => r.variantId),
          productCount: new Set(all.map((r) => r.productId)).size,
          truncated: false,
        },
      };
    },
    "POST /api/admin/promotions/catalog/by-ids": (init): Reply => {
      const body = JSON.parse(String(init?.body)) as { variantIds: string[] };
      return {
        status: 200,
        body: { rows: ROWS.filter((r) => body.variantIds.includes(r.variantId)) },
      };
    },
    "POST /api/admin/promotions/preview": { status: 200, body: previewFor(conflicts) },
    ...overrides,
  });
}

function renderWizard() {
  const router = createMemoryRouter(
    [
      { path: "/admin/promotions/new", element: <AdminPromotionWizardPage /> },
      { path: "/admin/promotions", element: <AdminPromotionsPage /> },
    ],
    { initialEntries: ["/admin/promotions/new"] },
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const next = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Continuar" }));

async function toStep3(user: ReturnType<typeof userEvent.setup>, percents: string[] = ["10 %"]) {
  await user.click(screen.getByRole("button", { name: /Porcentaje/ }));
  await user.type(screen.getByLabelText("Nombre (solo lo ves vos)"), "Liquidación demo");
  await next(user);
  for (const percent of percents) {
    await user.click(await screen.findByRole("button", { name: percent }));
  }
  await next(user);
  await screen.findByRole("heading", { name: "Elegí los anteojos" });
}

const checkbox = (sku: string) => screen.getByRole("checkbox", { name: new RegExp(`SKU ${sku}$`) });
const counter = () => screen.getByText(/variantes? de \d+ productos? seleccionadas/);

describe("step 2 — percentages", () => {
  it("offers only the enabled + custom percentages, and several can be chosen", async () => {
    api();
    const user = userEvent.setup();
    renderWizard();
    await user.click(screen.getByRole("button", { name: /Porcentaje/ }));
    await user.type(screen.getByLabelText("Nombre (solo lo ves vos)"), "Demo");
    await next(user);
    const ten = await screen.findByRole("button", { name: "10 %" });
    const twenty = screen.getByRole("button", { name: "20 %" });
    expect(screen.getByRole("button", { name: "12,5 %" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "15 %" })).toBeNull();
    await user.click(ten);
    await user.click(twenty);
    expect(ten.getAttribute("aria-pressed")).toBe("true");
    expect(twenty.getAttribute("aria-pressed")).toBe("true");
    await user.click(ten);
    expect(ten.getAttribute("aria-pressed")).toBe("false");
    expect(twenty.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("bulk selector", () => {
  it("searches by model, selects a few variants and the whole product, and keeps them across pages and filters", async () => {
    api();
    const user = userEvent.setup();
    renderWizard();
    await toStep3(user);

    // Find by model code and pick two of the three variants.
    await user.type(screen.getByLabelText("Código de modelo"), "H3533");
    await user.click(screen.getByRole("button", { name: "Buscar" }));
    await screen.findByText(/3 variantes de 1 producto con esta búsqueda/);
    await user.click(checkbox("H3533C1"));
    await user.click(checkbox("H3533C2"));
    expect(counter().textContent).toBe("Grupo 10 %: 2 variantes de 1 producto seleccionadas");

    // Clear the filter: page 1 of 33 variants. Selection stays.
    await user.click(screen.getByRole("button", { name: "Limpiar filtros" }));
    await screen.findByText(/33 variantes de 16 productos/);
    expect(counter().textContent).toContain("2 variantes de 1 producto");
    await user.click(checkbox("A1-C1"));
    expect(counter().textContent).toContain("3 variantes de 2 productos");

    // Next page: another variant; back: first ones still ticked.
    const pager = () => screen.getByRole("navigation", { name: "Páginas de resultados" });
    await user.click(within(pager()).getByRole("button", { name: "Siguiente" }));
    await screen.findByText("Página 2 de 2");
    expect(counter().textContent).toContain("3 variantes de 2 productos");
    await user.click(within(pager()).getByRole("button", { name: "Anterior" }));
    await screen.findByText("Página 1 de 2");
    expect((checkbox("A1-C1") as HTMLInputElement).checked).toBe(true);
  });

  it("separates «esta página» from «los N resultados filtrados»", async () => {
    const fetchMock = api();
    const user = userEvent.setup();
    renderWizard();
    await toStep3(user);
    await screen.findByText(/33 variantes de 16 productos/);

    await user.click(screen.getByRole("button", { name: "Seleccionar esta página (24)" }));
    expect(counter().textContent).toContain("24 variantes de 12 productos");

    await user.click(
      screen.getByRole("button", { name: "Seleccionar los 33 resultados filtrados" }),
    );
    await waitFor(() => expect(counter().textContent).toContain("33 variantes de 16 productos"));
    expect(requestsTo(fetchMock, "POST", "/api/admin/promotions/catalog/ids")).toHaveLength(1);
    // Only the 9 not yet known were resolved (the 24 of the page already were).
    const byIds = requestsTo(fetchMock, "POST", "/api/admin/promotions/catalog/by-ids");
    expect(JSON.parse(String(byIds[0]![1]!.body)).variantIds).toHaveLength(9);

    await user.click(screen.getByRole("button", { name: "Deseleccionar esta página" }));
    expect(counter().textContent).toContain("9 variantes de 4 productos");
  });

  it("«todas las variantes del producto» selects the product as a PRODUCT target", async () => {
    api();
    const user = userEvent.setup();
    renderWizard();
    await toStep3(user);
    await user.click(
      (
        await screen.findAllByRole("button", {
          name: "Seleccionar todas las variantes de Modelo 1",
        })
      )[0]!,
    );
    expect(counter().textContent).toContain("2 variantes de 1 producto");
    expect(counter().textContent).toContain("1 producto completo");
  });

  it("opening and closing the photo changes neither the selection nor the filters nor the page", async () => {
    api();
    const user = userEvent.setup();
    renderWizard();
    await toStep3(user);
    await user.type(screen.getByLabelText("Nombre"), "Modelo");
    await user.click(screen.getByRole("button", { name: "Buscar" }));
    await screen.findByText(/33 variantes/);
    await user.click(checkbox("A1-C1"));
    const before = counter().textContent;

    await user.click(screen.getByRole("button", { name: "Ver fotos de Modelo 1, SKU A1-C1" }));
    const dialog = await screen.findByRole("dialog", { name: /Foto ampliada/ });
    // Caption names SKU, model and color of THAT variant.
    expect(within(dialog).getByText("SKU A1-C1 · Modelo A1 · Color Carey")).toBeTruthy();
    expect(within(dialog).getByText("Imagen 1 de 2")).toBeTruthy();
    expect(counter().textContent).toBe(before);

    await user.click(within(dialog).getByRole("button", { name: /Cerrar/ }));
    expect(screen.queryByRole("dialog", { name: /Foto ampliada/ })).toBeNull();
    expect(counter().textContent).toBe(before);
    expect((checkbox("A1-C1") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Nombre") as HTMLInputElement).value).toBe("Modelo");
    expect(screen.getByText("Página 1 de 2")).toBeTruthy();
  });

  it("«Limpiar selección» asks first; «Ver solo seleccionados» lists just the chosen ones", async () => {
    api();
    const user = userEvent.setup();
    renderWizard();
    await toStep3(user);
    await user.click(await screen.findByRole("checkbox", { name: /SKU A1-C1$/ }));
    await user.click(checkbox("A2-C1"));
    await user.click(screen.getByRole("button", { name: "Ver solo seleccionados" }));
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: /SKU A3-C1$/ })).toBeNull());
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Ver todos los resultados" }));
    await screen.findByRole("checkbox", { name: /SKU A3-C1$/ });

    await user.click(screen.getByRole("button", { name: "Limpiar selección" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(counter().textContent).toContain("2 variantes");
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Limpiar selección" }));
    await user.click(screen.getByRole("button", { name: "Sí, limpiar" }));
    expect(counter().textContent).toContain("0 variantes de 0 productos");
  });
});

describe("two groups, conflicts, summary and save", () => {
  it("assigns 10 % and 20 % to different groups; a variant in both blocks the review", async () => {
    api();
    const user = userEvent.setup();
    renderWizard();
    await toStep3(user, ["10 %", "20 %"]);
    const tabs = screen.getByRole("tablist", { name: "Asignar a" });
    await user.click(await screen.findByRole("checkbox", { name: /SKU A1-C1$/ }));
    await user.click(within(tabs).getByRole("tab", { name: /20 %/ }));
    expect(counter().textContent).toContain("Grupo 20 %: 0 variantes");
    // The same variant is flagged in the other group.
    expect(screen.getByText(/Ya está en el grupo 10 %/)).toBeTruthy();
    await user.click(checkbox("A1-C1"));
    await next(user);
    await screen.findByRole("heading", { name: "Revisá fotos y precios" });
    const alert = await screen.findByText(/1 conflicto/);
    expect(alert).toBeTruthy();
    expect((screen.getByRole("button", { name: "Continuar" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    // Solve it: back to step 3, remove it from the 20 % group.
    await user.click(screen.getByRole("button", { name: "Atrás" }));
    await user.click(checkbox("A1-C1"));
    await user.click(checkbox("A2-C1"));
    await next(user);
    await screen.findByText(/Alcanza 3 variantes de 2 productos/);
    expect(screen.queryByText(/conflicto/)).toBeNull();
  });

  it("a conflict reported by the API blocks saving and activating", async () => {
    api({}, [
      {
        variantId: "v01",
        sku: "A1-C1",
        productName: "Modelo 1",
        otherPromotionId: "x",
        otherPromotionName: "Promo vigente",
      },
    ]);
    const user = userEvent.setup();
    renderWizard();
    await toStep3(user);
    await user.click(await screen.findByRole("checkbox", { name: /SKU A1-C1$/ }));
    await next(user);
    await screen.findByText(/1 conflicto/);
    expect(screen.getByText(/ya está en Promo vigente/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Continuar" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    // The summary (and its save buttons) stays out of reach while there is a conflict.
    expect(
      (screen.getByRole("button", { name: /6\. Resumen/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("shows the summary with counts, converts Argentina time to UTC and activates only after confirming", async () => {
    const fetchMock = api({
      "POST /api/admin/promotions": (init): Reply => ({
        status: 201,
        body: {
          id: "pr1",
          name: "Liquidación demo",
          version: 1,
          ...JSON.parse(String(init?.body)),
        },
      }),
      "POST /api/admin/promotions/pr1/activate": {
        status: 200,
        body: { id: "pr1", name: "Liquidación demo" },
      },
      "GET /api/admin/promotions": {
        status: 200,
        body: { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 1 } },
      },
    });
    const user = userEvent.setup();
    renderWizard();
    await toStep3(user, ["10 %", "20 %"]);
    await user.click(await screen.findByRole("checkbox", { name: /SKU A1-C1$/ }));
    await user.click(
      within(screen.getByRole("tablist", { name: "Asignar a" })).getByRole("tab", { name: /20 %/ }),
    );
    await user.click(
      screen.getAllByRole("button", { name: "Seleccionar todas las variantes de Modelo 2" })[0]!,
    );
    await user.click(checkbox("A9-C1"));
    await next(user);
    await screen.findByText(/Alcanza 3 variantes/);
    await next(user);

    // Step 5: 01/12/2026 09:30 → 12:30Z; fixed end 05/12/2026 21:00 → 00:00Z next day.
    await user.clear(screen.getByLabelText("Fecha de inicio"));
    await user.type(screen.getByLabelText("Fecha de inicio"), "2026-12-01");
    await user.clear(screen.getByLabelText("Hora de inicio"));
    await user.type(screen.getByLabelText("Hora de inicio"), "09:30");
    await user.click(screen.getByLabelText("Sin fecha de fin"));
    await user.clear(screen.getByLabelText("Fecha de fin"));
    await user.type(screen.getByLabelText("Fecha de fin"), "2026-12-05");
    await user.clear(screen.getByLabelText("Hora de fin"));
    await user.type(screen.getByLabelText("Hora de fin"), "21:00");
    await next(user);

    await screen.findByRole("heading", { name: "Resumen" });
    expect(screen.getByText("Porcentaje")).toBeTruthy();
    expect(screen.getByText(/Grupo 10 %: 1 variante de 1 producto seleccionadas/)).toBeTruthy();
    expect(
      screen.getByText(
        /Grupo 20 %: 3 variantes de 2 productos seleccionadas \(incluye 1 producto completo/,
      ),
    ).toBeTruthy();
    expect(screen.getByText("Sin conflictos con otras promociones.")).toBeTruthy();
    expect(screen.getByText("45.000", { exact: false })).toBeTruthy();

    // Draft is not activation.
    await user.click(screen.getByRole("button", { name: "Guardar y activar" }));
    expect(screen.getByRole("dialog", { name: "Activar la promoción" })).toBeTruthy();
    expect(requestsTo(fetchMock, "POST", "/api/admin/promotions")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Sí, guardar y activar" }));

    await waitFor(() =>
      expect(requestsTo(fetchMock, "POST", "/api/admin/promotions/pr1/activate")).toHaveLength(1),
    );
    const saved = JSON.parse(
      String(requestsTo(fetchMock, "POST", "/api/admin/promotions")[0]![1]!.body),
    );
    expect(saved.kind).toBe("PERCENTAGE");
    expect(saved.startsAt).toBe("2026-12-01T12:30:00.000Z");
    expect(saved.endsAt).toBe("2026-12-06T00:00:00.000Z");
    expect(saved.groups).toEqual([
      { percentOff: 10, targets: [{ type: "VARIANT", targetId: "v01" }] },
      {
        percentOff: 20,
        targets: [
          { type: "PRODUCT", targetId: "p2" },
          { type: "VARIANT", targetId: "v17" },
        ],
      },
    ]);
  }, 30000);
});
