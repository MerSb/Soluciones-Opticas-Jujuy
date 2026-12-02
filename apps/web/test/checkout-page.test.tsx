import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CheckoutOrderInput } from "@soluciones-opticas/shared";
import { CheckoutPage } from "../src/pages/CheckoutPage";
import { OrderPage } from "../src/pages/OrderPage";
import { parseStoredCart } from "../src/lib/cart/cart";
import { CART_STORAGE_KEY } from "../src/lib/cart/cart-store";
import { orderAccessKey } from "../src/lib/order-access";
import {
  GUEST_TOKEN,
  TEST_USER,
  cartLine,
  orderDto,
  requestsTo,
  resetBrowserState,
  seedCart,
  stubApi,
  type RouteTable,
} from "./order-fixtures";

// Payments V1 — Phase C checkout: guest or account, pickup or delivery,
// only the API contract is sent, the cart is kept on any failure and
// emptied only after a 201, and the guest token lives in sessionStorage.

const BRANCH_ID = "66666666-6666-4666-8666-666666666666";
// GET /api/checkout/options: one enabled pickup branch, pickup free,
// home delivery off (RF-03, RF-04). DELIVERY_ON turns delivery on.
const optionsReply = (deliveryEnabled: boolean) => ({
  status: 200,
  body: {
    pickup: {
      branches: [{ id: BRANCH_ID, name: "Sucursal Test", address: "Calle Test 123" }],
      customerPrice: 0,
    },
    delivery: { enabled: deliveryEnabled },
  },
});
const DELIVERY_ON = { "GET /api/checkout/options": optionsReply(true) };
const CREATED = {
  orderNumber: "SOJ-000123",
  accessToken: GUEST_TOKEN,
  status: "PENDING_PAYMENT",
  paymentStatus: "NOT_STARTED",
  currency: "ARS",
  itemsSubtotal: 1500,
  customerShippingPrice: 0,
  grandTotal: 1500,
  requiresOpticalConsultation: false,
  stockReservedUntil: "2026-09-25T15:30:00.000Z",
};

