import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CheckoutQuoteDto } from "@soluciones-opticas/shared";
import { CheckoutPage } from "../src/pages/CheckoutPage";
import {
  cartLine,
  defaultQuote,
  resetBrowserState,
  seedCart,
  stubApi,
  type RouteTable,
} from "./order-fixtures";

// RF-21 — demonstration installments under Mercado Pago and the
// «Cómo podés pagar» block. Everything shown is what the quote returned.

const V1 = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "66666666-6666-4666-8666-666666666666";

function options(transfer = true, percent: number | null = 15) {
  return {
    pickup: {
      branches: [{ id: BRANCH_ID, name: "Sucursal Test", address: "Calle Test 123" }],
      customerPrice: 0,
    },
    delivery: { enabled: false },
    paymentMethods: [
      { method: "MERCADOPAGO", label: "Mercado Pago", demo: false, transferPercentOff: null },
      ...(transfer
        ? [
            {
              method: "BANK_TRANSFER",
              label: "Transferencia bancaria",
              demo: true,
              transferPercentOff: percent,
            },
          ]
        : []),
    ],
  };
}

function quote(overrides: Partial<CheckoutQuoteDto> = {}): CheckoutQuoteDto {
  const base = defaultQuote(
    [{ productSlug: "test-frame", variantId: V1, quantity: 1 }],
    "MERCADOPAGO",
    90000,
  );
  return {
    ...base,
    totalsByMethod: [
      { method: "MERCADOPAGO", grandTotal: 90000 },
      { method: "BANK_TRANSFER", grandTotal: 76500 },
    ],
    ...overrides,
  } as CheckoutQuoteDto;
}

const INSTALLMENTS = {
  method: "MERCADOPAGO" as const,
  count: 3,
  interestFree: true,
  amount: 30000,
  total: 90000,
  demo: true as const,
  note: "Tarjetas seleccionadas.",
};

beforeEach(() => {
  resetBrowserState();
  seedCart([cartLine({ unitPrice: 90000 })]);
});
afterEach(() => vi.unstubAllGlobals());

