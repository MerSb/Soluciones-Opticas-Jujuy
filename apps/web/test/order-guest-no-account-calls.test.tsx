import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OrderPage } from "../src/pages/OrderPage";
import { PaymentReturnPage } from "../src/pages/PaymentReturnPage";
import { saveOrderAccessToken } from "../src/lib/order-access";
import { authMeQueryKey } from "../src/services/queries/auth";
import {
  GUEST_TOKEN,
  TEST_USER,
  orderDto,
  resetBrowserState,
  stubApi,
  type RouteTable,
} from "./order-fixtures";

// A guest who follows an order with its token never asks the account API
// (that would be a 401 in the console) and never triggers a session refresh.

function renderAt(path: string, routes: RouteTable, seedUser = false) {
  const fetchMock = stubApi({
    "GET /api/auth/session": { status: 200, body: { user: null, canRefresh: true } },
    "POST /api/auth/refresh": { status: 401, body: { error: { code: "UNAUTHENTICATED" } } },
    ...routes,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (seedUser) queryClient.setQueryData(authMeQueryKey, TEST_USER);
  const router = createMemoryRouter(
    [
      { path: "/order/:orderNumber", element: <OrderPage /> },
      { path: "/order/:orderNumber/payment/:result", element: <PaymentReturnPage /> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return fetchMock;
}

const paths = (fetchMock: ReturnType<typeof stubApi>) =>
  fetchMock.mock.calls.map(([input, init]) => {
    const url = new URL(input);
    return `${(init?.method ?? "GET").toUpperCase()} ${url.pathname}`;
  });

beforeEach(() => resetBrowserState());
afterEach(() => vi.unstubAllGlobals());

describe("guest following an order", () => {
  for (const [label, path, ready, seeded] of [
    ["order page", "/order/SOJ-000123", "Tu pedido está reservado", false],
    ["order page (stale cached user)", "/order/SOJ-000123", "Tu pedido está reservado", true],
    ["payment return page", "/order/SOJ-000123/payment/success", null, false],
    ["payment return page (stale cached user)", "/order/SOJ-000123/payment/success", null, true],
  ] as const) {
    it(`${label}: only the guest endpoint is requested`, async () => {
      saveOrderAccessToken("SOJ-000123", GUEST_TOKEN);
      const fetchMock = renderAt(
        path,
        { "GET /api/orders/SOJ-000123": { status: 200, body: orderDto() } },
        seeded,
      );
      if (ready) await screen.findByRole("heading", { name: ready });
      else await vi.waitFor(() => expect(paths(fetchMock)).toContain("GET /api/orders/SOJ-000123"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      const made = paths(fetchMock);
      expect(made).toContain("GET /api/orders/SOJ-000123");
      expect(made.filter((p) => p.includes("/api/account"))).toEqual([]);
      expect(made.filter((p) => p.includes("/api/auth"))).toEqual([]);
    });
  }

  it("without a token and without a session it asks for nothing of the account", async () => {
    const fetchMock = renderAt("/order/SOJ-000123", {});
    await screen.findByText(/No podemos mostrar este pedido/);
    const made = paths(fetchMock);
    expect(made.filter((p) => p.includes("/api/account"))).toEqual([]);
  });

  it("a registered buyer (no token) still reads the account order", async () => {
    const fetchMock = renderAt("/order/SOJ-000123", {
      "GET /api/auth/session": { status: 200, body: { user: TEST_USER, canRefresh: true } },
      "GET /api/account/orders/SOJ-000123": { status: 200, body: orderDto() },
    });
    await screen.findByRole("heading", { name: "Tu pedido está reservado" });
    expect(paths(fetchMock)).toContain("GET /api/account/orders/SOJ-000123");
  });
});
