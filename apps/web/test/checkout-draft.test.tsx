import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  CHECKOUT_DRAFT_STORAGE_KEY,
  DRAFT_TTL_MS,
  loadCheckoutDraft,
  resetCheckoutDraftForTests,
  saveCheckoutDraft,
} from "../src/lib/checkout-draft";
import { EMPTY_CHECKOUT_FORM } from "../src/lib/checkout-form";
import {
  GUEST_TOKEN,
  TEST_USER,
  cartLine,
  defaultQuote,
  requestsTo,
  resetBrowserState,
  seedCart,
  stubApi,
  type RouteTable,
} from "./order-fixtures";

// RF-15: what the buyer typed survives editing the cart, «Atrás», and (minus
// the tax id) a reload; it belongs to one buyer, expires, and is cleared
// once the order exists, on logout, or when the buyer asks.

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { CheckoutPage } = await import("../src/pages/CheckoutPage");
const { CartPage } = await import("../src/pages/CartPage");
const { useLogoutMutation } = await import("../src/services/queries/auth");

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
const LINE = cartLine({ variantId: "11111111-1111-4111-8111-111111111111", unitPrice: 52000 });

function renderShop(routes: RouteTable = {}, start = "/checkout") {
  const fetchMock = stubApi({ "GET /api/checkout/options": OPTIONS, ...routes });
  const router = createMemoryRouter(
    [
      { path: "/checkout", element: <CheckoutPage /> },
      { path: "/cart", element: <CartPage /> },
      { path: "/products", element: <p>Catálogo</p> },
      { path: "/order/:orderNumber", element: <p>Pedido creado</p> },
    ],
    { initialEntries: [start] },
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { fetchMock, router };
}

async function fillGuest(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Nombre"), "Ana");
  await user.type(screen.getByLabelText("Apellido"), "Paz");
  await user.type(screen.getByLabelText("Email"), "ana@example.test");
  await user.type(screen.getByLabelText("Teléfono"), "388 400-0000");
}

beforeEach(() => {
  resetBrowserState();
  seedCart([LINE]);
});
afterEach(() => vi.unstubAllGlobals());

describe("RF-15 — the form survives editing the cart", () => {
  it("cart → change quantity → back: data kept, notice shown, total updated", async () => {
    const user = userEvent.setup({ delay: null });
    const { router } = renderShop({
      "POST /api/checkout/quote": (init) => ({
        status: 200,
        body: defaultQuote(JSON.parse(String(init!.body)).items, "MERCADOPAGO", 52000),
      }),
    });
    await fillGuest(user);
    await user.click(screen.getByRole("checkbox", { name: "Necesito factura con mis datos" }));
    await user.selectOptions(screen.getByLabelText("Condición frente al IVA"), "1");
    // No notice on a first visit.
    expect(screen.queryByText(/Actualizamos tu carrito/)).toBeNull();

    await user.click(screen.getByRole("link", { name: "Editar carrito" }));
    await user.selectOptions(await screen.findByLabelText("Cantidad"), "3");
    await act(() => router.navigate("/checkout"));

    expect(await screen.findByLabelText("Nombre")).toHaveValue("Ana");
    expect(screen.getByLabelText("Apellido")).toHaveValue("Paz");
    expect(screen.getByLabelText("Email")).toHaveValue("ana@example.test");
    expect(screen.getByLabelText("Teléfono")).toHaveValue("3884000000");
    expect(screen.getByRole("checkbox", { name: "Necesito factura con mis datos" })).toBeChecked();
    expect(screen.getByLabelText("Condición frente al IVA")).toHaveValue("1");
    expect(
      screen.getByText("Actualizamos tu carrito. Conservamos los datos que ya completaste."),
    ).toBeInTheDocument();
    const summary = screen.getByRole("complementary", { name: "Tu pedido" });
    await waitFor(() => expect(within(summary).getAllByText(/156\.000/).length).toBeGreaterThan(0));
  });

  it("«Atrás» to the catalog and back keeps everything, without a notice if the cart did not change", async () => {
    const user = userEvent.setup({ delay: null });
    const { router } = renderShop({}, "/products");
    await act(() => router.navigate("/checkout"));
    await fillGuest(user);
    await act(() => router.navigate(-1)); // Atrás
    expect(await screen.findByText("Catálogo")).toBeInTheDocument();
    await act(() => router.navigate(1)); // Adelante
    expect(await screen.findByLabelText("Nombre")).toHaveValue("Ana");
    expect(screen.queryByText(/Actualizamos tu carrito/)).toBeNull();
  });

  it("a reload keeps the data except the tax id, which is asked again — and nothing goes to localStorage", async () => {
    const user = userEvent.setup({ delay: null });
    renderShop();
    await fillGuest(user);
    await user.click(screen.getByRole("checkbox", { name: "Necesito factura con mis datos" }));
    await user.type(screen.getByLabelText("Nombre completo"), "Ana Paz");
    await user.type(screen.getByLabelText("DNI o CUIL"), "30123456");

    const stored = window.sessionStorage.getItem(CHECKOUT_DRAFT_STORAGE_KEY) ?? "";
    expect(stored).toContain("Ana");
    expect(stored).not.toContain("30123456");
    expect(JSON.stringify({ ...window.localStorage })).not.toMatch(/Ana|30123456|ana@example/);

    // Reload: the page's memory is gone, this tab's sessionStorage stays.
    document.body.innerHTML = "";
    resetCheckoutDraftForTests();
    renderShop();
    expect(await screen.findByLabelText("Nombre")).toHaveValue("Ana");
    expect(screen.getByLabelText("Nombre completo")).toHaveValue("Ana Paz");
    const taxId = screen.getByLabelText("DNI o CUIL");
    expect(taxId).toHaveValue("");
    expect(taxId).toHaveAccessibleDescription(/no guardamos este dato al recargar/);
  });

  it("the order exists → the draft is gone", async () => {
    const user = userEvent.setup({ delay: null });
    renderShop({
      "POST /api/checkout/orders": {
        status: 201,
        body: { orderNumber: "SOJ-000001", accessToken: GUEST_TOKEN },
      },
    });
    await fillGuest(user);
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    expect(await screen.findByText("Pedido creado")).toBeInTheDocument();
    expect(window.sessionStorage.getItem(CHECKOUT_DRAFT_STORAGE_KEY)).toBeNull();
    expect(loadCheckoutDraft("guest")).toBeNull();
  });

  it("an error keeps the draft; OUT_OF_STOCK marks the exact line in the summary and in the cart", async () => {
    const user = userEvent.setup({ delay: null });
    const { router } = renderShop({
      "POST /api/checkout/orders": {
        status: 409,
        body: {
          error: {
            code: "OUT_OF_STOCK",
            message: "No hay stock.",
            details: { variantId: LINE.variantId },
          },
        },
      },
    });
    await fillGuest(user);
    await user.click(screen.getByRole("button", { name: "Confirmar pedido" }));
    const summary = screen.getByRole("complementary", { name: "Tu pedido" });
    expect(
      await within(summary).findByText(/No hay stock suficiente de esta variante/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Nombre")).toHaveValue("Ana");

    await user.click(within(summary).getByRole("link", { name: "Corregilo en el carrito" }));
    expect(await screen.findByText(/No hay stock suficiente de esta variante/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Quitar/ }));
    seedCart([
      cartLine({
        variantId: "22222222-2222-4222-8222-222222222222",
        productSlug: "otro",
        productName: "Otro",
      }),
    ]);
    await act(() => router.navigate("/checkout"));
    expect(await screen.findByLabelText("Nombre")).toHaveValue("Ana");
    expect(screen.queryByText(/No hay stock suficiente/)).toBeNull();
  });

  it("«Borrar los datos del formulario» empties the form and the draft", async () => {
    const user = userEvent.setup({ delay: null });
    renderShop();
    await fillGuest(user);
    await user.click(screen.getByRole("button", { name: "Borrar los datos del formulario" }));
    expect(screen.getByLabelText("Nombre")).toHaveValue("");
    expect(screen.getByText("Borramos los datos que habías completado.")).toBeInTheDocument();
    expect(loadCheckoutDraft("guest")?.values.firstName ?? "").toBe("");
  });
});

describe("RF-15 — one buyer, one draft", () => {
  const account = { ...TEST_USER, id: "u1" };

  it("the profile fills only empty fields, once: what the buyer changed or cleared stays", async () => {
    const user = userEvent.setup({ delay: null });
    const { router } = renderShop({
      "GET /api/auth/session": { status: 200, body: { user: account, canRefresh: false } },
    });
    const phone = await screen.findByLabelText("Teléfono");
    await waitFor(() => expect(screen.getByLabelText("Nombre")).toHaveValue("Cuenta"));
    await user.clear(phone);
    await user.clear(screen.getByLabelText("Nombre"));
    await user.type(screen.getByLabelText("Nombre"), "Otro nombre");
    await user.click(screen.getByRole("link", { name: "Editar carrito" }));
    await act(() => router.navigate("/checkout"));
    expect(await screen.findByLabelText("Nombre")).toHaveValue("Otro nombre");
    expect(screen.getByLabelText("Teléfono")).toHaveValue("");
  });

  it("another account never sees the draft; a guest draft continues into the account", () => {
    saveCheckoutDraft({
      owner: "account-a",
      values: { ...EMPTY_CHECKOUT_FORM, firstName: "A" },
      prefilled: true,
      cartSignature: null,
    });
    expect(loadCheckoutDraft("account-b")).toBeNull();
    expect(window.sessionStorage.getItem(CHECKOUT_DRAFT_STORAGE_KEY)).toBeNull();

    saveCheckoutDraft({
      owner: "guest",
      values: { ...EMPTY_CHECKOUT_FORM, firstName: "G" },
      prefilled: false,
      cartSignature: null,
    });
    expect(loadCheckoutDraft("account-b")?.values.firstName).toBe("G");
    expect(loadCheckoutDraft("guest")).toBeNull(); // now account-b's
  });

  it("expires two hours after its last change", () => {
    const now = Date.now();
    saveCheckoutDraft(
      {
        owner: "guest",
        values: { ...EMPTY_CHECKOUT_FORM, firstName: "Ana" },
        prefilled: false,
        cartSignature: null,
      },
      now,
    );
    expect(loadCheckoutDraft("guest", now + DRAFT_TTL_MS - 1000)?.values.firstName).toBe("Ana");
    expect(loadCheckoutDraft("guest", now + DRAFT_TTL_MS + 1000)).toBeNull();
    expect(window.sessionStorage.getItem(CHECKOUT_DRAFT_STORAGE_KEY)).toBeNull();
  });

  it("logging out removes the draft for the next buyer on this device", async () => {
    const fetchMock = stubApi({ "POST /api/auth/logout": { status: 204 } });
    saveCheckoutDraft({
      owner: "u1",
      values: { ...EMPTY_CHECKOUT_FORM, firstName: "Cuenta" },
      prefilled: true,
      cartSignature: null,
    });
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useLogoutMutation(), { wrapper });
    await act(() => result.current.mutateAsync());
    expect(requestsTo(fetchMock, "POST", "/api/auth/logout")).toHaveLength(1);
    expect(window.sessionStorage.getItem(CHECKOUT_DRAFT_STORAGE_KEY)).toBeNull();
    expect(loadCheckoutDraft("guest")).toBeNull();
  });
});
