import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CheckoutOrderInput, CheckoutQuoteDto } from "@soluciones-opticas/shared";
import { CartPage } from "../src/pages/CartPage";
import { CheckoutPage } from "../src/pages/CheckoutPage";
import { OrderPage } from "../src/pages/OrderPage";
import { ProductCard } from "../src/components/products/ProductCard";
import { orderAccessKey } from "../src/lib/order-access";
import {
  GUEST_TOKEN,
  cartLine,
  defaultQuote,
  orderDto,
  requestsTo,
  resetBrowserState,
  seedCart,
  stubApi,
  type RouteTable,
} from "./order-fixtures";

// RF-16 — cart, checkout and order show what the API quoted: regular price
// struck out, benefit label, free units, Subtotal / Descuento / Total, the
// payment method choice and the PRICE_CHANGED confirmation.

const V1 = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "66666666-6666-4666-8666-666666666666";

function quoteWith(overrides: Partial<CheckoutQuoteDto> = {}): CheckoutQuoteDto {
  return {
    paymentMethod: "MERCADOPAGO",
    lines: [
      {
        productSlug: "test-frame",
        variantId: V1,
        quantity: 2,
        problem: null,
        maxQuantity: 3,
        regularUnitPrice: 50000,
        regularLineTotal: 100000,
        discountAmount: 50000,
        lineTotal: 50000,
        bonifiedQuantity: 1,
        benefit: { kind: "TWO_FOR_ONE", label: "2x1" },
      },
    ],
    regularSubtotal: 100000,
    discountTotal: 50000,
    itemsSubtotal: 50000,
    shippingPrice: 0,
    grandTotal: 50000,
    totalsByMethod: [
      { method: "MERCADOPAGO", grandTotal: 50000 },
      { method: "BANK_TRANSFER", grandTotal: 40000 },
    ],
    pricingRules: "test",
    ...overrides,
  };
}

beforeEach(() => resetBrowserState());
afterEach(() => vi.unstubAllGlobals());

function renderRoutes(initial: string, routes: RouteTable) {
  const fetchMock = stubApi(routes);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: "/cart", element: <CartPage /> },
      { path: "/checkout", element: <CheckoutPage /> },
      { path: "/order/:orderNumber", element: <OrderPage /> },
    ],
    { initialEntries: [initial] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { fetchMock, router };
}

describe("Carrito con quote", () => {
  beforeEach(() => seedCart([cartLine({ quantity: 2, unitPrice: 50000 })]));

  it("muestra regular tachado, total final, beneficio, bonificadas y Subtotal/Descuento/Total", async () => {
    const { fetchMock } = renderRoutes("/cart", {
      "POST /api/checkout/quote": { status: 200, body: quoteWith() },
    });
    const row = (await screen.findAllByRole("listitem"))[0]!;
    await waitFor(() => expect(within(row).getByText("2x1")).toBeInTheDocument());
    expect(within(row).getByText("1 unidad bonificada (2x1)")).toBeInTheDocument();
    expect(row.querySelector("s")).toHaveTextContent("$ 100.000");

    const summary = screen.getByRole("complementary");
    expect(summary).toHaveTextContent("Subtotal (2)$ 100.000");
    expect(summary).toHaveTextContent("Descuento−$ 50.000");
    expect(summary).toHaveTextContent("Total$ 50.000");
    expect(summary).not.toHaveTextContent(/estimado/i);
    const [call] = requestsTo(fetchMock, "POST", "/api/checkout/quote");
    expect(JSON.parse(String(call![1]!.body))).toEqual({
      items: [{ productSlug: "test-frame", variantId: V1, graduationMode: "NONE", quantity: 2 }],
      paymentMethod: "MERCADOPAGO",
    });
  });

  it("el selector de cantidad se limita al maxQuantity de la quote", async () => {
    renderRoutes("/cart", { "POST /api/checkout/quote": { status: 200, body: quoteWith() } });
    const select = await screen.findByLabelText("Cantidad");
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(3));
  });

  it("sin descuento no aparece la línea Descuento", async () => {
    renderRoutes("/cart", {
      "POST /api/checkout/quote": {
        status: 200,
        body: quoteWith({
          ...defaultQuote([{ productSlug: "test-frame", variantId: V1, quantity: 2 }]),
        }),
      },
    });
    const summary = await screen.findByRole("complementary");
    await waitFor(() => expect(summary).toHaveTextContent("Subtotal"));
    expect(summary).not.toHaveTextContent("Descuento");
  });

  it("si la quote falla, queda el estimado local etiquetado", async () => {
    renderRoutes("/cart", {
      "POST /api/checkout/quote": { status: 500, body: { error: { code: "X", message: "x" } } },
    });
    const summary = await screen.findByRole("complementary");
    expect(summary).toHaveTextContent("Total estimado — se confirma al continuar$ 100.000");
  });
});

