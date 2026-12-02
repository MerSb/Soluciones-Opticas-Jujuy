import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdminVariantDto } from "@soluciones-opticas/shared";
import { renderWithProviders } from "./test-utils";
import { requestsTo, stubApi } from "./order-fixtures";

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { AdminVariantsEditor } = await import("../src/pages/admin/AdminVariantsEditor");

// Inventory in the admin (docs/INVENTARIO.md): the stock panel of a variant
// card — available vs reserved vs physical, optimistic «Guardar stock» and
// the confirmed, idempotent «Dar de baja 1 unidad».

afterEach(() => vi.unstubAllGlobals());

const VARIANT: AdminVariantDto = {
  id: "v1",
  productId: "p1",
  color: "Negro",
  material: "Acetato",
  label: null,
  colorTones: ["NEGRO"],
  sku: "1007-C3",
  stock: 2,
  stockVersion: 4,
  priceOverride: null,
  images: [
    {
      id: "img1",
      variantId: "v1",
      cloudinaryPublicId: "soluciones-opticas/products/p1/v1/a",
      alt: "Foto",
      sortOrder: 0,
      isPrimary: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ],
  inventory: {
    available: 2,
    reserved: 1,
    soldAwaitingDelivery: 1,
    physical: 4,
    orders: [
      { orderNumber: "SOJ-000010", status: "PENDING_PAYMENT", quantity: 1, reservedUntil: null },
      { orderNumber: "SOJ-000009", status: "PAID", quantity: 1, reservedUntil: null },
    ],
  },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const PATCH = "PATCH /api/admin/products/p1/variants/v1";
const REMOVE = "POST /api/admin/products/p1/variants/v1/stock/removals";
const bodyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);

function renderCard(variant = VARIANT) {
  return renderWithProviders(<AdminVariantsEditor productId="p1" variants={[variant]} />);
}

describe("variant stock panel", () => {
  it("shows physical, available, reserved and sold-not-delivered, with their orders", () => {
    stubApi({});
    renderCard();
    const line = screen.getByLabelText("Inventario de 1007-C3");
    expect(line).toHaveTextContent(
      "Físicas en el local: 4 · Disponibles: 2 · Reservadas (esperando pago): 1 · Vendidas sin entregar: 1",
    );
    expect(screen.getByRole("link", { name: "SOJ-000010" })).toHaveAttribute(
      "href",
      "/admin/orders/SOJ-000010",
    );
    expect(screen.getByText(/Esperando pago/)).toBeInTheDocument();
  });

  it("saves over the version shown; a conflict shows the current stock and saves nothing", async () => {
    const fetchMock = stubApi({
      [PATCH]: (init) => {
        const body = JSON.parse(init!.body as string);
        return body.expectedStockVersion === 4
          ? {
              status: 409,
              body: {
                error: {
                  code: "STOCK_VERSION_CONFLICT",
                  message: "El stock cambió.",
                  details: { currentStock: 1, currentStockVersion: 5 },
                },
              },
            }
          : { status: 200, body: { ...VARIANT, stock: body.stock, stockVersion: 6 } };
      },
    });
    renderCard();
    const input = screen.getByLabelText("Stock de 1007-C3");
    await userEvent.clear(input);
    await userEvent.type(input, "3");
    await userEvent.click(screen.getByRole("button", { name: "Guardar stock" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Ahora hay 1 disponible(s).");
    expect(alert).toHaveTextContent("Tu número (3) no se guardó");
    expect(input).toHaveValue(3); // the typed number is kept for review

    // Retrying after reading the message goes over the version just shown.
    await userEvent.click(screen.getByRole("button", { name: "Guardar stock" }));
    await waitFor(() =>
      expect(requestsTo(fetchMock, "PATCH", "/api/admin/products/p1/variants/v1")).toHaveLength(2),
    );
    const calls = requestsTo(fetchMock, "PATCH", "/api/admin/products/p1/variants/v1");
    expect(bodyOf(calls[0]!)).toEqual({ stock: 3, expectedStockVersion: 4 });
    expect(bodyOf(calls[1]!)).toEqual({ stock: 3, expectedStockVersion: 5 });
    expect(await screen.findByText("Stock guardado.")).toBeInTheDocument();
  });

  it("«Usar el actual» puts the current figure in the field", async () => {
    stubApi({
      [PATCH]: {
        status: 409,
        body: {
          error: {
            code: "STOCK_VERSION_CONFLICT",
            message: "El stock cambió.",
            details: { currentStock: 1, currentStockVersion: 5 },
          },
        },
      },
    });
    renderCard();
    const input = screen.getByLabelText("Stock de 1007-C3");
    await userEvent.clear(input);
    await userEvent.type(input, "3");
    await userEvent.click(screen.getByRole("button", { name: "Guardar stock" }));
    await userEvent.click(await screen.findByRole("button", { name: "Usar el actual (1)" }));
    expect(input).toHaveValue(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("«Dar de baja 1 unidad»", () => {
  it("confirms with photo, SKU, color and the stock change; a retry reuses the same key", async () => {
    let attempts = 0;
    const fetchMock = stubApi({
      [REMOVE]: () => {
        attempts += 1;
        // The first answer is lost (server error); the retry succeeds.
        return attempts === 1
          ? { status: 503, body: { error: { code: "UNAVAILABLE", message: "Probá de nuevo." } } }
          : {
              status: 201,
              body: {
                replayed: false,
                movement: { stockBefore: 2, stockAfter: 1, createdAt: "2026-11-26T00:00:00.000Z" },
                variant: { ...VARIANT, stock: 1, stockVersion: 5 },
              },
            };
      },
    });
    renderCard();
    await userEvent.click(screen.getByRole("button", { name: "Dar de baja 1 unidad" }));
    const dialog = screen.getByRole("dialog", { name: "¿Dar de baja 1 unidad?" });
    expect(within(dialog).getByText("Negro · Acetato")).toBeInTheDocument();
    expect(within(dialog).getByText("SKU 1007-C3")).toBeInTheDocument();
    expect(within(dialog).getByText("Disponibles: 2 → 1")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("img", { name: /Foto de Negro · Acetato, SKU 1007-C3/ }),
    ).toBeInTheDocument();
    expect(
      requestsTo(fetchMock, "POST", "/api/admin/products/p1/variants/v1/stock/removals"),
    ).toHaveLength(0);

    await userEvent.type(within(dialog).getByLabelText("Motivo (opcional)"), "Venta en el local");
    await userEvent.click(within(dialog).getByRole("button", { name: "Confirmar baja" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Probá de nuevo.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Confirmar baja" }));
    expect(await screen.findByRole("dialog", { name: "Unidad dada de baja" })).toHaveTextContent(
      "Quedaban 2 → quedan 1 disponibles.",
    );

    const calls = requestsTo(
      fetchMock,
      "POST",
      "/api/admin/products/p1/variants/v1/stock/removals",
    );
    expect(calls).toHaveLength(2);
    expect(bodyOf(calls[0]!).operationKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(bodyOf(calls[1]!)).toEqual(bodyOf(calls[0]!));
    expect(bodyOf(calls[0]!).note).toBe("Venta en el local");
  });

  it("cancelling sends nothing; a variant with no available units cannot open it", async () => {
    const fetchMock = stubApi({});
    const { unmount } = renderCard();
    await userEvent.click(screen.getByRole("button", { name: "Dar de baja 1 unidad" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      requestsTo(fetchMock, "POST", "/api/admin/products/p1/variants/v1/stock/removals"),
    ).toHaveLength(0);
    unmount();

    renderCard({ ...VARIANT, stock: 0 });
    expect(screen.getByRole("button", { name: "Dar de baja 1 unidad" })).toBeDisabled();
  });
});