function renderCheckout(routes: RouteTable = {}) {
  const fetchMock = stubApi({
    "GET /api/checkout/options": optionsReply(false),
    "POST /api/checkout/orders": { status: 201, body: CREATED },
    "GET /api/orders/SOJ-000123": { status: 200, body: orderDto() },
    ...routes,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: "/checkout", element: <CheckoutPage /> },
      { path: "/order/:orderNumber", element: <OrderPage /> },
      { path: "/cart", element: <p>Cart page</p> },
    ],
    { initialEntries: ["/checkout"] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { fetchMock, router };
}

type User = ReturnType<typeof userEvent.setup>;

/** One input event per field (like autofill/paste) instead of one per
 * keystroke: these tests are about the checkout flow, not typing, and a
 * re-render per character made them slow under a loaded runner. */
async function fill(user: User, field: HTMLElement, value: string) {
  await user.click(field);
  await user.paste(value);
}

async function fillContact(user: User, phone = "388 400-0000") {
  await fill(user, await screen.findByLabelText("Nombre"), "Test");
  await fill(user, screen.getByLabelText("Apellido"), "Buyer");
  await fill(user, screen.getByLabelText("Email"), "buyer@example.test");
  if (phone) await fill(user, screen.getByLabelText("Teléfono"), phone);
}

const postedBody = (fetchMock: ReturnType<typeof stubApi>) => {
  const [call] = requestsTo(fetchMock, "POST", "/api/checkout/orders");
  return JSON.parse(String(call![1]!.body)) as CheckoutOrderInput;
};
const storedCart = () => parseStoredCart(window.localStorage.getItem(CART_STORAGE_KEY));

beforeEach(() => {
  resetBrowserState();
  seedCart([
    cartLine({ quantity: 1, unitPrice: 1000 }),
    cartLine({
      variantId: "77777777-7777-4777-8777-777777777777",
      lensTypeId: "22222222-2222-4222-8222-222222222222",
      lensTypeName: "Test HD",
      graduationMode: "CUSTOM",
      unitPrice: 1500,
    }),
  ]);
});
afterEach(() => vi.unstubAllGlobals());

describe("CheckoutPage — guest", () => {
  it("creates a pickup order sending only the API contract, then shows it", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock, router } = renderCheckout();
    await fillContact(user);
    // RF-03: the only branch is a card, already chosen — no selector; its
    // name and address come from the API, never hardcoded. RF-04: with
    // delivery off there is no method choice at all.
    const pickup = await screen.findByRole("group", { name: "Lugar de retiro" });
    expect(within(pickup).getByText("Sucursal Test")).toBeInTheDocument();
    expect(within(pickup).getByText("Calle Test 123")).toBeInTheDocument();
    expect(within(pickup).getByText("Sin costo")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/Gratis a todo el país|Envío a domicilio/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));

    await screen.findByRole("heading", { name: "Tu pedido está reservado" });
    const body = postedBody(fetchMock);
    expect(body).toEqual({
      // RF-16: the method and the total the buyer saw (from the quote);
      // compared by the API, never charged.
      paymentMethod: "MERCADOPAGO",
      expectedGrandTotal: 2000,
      customer: {
        firstName: "Test",
        lastName: "Buyer",
        email: "buyer@example.test",
        // RF-12: pasted with separators, sent as digits only.
        phone: "3884000000",
      },
      delivery: { method: "PICKUP", branchId: BRANCH_ID },
      billing: { invoiceRequested: false },
      items: [
        {
          productSlug: "test-frame",
          variantId: "11111111-1111-4111-8111-111111111111",
          graduationMode: "NONE",
          quantity: 1,
        },
        {
          productSlug: "test-frame",
          variantId: "77777777-7777-4777-8777-777777777777",
          lensTypeId: "22222222-2222-4222-8222-222222222222",
          lensOptionId: null,
          graduationMode: "CUSTOM",
          quantity: 1,
        },
      ],
    });
    const raw = JSON.stringify(body);
    for (const forbidden of [
      "unitPrice",
      "price",
      "total",
      "stock",
      "status",
      "userId",
      "discount",
    ]) {
      expect(raw).not.toContain(forbidden);
    }

    // Token: sessionStorage only, never the URL, never localStorage.
    expect(window.sessionStorage.getItem(orderAccessKey("SOJ-000123"))).toBe(GUEST_TOKEN);
    const location = router.state.location;
    expect(`${location.pathname}${location.search}${location.hash}`).toBe("/order/SOJ-000123");
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)!;
      expect(window.localStorage.getItem(key)).not.toContain(GUEST_TOKEN);
    }
    // Emptied only after the 201.
    expect(storedCart()).toEqual([]);
    // The backend's total replaces the frontend estimate (2500 → 1500).
    expect(screen.getAllByText(/1\.500/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/2\.500/)).not.toBeInTheDocument();
  });

  it("creates a delivery order with the address (only when delivery is enabled)", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderCheckout(DELIVERY_ON);
    await fillContact(user);
    await user.click(screen.getByRole("radio", { name: /Envío a domicilio/ }));
    await fill(user, screen.getByLabelText("Nombre de quien recibe"), "Test Recipient");
    await fill(user, screen.getByLabelText("Calle"), "Calle Falsa");
    await fill(user, screen.getByLabelText("Número"), "123");
    await fill(user, screen.getByLabelText("Localidad"), "San Salvador de Jujuy");
    await user.selectOptions(screen.getByLabelText("Provincia"), "Y");
    await fill(user, screen.getByLabelText("Código postal"), "4600");
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));

    await screen.findByRole("heading", { name: "Tu pedido está reservado" });
    expect(postedBody(fetchMock).delivery).toEqual({
      method: "DELIVERY",
      address: {
        recipientName: "Test Recipient",
        streetName: "Calle Falsa",
        streetNumber: "123",
        floor: null,
        apartment: null,
        city: "San Salvador de Jujuy",
        provinceCode: "Y",
        postalCode: "4600",
        references: null,
      },
    });
  });

  it("a final consumer may skip billing data; an invoice with DNI asks for name and number", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderCheckout();
    await fillContact(user);
    // RF-05: nothing fiscal is asked unless the buyer wants an invoice.
    expect(screen.queryByLabelText("Condición frente al IVA")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("DNI o CUIL")).not.toBeInTheDocument();
    expect(screen.queryByText(/factura electrónica al email/)).not.toBeInTheDocument();
    expect(screen.getByText(/El número de pedido no es una factura/)).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Necesito factura con mis datos" }));
    expect(screen.getByLabelText("Condición frente al IVA")).toHaveValue("5");
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    expect(await screen.findByText("Ingresá tu DNI o CUIL.")).toBeInTheDocument();
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);

    await fill(user, screen.getByLabelText("Nombre completo"), "Persona Ficticia");
    await fill(user, screen.getByLabelText("DNI o CUIL"), "11.111.111");
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    await screen.findByRole("heading", { name: "Tu pedido está reservado" });
    expect(postedBody(fetchMock).billing).toEqual({
      invoiceRequested: true,
      billingName: "Persona Ficticia",
      billingTaxId: "11.111.111",
      billingAddressLine: null,
      ivaConditionCode: 5,
    });
  });

  it("a Responsable Inscripto must give a valid CUIT (check digit)", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderCheckout();
    await fillContact(user);
    await user.click(screen.getByRole("checkbox", { name: "Necesito factura con mis datos" }));
    await user.selectOptions(screen.getByLabelText("Condición frente al IVA"), "1");
    await fill(user, screen.getByLabelText("Razón social"), "Empresa Ficticia SA");
    await fill(user, screen.getByLabelText("CUIT"), "20-11111111-3");
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    expect(
      await screen.findByText("El CUIT no es válido: revisá los 11 dígitos."),
    ).toBeInTheDocument();
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);

    await user.clear(screen.getByLabelText("CUIT"));
    await fill(user, screen.getByLabelText("CUIT"), "20-11111111-2");
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    await screen.findByRole("heading", { name: "Tu pedido está reservado" });
    expect(postedBody(fetchMock).billing).toMatchObject({
      invoiceRequested: true,
      billingTaxId: "20-11111111-2",
      ivaConditionCode: 1,
      billingDocType: 80,
    });
  });

  it("RF-12: the phone keeps digits only — typed, pasted or with letters", async () => {
    const user = userEvent.setup();
    renderCheckout();
    const phone = await screen.findByLabelText("Teléfono");
    expect(phone).toHaveAttribute("type", "tel");
    expect(phone).toHaveAttribute("inputmode", "numeric");
    expect(phone).toHaveAttribute("placeholder", "Ej.: 3885123456");
    expect(phone).toBeRequired();
    expect(phone).toHaveAccessibleDescription(
      /Ingresá tu número con código de área, sin espacios ni guiones/,
    );

    await user.type(phone, "38a8-5 1");
    expect(phone).toHaveValue("38851");
    expect(phone).toHaveAccessibleDescription(/Quitamos los signos que no son números/);

    await user.clear(phone);
    await fill(user, phone, "+54 9 (0388) 512-3456");
    expect(phone).toHaveValue("54903885123456");

    await user.clear(phone);
    await fill(user, phone, "388512345");
    await user.tab();
    expect(phone).toHaveAccessibleDescription(/Faltan dígitos/);
    await user.type(phone, "6");
    expect(phone).toHaveValue("3885123456");
    expect(phone).toHaveAttribute("aria-invalid", "false");
  });

  it("requires a phone, with the error tied to the field and focused", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderCheckout();
    await fillContact(user, "");
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));

    const phone = screen.getByLabelText("Teléfono");
    expect(phone).toHaveAttribute("aria-invalid", "true");
    expect(phone).toHaveAccessibleDescription(/Ingresá un teléfono/);
    await waitFor(() => expect(phone).toHaveFocus());
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);
  });

  it("blocks a second submit while the first is pending", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock } = renderCheckout({
      "POST /api/checkout/orders": () => new Promise(() => {}),
    });
    await fillContact(user);
    await screen.findByRole("group", { name: "Lugar de retiro" });
    const submit = screen.getByRole("button", { name: "Confirmar pedido" });
    await user.click(submit);
    expect(await screen.findByRole("button", { name: "Creando tu pedido…" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Creando tu pedido…" }));
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(1);
  });

  it("OUT_OF_STOCK keeps the whole cart and points back to it", async () => {
    const user = userEvent.setup({ delay: null });
    renderCheckout({
      "POST /api/checkout/orders": {
        status: 409,
        body: { error: { code: "OUT_OF_STOCK", message: "internal detail" } },
      },
    });
    await fillContact(user);
    await screen.findByRole("group", { name: "Lugar de retiro" });
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));

    const alert = await screen.findByText(/ya no tiene stock suficiente/);
    expect(alert.closest("[role=alert]")).not.toBeNull();
    expect(screen.getByRole("link", { name: "Revisar el carrito" })).toHaveAttribute(
      "href",
      "/cart",
    );
    expect(screen.queryByText("internal detail")).not.toBeInTheDocument();
    expect(storedCart()).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Confirmar pedido" })).toBeEnabled();
  });

  it("SHIPPING_NOT_COVERED keeps the form and the cart", async () => {
    const user = userEvent.setup({ delay: null });
    renderCheckout({
      ...DELIVERY_ON,
      "POST /api/checkout/orders": {
        status: 422,
        body: { error: { code: "SHIPPING_NOT_COVERED", message: "No." } },
      },
    });
    await fillContact(user);
    await user.click(screen.getByRole("radio", { name: /Envío a domicilio/ }));
    await fill(user, screen.getByLabelText("Nombre de quien recibe"), "Test Recipient");
    await fill(user, screen.getByLabelText("Calle"), "Calle Falsa");
    await fill(user, screen.getByLabelText("Número"), "123");
    await fill(user, screen.getByLabelText("Localidad"), "Test City");
    await user.selectOptions(screen.getByLabelText("Provincia"), "V");
    await fill(user, screen.getByLabelText("Código postal"), "9410");
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));

    expect(
      await screen.findByText(/Todavía no hacemos envíos a esa dirección/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Calle")).toHaveValue("Calle Falsa");
    expect(screen.getByLabelText("Código postal")).toHaveValue("9410");
    expect(storedCart()).toHaveLength(2);
  });

  it("a server error shows generic copy, never internals, and keeps the cart", async () => {
    const user = userEvent.setup({ delay: null });
    renderCheckout({
      "POST /api/checkout/orders": {
        status: 500,
        body: { error: { code: "INTERNAL_ERROR", message: "PrismaClientKnownRequestError SQL" } },
      },
    });
    await fillContact(user);
    await screen.findByRole("group", { name: "Lugar de retiro" });
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    expect(await screen.findByText(/No pudimos crear tu pedido/)).toBeInTheDocument();
    expect(screen.queryByText(/Prisma|SQL/)).not.toBeInTheDocument();
    expect(storedCart()).toHaveLength(2);
  });

  it("does not offer checkout with an empty cart", async () => {
    resetBrowserState();
    renderCheckout();
    expect(
      await screen.findByRole("heading", { name: "No hay productos para comprar" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmar pedido" })).not.toBeInTheDocument();
  });
});

describe("CheckoutPage — signed in", () => {
  it("prefills safe account data and returns no guest token to store", async () => {
    const user = userEvent.setup({ delay: null });
    const { fetchMock, router } = renderCheckout({
      "GET /api/auth/me": { status: 200, body: TEST_USER },
      "POST /api/checkout/orders": {
        status: 201,
        body: { ...CREATED, accessToken: undefined },
      },
      "GET /api/account/orders/SOJ-000123": { status: 200, body: orderDto() },
    });
    await waitFor(() => expect(screen.getByLabelText("Nombre")).toHaveValue("Cuenta"));
    expect(screen.getByLabelText("Email")).toHaveValue("cuenta@example.test");
    expect(screen.getByLabelText("Teléfono")).toHaveValue("3880000001");
    expect(screen.queryByText(/Podés comprar sin cuenta/)).not.toBeInTheDocument();
    await screen.findByRole("group", { name: "Lugar de retiro" });

    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    await screen.findByRole("heading", { name: "Tu pedido está reservado" });
    expect(router.state.location.pathname).toBe("/order/SOJ-000123");
    expect(window.sessionStorage.length).toBe(0);
    // The order page reads it through the account, not the guest route.
    expect(requestsTo(fetchMock, "GET", "/api/account/orders/SOJ-000123")).toHaveLength(1);
    expect(requestsTo(fetchMock, "GET", "/api/orders/SOJ-000123")).toHaveLength(0);
    expect(JSON.stringify(postedBody(fetchMock))).not.toContain("u1");
  });
});

describe("CheckoutPage — summary", () => {
  it("shows estimated totals, the configured pickup price and never internal shipping costs", async () => {
    renderCheckout();
    const summary = await screen.findByRole("complementary", { name: "Tu pedido" });
    expect(within(summary).getByText("Subtotal estimado")).toBeInTheDocument();
    expect(await within(summary).findByText("Sin costo")).toBeInTheDocument();
    expect(within(summary).queryByText(/GRATIS/)).toBeNull();
    expect(
      within(summary).getByText("Graduación personalizada — A coordinar con la óptica"),
    ).toBeInTheDocument();
    expect(
      within(summary).getByText(
        "Los precios y la disponibilidad se verifican al confirmar el pedido.",
      ),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/providerShippingCost|absorbed|costo del envío/i);
  });
});

describe("CheckoutPage — idempotency (one order per intention)", () => {
  const keysSent = (fetchMock: ReturnType<typeof stubApi>) =>
    requestsTo(fetchMock, "POST", "/api/checkout/orders").map(
      ([, init]) => (init!.headers as Record<string, string>)["Idempotency-Key"],
    );

  it("retrying after a failed answer sends the SAME key; changed data sends a new one", async () => {
    const user = userEvent.setup({ delay: null });
    let calls = 0;
    const { fetchMock } = renderCheckout({
      "POST /api/checkout/orders": () => {
        calls += 1;
        return calls < 3
          ? { status: 502, body: { error: { code: "BAD_GATEWAY", message: "Sin respuesta." } } }
          : { status: 201, body: CREATED };
      },
    });
    await fillContact(user);
    await screen.findByRole("group", { name: "Lugar de retiro" });
    const confirm = () => user.click(screen.getByRole("button", { name: "Confirmar pedido" }));

    await confirm();
    await screen.findByText(/No pudimos crear tu pedido/);
    await confirm(); // the same order again (e.g. after a timeout)
    await waitFor(() => expect(keysSent(fetchMock)).toHaveLength(2));
    const [first, retry] = keysSent(fetchMock);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(retry).toBe(first);
    // Nothing personal is kept next to the key.
    const stored = window.sessionStorage.getItem("soj.checkout.idempotency") ?? "";
    expect(stored).not.toMatch(/buyer@example|Test|Buyer/);

    // The buyer changes their phone: that is another order → another key.
    const phone = screen.getByLabelText("Teléfono");
    await user.clear(phone);
    await fill(user, phone, "388 411-1111");
    await confirm();
    await waitFor(() => expect(keysSent(fetchMock)).toHaveLength(3));
    expect(keysSent(fetchMock)[2]).not.toBe(first);
  });
});
