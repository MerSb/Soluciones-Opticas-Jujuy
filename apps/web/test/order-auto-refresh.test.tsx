import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { act, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OrderPage } from "../src/pages/OrderPage";
import { PaymentReturnPage } from "../src/pages/PaymentReturnPage";
import { AccountLayout } from "../src/pages/account/AccountLayout";
import { AccountOrderDetailPage } from "../src/pages/account/AccountOrderDetailPage";
import { saveOrderAccessToken } from "../src/lib/order-access";
import {
  GUEST_TOKEN,
  TEST_USER,
  orderDto,
  requestsTo,
  resetBrowserState,
  stubApi,
  type RouteTable,
} from "./order-fixtures";

// BUG-MP-001 (sandbox, SOJ-000001): the order page kept showing «reservado»
// after the reservation expired until the buyer reloaded. These tests run
// the real pages with a fake clock and prove the page follows the server on
// its own — and only the server: the browser never decides the outcome.

const ORDER_PATH = "/api/orders/SOJ-000123";

function renderAt(path: string, routes: RouteTable, { strict = false } = {}) {
  const fetchMock = stubApi(routes);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: "/order/:orderNumber", element: <OrderPage /> },
      { path: "/order/:orderNumber/payment/:result", element: <PaymentReturnPage /> },
      {
        path: "/account",
        element: <AccountLayout />,
        children: [{ path: "orders/:orderNumber", element: <AccountOrderDetailPage /> }],
      },
    ],
    { initialEntries: [path] },
  );
  const tree = (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  const view = render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return { fetchMock, view };
}