function renderCheckout(routes: RouteTable) {
  stubApi(routes);
  const router = createMemoryRouter([{ path: "/checkout", element: <CheckoutPage /> }], {
    initialEntries: ["/checkout"],
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const group = () => screen.findByRole("group", { name: "Medio de pago" });

describe("cuotas bajo Mercado Pago", () => {
  it("muestra «Hasta 3 cuotas sin interés de $ 30.000», la insignia y la nota", async () => {
    renderCheckout({
      "GET /api/checkout/options": { status: 200, body: options() },
      "POST /api/checkout/quote": { status: 200, body: quote({ installments: INSTALLMENTS }) },
    });
    const mp = await group();
    await waitFor(() => expect(mp).toHaveTextContent("Hasta 3 cuotas sin interés de $ 30.000"));
    expect(within(mp).getByText("Ejemplo simulado")).toBeInTheDocument();
    expect(mp).toHaveTextContent("Tarjetas seleccionadas.");
    expect(mp).not.toHaveTextContent("no se combinan");
    expect(
      screen.queryByLabelText(/número de tarjeta|vencimiento|código de seguridad|cvv/i),
    ).toBeNull();
  });

  it("con interés no dice «sin interés»", async () => {
    renderCheckout({
      "GET /api/checkout/options": { status: 200, body: options() },
      "POST /api/checkout/quote": {
        status: 200,
        body: quote({ installments: { ...INSTALLMENTS, interestFree: false, note: null } }),
      },
    });
    const mp = await group();
    await waitFor(() => expect(mp).toHaveTextContent("Hasta 3 cuotas de $ 30.000"));
    expect(mp).not.toHaveTextContent("sin interés");
  });

  it("con installmentsNotice explica que no se combinan con promociones", async () => {
    renderCheckout({
      "GET /api/checkout/options": { status: 200, body: options() },
      "POST /api/checkout/quote": {
        status: 200,
        body: quote({ installments: null, installmentsNotice: "NOT_WITH_PROMOTIONS" }),
      },
    });
    const mp = await group();
    await waitFor(() =>
      expect(mp).toHaveTextContent(
        "En esta demostración, las cuotas se muestran solo en compras sin promociones aplicadas.",
      ),
    );
    expect(within(mp).queryByText("Ejemplo simulado")).toBeNull();
  });

  it("sin cuotas ni aviso no muestra nada", async () => {
    renderCheckout({
      "GET /api/checkout/options": { status: 200, body: options() },
      "POST /api/checkout/quote": {
        status: 200,
        body: quote({ installments: null, installmentsNotice: null }),
      },
    });
    const mp = await group();
    await waitFor(() => expect(mp).toHaveTextContent("$ 76.500"));
    expect(mp).not.toHaveTextContent(/cuotas|Ejemplo simulado/);
  });
});

describe("«Cómo podés pagar»", () => {
  const block = () => screen.findByRole("region", { name: "Cómo podés pagar" });

  it("muestra regular, promoción, Mercado Pago con cuotas y transferencia con el % real", async () => {
    renderCheckout({
      "GET /api/checkout/options": { status: 200, body: options(true, 15) },
      "POST /api/checkout/quote": {
        status: 200,
        body: quote({
          regularSubtotal: 100000,
          discountTotal: 10000,
          itemsSubtotal: 90000,
          grandTotal: 90000,
          installments: INSTALLMENTS,
        }),
      },
    });
    const el = await block();
    expect(el).toHaveTextContent("Precio regular$ 100.000");
    expect(el).toHaveTextContent("Precio con promoción$ 90.000");
    expect(el).toHaveTextContent("Mercado Pago$ 90.000");
    expect(el).toHaveTextContent("Hasta 3 cuotas sin interés de $ 30.000");
    expect(el).toHaveTextContent("Transferencia$ 76.500");
    expect(el).toHaveTextContent("15 % sobre el precio regular, no acumulable");
    expect(el).not.toHaveTextContent("20 %");
  });

  it("con transferencia elegida sigue mostrando el precio con promoción (sale del total de Mercado Pago)", async () => {
    renderCheckout({
      "GET /api/checkout/options": { status: 200, body: options(true, 20) },
      "POST /api/checkout/quote": {
        status: 200,
        body: quote({
          paymentMethod: "BANK_TRANSFER",
          regularSubtotal: 100000,
          discountTotal: 20000,
          itemsSubtotal: 80000,
          grandTotal: 80000,
          totalsByMethod: [
            { method: "MERCADOPAGO", grandTotal: 90000 },
            { method: "BANK_TRANSFER", grandTotal: 80000 },
          ],
        }),
      },
    });
    const el = await block();
    expect(el).toHaveTextContent("Precio regular$ 100.000");
    expect(el).toHaveTextContent("Precio con promoción$ 90.000");
    expect(el).toHaveTextContent("Mercado Pago$ 90.000");
    expect(el).toHaveTextContent("Transferencia$ 80.000");
  });

  it("si transferencia y Mercado Pago empatan lo dice", async () => {
    renderCheckout({
      "GET /api/checkout/options": { status: 200, body: options() },
      "POST /api/checkout/quote": {
        status: 200,
        body: quote({
          totalsByMethod: [
            { method: "MERCADOPAGO", grandTotal: 90000 },
            { method: "BANK_TRANSFER", grandTotal: 90000 },
          ],
        }),
      },
    });
    const el = await block();
    expect(el).toHaveTextContent("Transferencia$ 90.000");
    expect(el).toHaveTextContent("Mismo total que con Mercado Pago");
    expect(el).not.toHaveTextContent("sobre el precio regular");
    expect(el).not.toHaveTextContent("Precio con promoción");
  });

  it("sin transferencia ofrecida no aparece el bloque", async () => {
    renderCheckout({
      "GET /api/checkout/options": { status: 200, body: options(false) },
      "POST /api/checkout/quote": { status: 200, body: quote() },
    });
    await screen.findByRole("heading", { name: "Tu pedido" });
    await waitFor(() =>
      expect(screen.getByRole("complementary")).toHaveTextContent("Total$ 90.000"),
    );
    expect(screen.queryByRole("region", { name: "Cómo podés pagar" })).toBeNull();
  });
});