describe("Checkout con medio de pago", () => {
  const OPTIONS = {
    pickup: {
      branches: [{ id: BRANCH_ID, name: "Sucursal Test", address: "Calle Test 123" }],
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
  };
  const CREATED = {
    orderNumber: "SOJ-000123",
    accessToken: GUEST_TOKEN,
    status: "PENDING_PAYMENT",
    paymentStatus: "NOT_STARTED",
    currency: "ARS",
    itemsSubtotal: 50000,
    customerShippingPrice: 0,
    grandTotal: 50000,
    discountTotal: 50000,
    paymentMethod: "MERCADOPAGO",
    requiresOpticalConsultation: false,
    stockReservedUntil: "2026-09-25T15:30:00.000Z",
  };
  beforeEach(() => seedCart([cartLine({ quantity: 2, unitPrice: 50000 })]));

  const quoteFor = (init: RequestInit | undefined) => {
    const method = JSON.parse(String(init?.body)).paymentMethod as "MERCADOPAGO" | "BANK_TRANSFER";
    return {
      status: 200,
      body: quoteWith({
        paymentMethod: method,
        grandTotal: method === "BANK_TRANSFER" ? 40000 : 50000,
      }),
    };
  };

  async function fillContact(user: ReturnType<typeof userEvent.setup>) {
    for (const [label, value] of [
      ["Nombre", "Test"],
      ["Apellido", "Buyer"],
      ["Email", "buyer@example.test"],
      ["Teléfono", "3884000000"],
    ] as const) {
      await user.click(await screen.findByLabelText(label));
      await user.paste(value);
    }
  }
  const bodies = (fetchMock: ReturnType<typeof stubApi>) =>
    requestsTo(fetchMock, "POST", "/api/checkout/orders").map(
      ([, init]) => JSON.parse(String(init!.body)) as CheckoutOrderInput,
    );

  it("ofrece Mercado Pago y transferencia con su total; envía método y total esperado", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderRoutes("/checkout", {
      "GET /api/checkout/options": { status: 200, body: OPTIONS },
      "POST /api/checkout/quote": (init) => quoteFor(init),
      "POST /api/checkout/orders": { status: 201, body: CREATED },
      "GET /api/orders/SOJ-000123": { status: 200, body: orderDto() },
    });
    await fillContact(user);
    const group = await screen.findByRole("group", { name: "Medio de pago" });
    await waitFor(() => expect(group).toHaveTextContent("$ 40.000"));
    expect(group).toHaveTextContent("Transferencia simulada — no se cobra nada.");
    expect(group).toHaveTextContent(
      "Tenés que transferir y esperar la acreditación; te contactamos con los datos.",
    );
    expect(group).not.toHaveTextContent(/CBU|alias/i);

    await user.click(within(group).getByRole("radio", { name: /Transferencia bancaria/ }));
    const confirm = screen.getByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await screen.findByRole("heading", { level: 1 });
    expect(bodies(fetchMock)[0]).toMatchObject({
      paymentMethod: "BANK_TRANSFER",
      expectedGrandTotal: 40000,
    });
  });

  it("no se puede confirmar sin una quote vigente", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderRoutes("/checkout", {
      "GET /api/checkout/options": { status: 200, body: OPTIONS },
      "POST /api/checkout/quote": { status: 500, body: { error: { code: "X", message: "x" } } },
    });
    await fillContact(user);
    expect(await screen.findByRole("button", { name: "Confirmar pedido" })).toBeDisabled();
    expect(await screen.findByText(/No pudimos calcular el total/)).toBeInTheDocument();
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);
  });

  it("PRICE_CHANGED: muestra motivos y nuevo total, conserva el formulario y exige un clic explícito", async () => {
    const user = userEvent.setup({ delay: null });
    const changed = quoteWith({ grandTotal: 60000, discountTotal: 40000 });
    let attempts = 0;
    const { fetchMock } = renderRoutes("/checkout", {
      "GET /api/checkout/options": { status: 200, body: OPTIONS },
      "POST /api/checkout/quote": (init) => quoteFor(init),
      "POST /api/checkout/orders": () => {
        attempts += 1;
        return attempts === 1
          ? {
              status: 409,
              body: {
                error: {
                  code: "PRICE_CHANGED",
                  message: "El total cambió.",
                  details: {
                    quote: changed,
                    reasons: [
                      "El total cambió: viste $100.000,00 y ahora es $60.000,00.",
                      "La promoción 2x1 terminó.",
                    ],
                    priceChange: {
                      previousTotal: 100000,
                      currentTotal: 60000,
                      difference: -40000,
                      paymentMethod: "MERCADOPAGO",
                      confirmationRequired: true,
                      reasons: [
                        {
                          code: "TOTAL_CHANGED",
                          message: "El total cambió: viste $100.000,00 y ahora es $60.000,00.",
                        },
                        { code: "PROMOTION_ENDED", message: "La promoción 2x1 terminó." },
                      ],
                    },
                  },
                },
              },
            }
          : { status: 201, body: CREATED };
      },
      "GET /api/orders/SOJ-000123": { status: 200, body: orderDto() },
    });
    await fillContact(user);
    const confirm = await screen.findByRole("button", { name: "Confirmar pedido" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    const alert = await screen.findByText(/^El total cambió: antes/);
    const box = alert.closest("[role=alert]")!;
    expect(box).toHaveTextContent("La promoción 2x1 terminó.");
    expect(box).toHaveTextContent("ahora $ 60.000.");
    // One statement, one money format: the API's own restatement is dropped.
    expect(box).not.toHaveTextContent(/viste|,00/);
    expect(screen.getAllByText(/El total cambió/)).toHaveLength(1);
    expect(screen.getByLabelText("Nombre")).toHaveValue("Test"); // RF-15
    expect(bodies(fetchMock)).toHaveLength(1);
    // Not sent again by itself; the usual button is replaced.
    expect(screen.queryByRole("button", { name: "Confirmar pedido" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Revisar y confirmar el nuevo total" }));
    await screen.findByRole("heading", { level: 1 });
    const sent = bodies(fetchMock);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ paymentMethod: "MERCADOPAGO", expectedGrandTotal: 60000 });
    // A new body → a new Idempotency-Key.
    const keys = requestsTo(fetchMock, "POST", "/api/checkout/orders").map(
      ([, init]) => (init!.headers as Record<string, string>)["Idempotency-Key"],
    );
    expect(keys[0]).not.toBe(keys[1]);
  });
});

describe("Pedido", () => {
  const renderOrder = (order: ReturnType<typeof orderDto>) => {
    window.sessionStorage.setItem(orderAccessKey("SOJ-000123"), GUEST_TOKEN);
    return renderRoutes("/order/SOJ-000123", {
      "GET /api/orders/SOJ-000123": { status: 200, body: order },
    });
  };
  const base = orderDto();

  it("muestra regular tachado, total de línea, beneficio, bonificadas y Subtotal/Descuento/Total", async () => {
    renderOrder(
      orderDto({
        itemsSubtotal: 50000,
        discountTotal: 50000,
        grandTotal: 50000,
        items: [
          {
            ...base.items[0]!,
            unitPrice: 50000,
            quantity: 2,
            discountAmount: 50000,
            bonifiedQuantity: 1,
            benefitLabel: "2x1",
            lineTotal: 50000,
          },
        ],
      }),
    );
    const products = await screen.findByRole("region", { name: "Productos" });
    expect(products.querySelector("s")).toHaveTextContent("$ 100.000");
    expect(products).toHaveTextContent("2x1");
    expect(products).toHaveTextContent("1 unidad bonificada (2x1)");
    const totals = screen.getByRole("region", { name: "Resumen" });
    expect(totals).toHaveTextContent("Subtotal$ 100.000");
    expect(totals).toHaveTextContent("Descuento−$ 50.000");
    expect(totals).toHaveTextContent("Total$ 50.000");
  });

  it("transferencia: «Pendiente de acreditación», sin botón de Mercado Pago ni datos bancarios", async () => {
    renderOrder(orderDto({ paymentMethod: "BANK_TRANSFER" }));
    await screen.findByRole("heading", { name: "Pendiente de acreditación" });
    expect(screen.queryByRole("button", { name: /Mercado Pago/ })).toBeNull();
    expect(document.body).toHaveTextContent(
      "Tenés que transferir y esperar la acreditación; te contactamos con los datos.",
    );
    expect(document.body).not.toHaveTextContent(/CBU|alias/i);
    expect(screen.getByText("Transferencia bancaria")).toBeInTheDocument();
  });
});

describe("ProductCard con descuento", () => {
  it("tacha el regular y muestra «−X %» solo cuando vienen", () => {
    const item = {
      name: "Demo",
      slug: "demo",
      kind: "FRAME" as const,
      priceFrom: false,
      brand: { name: "Marca", slug: "marca" },
      category: { name: "Anteojos", slug: "anteojos" },
      shape: null,
      styles: [],
      inStock: true,
      price: 90000,
      frameMeasurements: {
        lensWidth: null,
        bridgeWidth: null,
        templeLength: null,
        lensHeight: null,
        frameWidth: null,
      },
      colors: [],
      colorSwatches: [],
      image: null,
      compareAtPrice: 100000,
      discountPercent: 10,
    };
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider
          router={createMemoryRouter([{ path: "/", element: <ProductCard product={item} /> }])}
        />
      </QueryClientProvider>,
    );
    expect(document.querySelector("s")).toHaveTextContent("$ 100.000");
    expect(document.body).toHaveTextContent("−10 %");
    unmount();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider
          router={createMemoryRouter([
            {
              path: "/",
              element: (
                <ProductCard product={{ ...item, compareAtPrice: null, discountPercent: null }} />
              ),
            },
          ])}
        />
      </QueryClientProvider>,
    );
    expect(document.querySelector("s")).toBeNull();
    expect(document.body).not.toHaveTextContent("%");
  });
});