/** Moves the fake clock, then lets TanStack's batched notifications (a
 * faked setTimeout(0) too) and React render. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
  }
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  resetBrowserState();
  saveOrderAccessToken("SOJ-000123", GUEST_TOKEN);
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
});
afterEach(() => {
  vi.useRealTimers();
  setVisibility("visible");
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BUG-MP-001 — order page follows the server without a reload", () => {
  it("SOJ-000001: the reservation expires on screen, then the server's EXPIRED replaces it", async () => {
    const deadline = new Date(Date.now() + 90_000).toISOString();
    let serverExpired = false;
    const { fetchMock } = renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: () => ({
        status: 200,
        body: serverExpired
          ? orderDto({ status: "EXPIRED", paymentStatus: "CANCELLED", stockReservedUntil: null })
          : orderDto({ stockReservedUntil: deadline }),
      }),
    });
    await advance(0);
    expect(screen.getByText("Tus productos están reservados")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pagar con Mercado Pago" })).toBeInTheDocument();

    // The local clock reaches the deadline: no payment is offered any more,
    // and nothing claims the order expired before the server says so.
    await advance(90_000);
    expect(screen.queryByRole("button", { name: "Pagar con Mercado Pago" })).toBeNull();
    expect(screen.getByText("El tiempo de reserva terminó")).toBeInTheDocument();
    expect(screen.queryByText("Reserva vencida")).toBeNull();
    expect(screen.queryByText(/actualizá la página/i)).toBeNull();

    // The server expires it (its sweep / the read) — the page shows it alone.
    serverExpired = true;
    await advance(10_000);
    expect(screen.getAllByText("Reserva vencida")[0]).toBeInTheDocument();
    expect(screen.getByText(/La reserva venció antes de completar el pago/)).toBeInTheDocument();
    expect(screen.queryByText("Tus productos están reservados")).toBeNull();

    // Terminal: it stops asking.
    const before = requestsTo(fetchMock, "GET", ORDER_PATH).length;
    await advance(30 * 60_000);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH).length).toBe(before);
    // Efficient: a 90-second wait cost a handful of reads, not one a second.
    expect(before).toBeLessThanOrEqual(8);
  });

  it("a payment approved in another tab shows up as paid", async () => {
    let paid = false;
    renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: () => ({
        status: 200,
        body: paid
          ? orderDto({ status: "PAID", paymentStatus: "APPROVED", stockReservedUntil: null })
          : orderDto(),
      }),
    });
    await advance(0);
    paid = true;
    await advance(30_000);
    expect(screen.getByRole("heading", { name: "¡Gracias por tu compra!" })).toBeInTheDocument();
  });

  it("rejected, then approved on retry: each state appears in turn", async () => {
    let state: "pending" | "rejected" | "paid" = "pending";
    renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: () => ({
        status: 200,
        body:
          state === "paid"
            ? orderDto({ status: "PAID", paymentStatus: "APPROVED", stockReservedUntil: null })
            : orderDto({ paymentStatus: state === "rejected" ? "REJECTED" : "PENDING" }),
      }),
    });
    await advance(0);
    state = "rejected";
    await advance(10_000);
    expect(
      screen.getByRole("button", { name: "Reintentar pago con Mercado Pago" }),
    ).toBeInTheDocument();
    state = "paid";
    await advance(30_000);
    expect(screen.getByRole("heading", { name: "¡Gracias por tu compra!" })).toBeInTheDocument();
  });

  it("never overlaps requests: a slow answer delays the next one", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const { fetchMock } = renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 45_000));
        inFlight -= 1;
        return { status: 200, body: orderDto({ paymentStatus: "PENDING" }) };
      },
    });
    await advance(5 * 60_000);
    window.dispatchEvent(new Event("focus"));
    await advance(60_000);
    expect(maxInFlight).toBe(1);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH).length).toBeGreaterThan(2);
  });

  it("a hidden tab asks nothing; coming back asks once, right away", async () => {
    const { fetchMock } = renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: { status: 200, body: orderDto() },
    });
    await advance(0);
    setVisibility("hidden");
    const hiddenAt = requestsTo(fetchMock, "GET", ORDER_PATH).length;
    await advance(10 * 60_000);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH).length).toBe(hiddenAt);
    setVisibility("visible");
    await advance(0);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH).length).toBe(hiddenAt + 1);
  });

  it("window focus asks again (debounced)", async () => {
    const { fetchMock } = renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: { status: 200, body: orderDto() },
    });
    await advance(5_000);
    const n = requestsTo(fetchMock, "GET", ORDER_PATH).length;
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    await advance(0);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH).length).toBe(n + 1);
  });

  it("offline: says so, keeps the order, asks again when the connection returns", async () => {
    let paid = false;
    const { fetchMock } = renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: () => ({
        status: 200,
        body: paid
          ? orderDto({ status: "PAID", paymentStatus: "APPROVED", stockReservedUntil: null })
          : orderDto(),
      }),
    });
    await advance(5_000);
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    window.dispatchEvent(new Event("offline"));
    await advance(0);
    expect(screen.getByText(/Sin conexión/)).toBeInTheDocument();
    expect(screen.getByText("Tus productos están reservados")).toBeInTheDocument();
    const n = requestsTo(fetchMock, "GET", ORDER_PATH).length;
    await advance(5 * 60_000);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH).length).toBe(n);

    paid = true;
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
    window.dispatchEvent(new Event("online"));
    await advance(0);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH).length).toBe(n + 1);
    expect(screen.getByRole("heading", { name: "¡Gracias por tu compra!" })).toBeInTheDocument();
    expect(screen.queryByText(/Sin conexión/)).toBeNull();
  });

  it("a temporary API error keeps the order on screen, backs off and recovers", async () => {
    let calls = 0;
    const { fetchMock } = renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: () => {
        calls += 1;
        if (calls === 1) return { status: 200, body: orderDto() };
        if (calls <= 3)
          return { status: 503, body: { error: { code: "UNAVAILABLE", message: "x" } } };
        return {
          status: 200,
          body: orderDto({ status: "PAID", paymentStatus: "APPROVED", stockReservedUntil: null }),
        };
      },
    });
    await advance(30_000); // 2nd read fails
    expect(screen.getByText(/No pudimos actualizar el estado del pedido/)).toBeInTheDocument();
    expect(screen.getByText("Tus productos están reservados")).toBeInTheDocument();
    await advance(9_000);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH)).toHaveLength(2); // waits 10 s
    await advance(1_500); // 3rd read fails → waits 20 s
    await advance(19_000);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH)).toHaveLength(3);
    await advance(1_500);
    expect(screen.getByRole("heading", { name: "¡Gracias por tu compra!" })).toBeInTheDocument();
    expect(screen.queryByText(/No pudimos actualizar/)).toBeNull();
  });

  it("losing access (404) stops asking", async () => {
    let calls = 0;
    const { fetchMock } = renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: () =>
        ++calls === 1
          ? { status: 200, body: orderDto() }
          : { status: 404, body: { error: { code: "NOT_FOUND", message: "x" } } },
    });
    await advance(30_000);
    await advance(30 * 60_000);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH)).toHaveLength(2);
  });

  it("leaving the page clears every timer: no request after unmount", async () => {
    const { fetchMock, view } = renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: { status: 200, body: orderDto() },
    });
    await advance(0);
    view.unmount();
    const n = requestsTo(fetchMock, "GET", ORDER_PATH).length;
    window.dispatchEvent(new Event("focus"));
    await advance(30 * 60_000);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH).length).toBe(n);
  });

  it("a payment in process past the shown deadline is not presented as expired", async () => {
    renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: {
        status: 200,
        body: orderDto({
          paymentStatus: "PENDING",
          paymentInProgress: true,
          stockReservedUntil: new Date(Date.now() - 60 * 60_000).toISOString(),
        }),
      },
    });
    await advance(0);
    expect(screen.getByText("Mercado Pago está procesando tu pago")).toBeInTheDocument();
    expect(screen.queryByText("El tiempo de reserva terminó")).toBeNull();
    expect(screen.queryByText("Reserva vencida")).toBeNull();
  });
});

describe("BUG-MP-001 — robustness", () => {
  it("StrictMode (double mount) keeps a single schedule: no duplicated reads", async () => {
    const { fetchMock } = renderAt(
      "/order/SOJ-000123",
      { [`GET ${ORDER_PATH}`]: { status: 200, body: orderDto() } },
      { strict: true },
    );
    await advance(0);
    const start = requestsTo(fetchMock, "GET", ORDER_PATH).length;
    await advance(5 * 60_000);
    // 30 s schedule (each planned after the previous answer): 9–10 reads in
    // 5 minutes — a duplicated schedule would make ~20.
    const reads = requestsTo(fetchMock, "GET", ORDER_PATH).length - start;
    expect(reads).toBeGreaterThanOrEqual(9);
    expect(reads).toBeLessThanOrEqual(10);
  });

  it("order page: a 429 waits the whole Retry-After, keeps the order and resumes", async () => {
    let calls = 0;
    const { fetchMock } = renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: () => {
        calls += 1;
        if (calls === 2) return { status: 429, headers: { "Retry-After": "120" }, body: {} };
        return { status: 200, body: orderDto() };
      },
    });
    await advance(30_000);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH)).toHaveLength(2);
    expect(screen.getByText(/Hiciste muchas consultas seguidas/)).toBeInTheDocument();
    expect(screen.getByText("Tus productos están reservados")).toBeInTheDocument();
    window.dispatchEvent(new Event("focus")); // focus does not skip the wait
    await advance(119_000);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH)).toHaveLength(2);
    await advance(1_500);
    expect(requestsTo(fetchMock, "GET", ORDER_PATH)).toHaveLength(3);
    expect(screen.queryByText(/Hiciste muchas consultas seguidas/)).toBeNull();
  });
});

describe("BUG-MP-001 — return page and late approval", () => {
  it("asks every 5 s for two minutes, then calmer (never stops while pending)", async () => {
    const { fetchMock } = renderAt("/order/SOJ-000123/payment/pending", {
      [`GET ${ORDER_PATH}`]: { status: 200, body: orderDto({ paymentStatus: "PENDING" }) },
    });
    await advance(0);
    const first = requestsTo(fetchMock, "GET", ORDER_PATH).length;
    await advance(2 * 60_000);
    const fast = requestsTo(fetchMock, "GET", ORDER_PATH).length - first;
    expect(fast).toBeGreaterThanOrEqual(22);
    expect(fast).toBeLessThanOrEqual(25);
    await advance(60_000); // 10 s while the payment is pending (until 5 min)
    const calmer = requestsTo(fetchMock, "GET", ORDER_PATH).length - first - fast;
    expect(calmer).toBeGreaterThanOrEqual(5);
    expect(calmer).toBeLessThanOrEqual(7);
  });

  it("keeps following after two minutes: a slow notification still shows up", async () => {
    let paid = false;
    renderAt("/order/SOJ-000123/payment/approved", {
      [`GET ${ORDER_PATH}`]: () => ({
        status: 200,
        body: paid
          ? orderDto({ status: "PAID", paymentStatus: "APPROVED", stockReservedUntil: null })
          : orderDto({ paymentStatus: "PENDING" }),
      }),
    });
    await advance(4 * 60_000);
    paid = true;
    await advance(30_000);
    expect(screen.getByRole("heading", { name: "¡Gracias por tu compra!" })).toBeInTheDocument();
  });

  it("an expired order whose payment is approved late becomes paid without a reload", async () => {
    let late = false;
    renderAt("/order/SOJ-000123", {
      [`GET ${ORDER_PATH}`]: () => ({
        status: 200,
        body: late
          ? orderDto({ status: "PAID", paymentStatus: "APPROVED", stockReservedUntil: null })
          : orderDto({ status: "EXPIRED", paymentStatus: "PENDING", stockReservedUntil: null }),
      }),
    });
    await advance(0);
    expect(screen.getAllByText("Reserva vencida")[0]).toBeInTheDocument();
    late = true;
    await advance(60_000);
    expect(screen.getByRole("heading", { name: "¡Gracias por tu compra!" })).toBeInTheDocument();
  });
});

describe("BUG-MP-001 — registered buyer", () => {
  it("the account order detail follows the server too", async () => {
    resetBrowserState(); // no guest token: the account endpoint
    let expired = false;
    renderAt("/account/orders/SOJ-000123", {
      "GET /api/auth/me": { status: 200, body: TEST_USER },
      "GET /api/account/orders/SOJ-000123": () => ({
        status: 200,
        body: expired
          ? orderDto({ status: "EXPIRED", paymentStatus: "NOT_STARTED", stockReservedUntil: null })
          : orderDto({ stockReservedUntil: new Date(Date.now() + 20_000).toISOString() }),
      }),
    });
    await advance(0);
    expect(screen.getByText("Tus productos están reservados")).toBeInTheDocument();
    expired = true;
    await advance(25_000);
    expect(screen.getAllByText("Reserva vencida")[0]).toBeInTheDocument();
  });
});
