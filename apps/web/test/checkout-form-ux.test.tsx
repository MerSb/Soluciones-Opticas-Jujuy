import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderWithProviders } from "./test-utils";
import {
  GUEST_TOKEN,
  cartLine,
  orderDto,
  requestsTo,
  resetBrowserState,
  seedCart,
  stubApi,
  type RouteTable,
} from "./order-fixtures";

// RF-01 / RF-02 / RF-06 / RF-07: required fields, validation after
// interaction, the first wrong field focused with everything kept, photos
// of the exact variant, and an account payment that renews an expired
// session instead of failing with a misleading «no pudimos conectar».

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { CheckoutPage } = await import("../src/pages/CheckoutPage");
const { PaymentCta } = await import("../src/components/orders/PaymentCta");

const BRANCH_ID = "66666666-6666-4666-8666-666666666666";
const OPTIONS = {
  status: 200,
  body: {
    pickup: {
      branches: [{ id: BRANCH_ID, name: "Soluciones Ópticas", address: "Alvear 732" }],
      customerPrice: 0,
    },
    delivery: { enabled: false },
  },
};

function renderCheckout(routes: RouteTable = {}) {
  const fetchMock = stubApi({ "GET /api/checkout/options": OPTIONS, ...routes });
  const router = createMemoryRouter(
    [
      { path: "/checkout", element: <CheckoutPage /> },
      { path: "/order/:orderNumber", element: <p>Pedido</p> },
    ],
    { initialEntries: ["/checkout"] },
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

beforeEach(() => {
  resetBrowserState();
  seedCart([
    cartLine({
      imagePublicId: "soluciones-opticas/products/p1/v1/a",
      variantSku: "CIE-RUN-NEG",
      quantity: 2,
      unitPrice: 52000,
    }),
  ]);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("RF-01 — required fields", () => {
  it("says what is required, marks optional sections, and shows no error on arrival", async () => {
    renderCheckout();
    await screen.findByRole("group", { name: "Lugar de retiro" });
    expect(screen.getByText(/son obligatorios\./)).toBeInTheDocument();
    for (const label of ["Nombre", "Apellido", "Email", "Teléfono"]) {
      const field = screen.getByLabelText(label);
      expect(field).toBeRequired();
      expect(field).toHaveAttribute("aria-invalid", "false");
    }
    expect(screen.getByText("(opcional)")).toBeInTheDocument(); // Facturación
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Teléfono")).toHaveAttribute("placeholder", "Ej.: 3885123456");
  });

  it("validates a field only after leaving it, with its own message, and clears it when fixed", async () => {
    const user = userEvent.setup({ delay: null });
    renderCheckout();
    const email = await screen.findByLabelText("Email");
    await user.type(email, "nombre@");
    expect(email).toHaveAttribute("aria-invalid", "false"); // still typing
    await user.tab();
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAccessibleDescription("Revisá el formato del email.");
    // Other untouched fields stay quiet.
    expect(screen.getByLabelText("Nombre")).toHaveAttribute("aria-invalid", "false");
    await user.type(email, "correo.com");
    expect(email).toHaveAttribute("aria-invalid", "false");
  });

  it("accepts Argentine names and phones without needless restrictions", async () => {
    const user = userEvent.setup({ delay: null });
    const fetchMock = renderCheckout({
      "POST /api/checkout/orders": {
        status: 201,
        body: { orderNumber: "SOJ-000001", accessToken: GUEST_TOKEN },
      },
    });
    await user.type(await screen.findByLabelText("Nombre"), "María José");
    await user.type(screen.getByLabelText("Apellido"), "O'Connor-Núñez");
    await user.type(screen.getByLabelText("Email"), "maria@example.test");
    await user.type(screen.getByLabelText("Teléfono"), "+54 9 388 15-400-0000");
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    await waitFor(() =>
      expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(1),
    );
  });
});

describe("RF-02 — confirming with missing data", () => {
  it("explains, focuses the first wrong field, keeps everything typed, sends nothing", async () => {
    const user = userEvent.setup({ delay: null });
    const fetchMock = renderCheckout();
    await user.type(await screen.findByLabelText("Nombre"), "María");
    await user.type(screen.getByLabelText("Teléfono"), "388 400-0000");
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));

    expect(
      screen.getByText("Completá los campos obligatorios para continuar."),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Apellido")).toHaveFocus());
    expect(screen.getByLabelText("Apellido")).toHaveAccessibleDescription("Ingresá tu apellido.");
    expect(screen.getByLabelText("Email")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Nombre")).toHaveValue("María");
    expect(screen.getByLabelText("Teléfono")).toHaveValue("3884000000");
    expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(0);
  });
});

describe("RF-03 — the single branch survives a slow configuration", () => {
  it("options arriving while the buyer types still send the pickup branch", async () => {
    const user = userEvent.setup({ delay: null });
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => (release = resolve));
    const fetchMock = renderCheckout({
      "GET /api/checkout/options": async () => {
        await slow;
        return OPTIONS;
      },
      "POST /api/checkout/orders": {
        status: 201,
        body: { orderNumber: "SOJ-000001", accessToken: GUEST_TOKEN },
      },
    });
    await user.type(await screen.findByLabelText("Nombre"), "Ana");
    release(); // the configuration lands mid-typing
    await user.type(screen.getByLabelText("Apellido"), "Paz");
    await user.type(screen.getByLabelText("Email"), "ana@example.test");
    await user.type(screen.getByLabelText("Teléfono"), "388 400-0000");
    await screen.findByRole("group", { name: "Lugar de retiro" });
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    await waitFor(() =>
      expect(requestsTo(fetchMock, "POST", "/api/checkout/orders")).toHaveLength(1),
    );
    const [, init] = requestsTo(fetchMock, "POST", "/api/checkout/orders")[0]!;
    expect(JSON.parse(String(init!.body)).delivery).toEqual({
      method: "PICKUP",
      branchId: BRANCH_ID,
    });
    expect(screen.queryByText("Completá los campos obligatorios para continuar.")).toBeNull();
  });
});

describe("RF-06 — photos in the checkout summary", () => {
  it("shows the exact variant's photo, name, color, SKU, quantity, unit price and subtotal", async () => {
    renderCheckout();
    const summary = await screen.findByRole("complementary", { name: "Tu pedido" });
    expect(within(summary).getByRole("img", { name: "Test Frame, Negro" })).toBeInTheDocument();
    expect(within(summary).getByText("SKU CIE-RUN-NEG")).toBeInTheDocument();
    expect(within(summary).getByText(/2 × \$\s?52\.000/)).toBeInTheDocument();
    expect(within(summary).getAllByText(/104\.000/).length).toBeGreaterThan(0);
  });
});

describe("RF-07 — paying an account order after the session expired", () => {
  const order = orderDto({ paymentStatus: "NOT_STARTED" });

  it("renews the session before asking for the payment", async () => {
    const calls: string[] = [];
    stubApi({
      "GET /api/auth/session": () => {
        calls.push("session");
        return { status: 200, body: { user: null, canRefresh: true } };
      },
      "POST /api/auth/refresh": () => {
        calls.push("refresh");
        return { status: 200, body: {} };
      },
      "POST /api/orders/SOJ-000123/payment": () => {
        calls.push("payment");
        return {
          status: 503,
          body: { error: { code: "PAYMENT_PROVIDER_NOT_CONFIGURED", message: "x" } },
        };
      },
    });
    renderWithProviders(<PaymentCta order={order} token={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Pagar con Mercado Pago" }));
    await waitFor(() => expect(calls).toContain("payment"));
    expect(calls.indexOf("refresh")).toBeGreaterThan(-1);
    expect(calls.indexOf("refresh")).toBeLessThan(calls.indexOf("payment"));
  });

  it("a 404 is explained as an access problem, never as «no pudimos conectar»", async () => {
    stubApi({
      "GET /api/auth/session": { status: 200, body: { user: null, canRefresh: false } },
      "POST /api/orders/SOJ-000123/payment": {
        status: 404,
        body: { error: { code: "NOT_FOUND", message: "No encontramos un pedido." } },
      },
    });
    renderWithProviders(<PaymentCta order={order} token={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Pagar con Mercado Pago" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/No pudimos confirmar que este pedido sea tuyo/);
    expect(alert).not.toHaveTextContent(/conectar/);
  });

  it("a guest (token in this tab) never touches the session", async () => {
    const fetchMock = stubApi({
      "POST /api/orders/SOJ-000123/payment": {
        status: 503,
        body: { error: { code: "PAYMENT_PROVIDER_NOT_CONFIGURED", message: "x" } },
      },
    });
    renderWithProviders(<PaymentCta order={order} token={GUEST_TOKEN} />);
    await userEvent.click(screen.getByRole("button", { name: "Pagar con Mercado Pago" }));
    await screen.findByRole("alert");
    expect(requestsTo(fetchMock, "GET", "/api/auth/session")).toHaveLength(0);
  });
});
