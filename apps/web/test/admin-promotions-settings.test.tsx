import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { requestsTo, stubApi, type Reply } from "./order-fixtures";

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { AdminPromotionSettingsPage } =
  await import("../src/pages/admin/promotions/AdminPromotionSettingsPage");
const { AdminPromotionsPage } = await import("../src/pages/admin/promotions/AdminPromotionsPage");

vi.setConfig({ testTimeout: 20000 });
afterEach(() => {
  vi.unstubAllGlobals();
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
  version: 3,
  updatedAt: "2026-11-27T10:00:00.000Z",
};

function renderSettings() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <AdminPromotionSettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("discount settings", () => {
  it("says no option creates or activates a promotion and lets several presets be chosen", async () => {
    const fetchMock = stubApi({
      "GET /api/admin/promotions/settings": { status: 200, body: SETTINGS },
      "PUT /api/admin/promotions/settings": (init): Reply => ({
        status: 200,
        body: { ...SETTINGS, ...JSON.parse(String(init?.body)), version: 4 },
      }),
    });
    const user = userEvent.setup();
    renderSettings();
    expect(await screen.findByText(/Ninguna opción crea ni activa una promoción/)).toBeTruthy();
    const ten = screen.getByRole("button", { name: /^10 %/ });
    const twenty = screen.getByRole("button", { name: /^20 %/ });
    const fifty = screen.getByRole("button", { name: /^50 %/ });
    expect(ten.getAttribute("aria-pressed")).toBe("true");
    await user.click(twenty);
    await user.click(fifty);
    expect(twenty.getAttribute("aria-pressed")).toBe("true");
    expect(fifty.getAttribute("aria-pressed")).toBe("true");
    expect(ten.getAttribute("aria-pressed")).toBe("true");

    await user.type(screen.getByLabelText("Descuento personalizado 1"), "12,5");
    await user.click(screen.getByRole("button", { name: "Guardar configuración" }));
    await screen.findByText(/No se activó ninguna promoción/);
    const body = JSON.parse(
      String(requestsTo(fetchMock, "PUT", "/api/admin/promotions/settings")[0]![1]!.body),
    );
    expect(body.enabledPresets).toEqual([10, 20, 50]);
    expect(body.customPercent1).toBe(12.5);
    expect(body.expectedVersion).toBe(3);
  });

  it("rejects invalid, preset-duplicated and mutually duplicated custom percentages", async () => {
    stubApi({ "GET /api/admin/promotions/settings": { status: 200, body: SETTINGS } });
    const user = userEvent.setup();
    renderSettings();
    const one = await screen.findByLabelText("Descuento personalizado 1");
    const two = screen.getByLabelText("Descuento personalizado 2");
    const save = screen.getByRole("button", { name: "Guardar configuración" }) as HTMLButtonElement;

    const cases: [string, RegExp][] = [
      ["0", /mayor que 0/],
      ["100", /mayor que 0/],
      ["120", /mayor que 0/],
      ["-5", /mayor que 0/], // D-5: the range, not «decimales»
      ["12,345", /hasta 2 decimales/],
      ["abc", /hasta 2 decimales/],
    ];
    for (const [bad, message] of cases) {
      await user.clear(one);
      await user.type(one, bad);
      expect(screen.getByRole("alert").textContent).toMatch(message);
      expect(save.disabled).toBe(true);
    }
    await user.clear(one);
    await user.type(one, "20");
    expect(screen.getByRole("alert").textContent).toMatch(/ya es una de las opciones fijas/);
    await user.clear(one);
    await user.type(one, "12");
    await user.type(two, "12");
    expect(
      screen.getAllByRole("alert").some((a) => /no pueden ser iguales/.test(a.textContent ?? "")),
    ).toBe(true);
    expect(save.disabled).toBe(true);
    await user.clear(two);
    await user.type(two, "33.5");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(save.disabled).toBe(false);
  });

  it("on 409 offers to reload the current settings", async () => {
    let calls = 0;
    stubApi({
      "GET /api/admin/promotions/settings": () => {
        calls += 1;
        return {
          status: 200,
          body: calls === 1 ? SETTINGS : { ...SETTINGS, enabledPresets: [5], version: 4 },
        };
      },
      "PUT /api/admin/promotions/settings": {
        status: 409,
        body: { error: { code: "VERSION_CONFLICT", message: "Cambió." } },
      },
    });
    const user = userEvent.setup();
    renderSettings();
    await user.click(await screen.findByRole("button", { name: "Guardar configuración" }));
    await user.click(
      await screen.findByRole("button", { name: "Recargar la configuración actual" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^5 %/ }).getAttribute("aria-pressed")).toBe(
        "true",
      ),
    );
    expect(screen.getByRole("button", { name: /^10 %/ }).getAttribute("aria-pressed")).toBe(
      "false",
    );
  });
});

describe("promotions list", () => {
  const ROW = {
    id: "pr1",
    name: "Liquidación demo",
    kind: "PERCENTAGE",
    status: "DRAFT",
    phase: "DRAFT",
    startsAt: "2026-12-01T12:30:00.000Z",
    endsAt: null,
    variantCount: 7,
    productCount: 3,
    values: [10, 20],
    usedInOrders: 0,
    updatedAt: "2026-11-27T10:00:00.000Z",
  };

  it("shows scope and values, filters by type and asks before archiving", async () => {
    const fetchMock = stubApi({
      "GET /api/admin/promotions": () => ({
        status: 200,
        body: { data: [ROW], pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } },
      }),
      "POST /api/admin/promotions/pr1/archive": {
        status: 200,
        body: { ...ROW, status: "ARCHIVED" },
      },
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <AdminPromotionsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Liquidación demo")).toBeTruthy();
    expect(screen.getByText("7 variantes de 3 productos")).toBeTruthy();
    expect(screen.getByText("10 % · 20 %")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Configuración de descuentos" })).toBeTruthy();

    await user.selectOptions(screen.getByLabelText("Tipo"), "TWO_FOR_ONE");
    await waitFor(() =>
      expect(
        requestsTo(fetchMock, "GET", "/api/admin/promotions").some(
          ([input]) => new URL(input).searchParams.get("kind") === "TWO_FOR_ONE",
        ),
      ).toBe(true),
    );

    await user.click(screen.getByRole("button", { name: "Archivar Liquidación demo" }));
    expect(requestsTo(fetchMock, "POST", "/api/admin/promotions/pr1/archive")).toHaveLength(0);
    await user.keyboard("{Escape}");
    expect(requestsTo(fetchMock, "POST", "/api/admin/promotions/pr1/archive")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Archivar Liquidación demo" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archivar" }));
    await waitFor(() =>
      expect(requestsTo(fetchMock, "POST", "/api/admin/promotions/pr1/archive")).toHaveLength(1),
    );
  });
});
