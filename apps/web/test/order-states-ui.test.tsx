import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { renderWithProviders } from "./test-utils";
import { GUEST_TOKEN, TEST_USER, orderDto, stubApi } from "./order-fixtures";

// RF-11: every state has its own color, icon and text; the actions shown
// are only the ones the order allows; progress only shows states the API
// can confirm; success only for PAID.

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { OrderDetailView } = await import("../src/components/orders/OrderDetailView");

afterEach(() => vi.unstubAllGlobals());

const progress = () => screen.getByRole("region", { name: "Estado de tu compra" });
const pay = () => screen.queryByRole("button", { name: /Pagar con Mercado Pago|Reintentar pago/ });
const cancel = () => screen.queryByRole("button", { name: "Cancelar pedido" });

describe("order states", () => {
  it("PAID: thanks, total paid, photo of the exact variant; progress shows «preparing» only when the backend reports it", () => {
    stubApi({});
    renderWithProviders(
      <OrderDetailView
        order={orderDto({
          status: "PAID",
          paymentStatus: "APPROVED",
          stockReservedUntil: null,
          items: [{ ...orderDto().items[0]!, photoPublicId: "soluciones-opticas/p/v/a" }],
        })}
        paymentToken={GUEST_TOKEN}
      />,
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "¡Gracias por tu compra!" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Total abonado")).toBeInTheDocument();
    expect(screen.getByText("Total pagado")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Test Frame, Negro" })).toBeInTheDocument();
    expect(within(progress()).getByText(/Pedido creado/)).toHaveTextContent("completado");
    expect(within(progress()).getByText(/Pago confirmado/)).toHaveTextContent("completado");
    expect(within(progress()).getByText(/Retirado/)).toHaveTextContent("en curso");
    expect(within(progress()).queryByText(/Preparando|Listo para retirar/)).toBeNull();
    expect(pay()).toBeNull();
    expect(cancel()).toBeNull();
    expect(screen.getByRole("link", { name: "Seguir comprando" })).toBeInTheDocument();
    // Guest: no account to list orders in.
    expect(screen.queryByRole("link", { name: "Ver mis pedidos" })).toBeNull();
  });

  it.each([
    ["PREPARING", "PICKUP", "Estamos preparando tu pedido"],
    ["READY", "PICKUP", "Tu pedido está listo para retirar"],
    ["READY", "DELIVERY", "Tu pedido está listo para despachar"],
    ["DELIVERED", "PICKUP", "Entregado"],
  ] as const)("shows %s (%s) only because the backend says so", (stage, method, text) => {
    stubApi({});
    const base = orderDto();
    renderWithProviders(
      <OrderDetailView
        order={orderDto({
          status: "PAID",
          paymentStatus: "APPROVED",
          stockReservedUntil: null,
          fulfillmentStage: stage,
          fulfilledAt: stage === "DELIVERED" ? "2026-11-27T15:00:00.000Z" : null,
          delivery:
            method === "PICKUP"
              ? base.delivery
              : {
                  method: "DELIVERY",
                  address: {
                    recipientName: "Test Buyer",
                    streetName: "Calle",
                    streetNumber: "1",
                    floor: null,
                    apartment: null,
                    city: "Ciudad",
                    provinceCode: "Y",
                    postalCode: "4600",
                    references: null,
                  },
                },
        })}
        paymentToken={GUEST_TOKEN}
      />,
    );
    expect(within(progress()).getByText(new RegExp(text))).toBeInTheDocument();
  });

  it("an absent fulfillmentStage (older API) shows no preparation text", () => {
    stubApi({});
    const order = orderDto({ status: "PAID", paymentStatus: "APPROVED", stockReservedUntil: null });
    delete (order as { fulfillmentStage?: unknown }).fulfillmentStage;
    renderWithProviders(<OrderDetailView order={order} paymentToken={GUEST_TOKEN} />);
    expect(within(progress()).queryByText(/Estamos preparando|Tu pedido está listo/)).toBeNull();
  });

  it("delivered: the handover step shows as completed", () => {
    stubApi({});
    renderWithProviders(
      <OrderDetailView
        order={orderDto({
          status: "PAID",
          paymentStatus: "APPROVED",
          stockReservedUntil: null,
          fulfilledAt: "2026-11-27T15:00:00.000Z",
        })}
      />,
    );
    expect(within(progress()).getByText(/Retirado/)).toHaveTextContent("completado");
  });

  it("payment in progress: amber, no new payment and no cancellation, a way to check", () => {
    stubApi({});
    renderWithProviders(
      <OrderDetailView
        order={orderDto({ paymentStatus: "PENDING", paymentInProgress: true })}
        paymentToken={GUEST_TOKEN}
        onRefresh={() => undefined}
      />,
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Estamos verificando tu pago" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Pago pendiente", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("Mercado Pago está procesando tu pago")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Consultar estado del pago" })).toBeInTheDocument();
    expect(pay()).toBeNull();
    expect(cancel()).toBeNull();
  });

  it("rejected: red, retry on the SAME order, cancellation allowed", () => {
    stubApi({});
    renderWithProviders(
      <OrderDetailView
        order={orderDto({ paymentStatus: "REJECTED" })}
        paymentToken={GUEST_TOKEN}
      />,
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "El pago no se aprobó" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Pago rechazado", { selector: "span" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reintentar pago con Mercado Pago" }),
    ).toBeInTheDocument();
    expect(cancel()).toBeInTheDocument();
  });

  const REJECTION_NOTICE =
    "Mercado Pago rechazó el pago. Tus productos siguen reservados: podés intentarlo de nuevo con otra tarjeta o medio de pago.";

  it("rejected: shows the red notice next to the retry button", () => {
    stubApi({});
    renderWithProviders(
      <OrderDetailView
        order={orderDto({ paymentStatus: "REJECTED" })}
        paymentToken={GUEST_TOKEN}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(REJECTION_NOTICE);
  });

  it.each([false, true])(
    "waiting_retry (PENDING + paymentRetryAfterRejection), awaiting result = %s: red notice, retry button, not «verificando»",
    (awaiting) => {
      stubApi({});
      renderWithProviders(
        <OrderDetailView
          order={orderDto({ paymentStatus: "PENDING", paymentRetryAfterRejection: true })}
          paymentToken={GUEST_TOKEN}
          onRefresh={() => undefined}
          awaitingPaymentResult={awaiting}
        />,
      );
      expect(screen.getByRole("alert")).toHaveTextContent(REJECTION_NOTICE);
      expect(
        screen.getByRole("button", { name: "Reintentar pago con Mercado Pago" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", { level: 1, name: "El pago no se aprobó" }),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Estamos verificando tu pago/)).toBeNull();
      expect(screen.queryByText("Pago pendiente")).toBeNull();
      expect(screen.getByText("Pago rechazado", { selector: "span" })).toBeInTheDocument();
    },
  );

  it("paymentInProgress never shows a pay button, even with the retry flag", () => {
    stubApi({});
    renderWithProviders(
      <OrderDetailView
        order={orderDto({
          paymentStatus: "PENDING",
          paymentInProgress: true,
          paymentRetryAfterRejection: true,
        })}
        paymentToken={GUEST_TOKEN}
      />,
    );
    expect(pay()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("RF-20: cancelled in Mercado Pago, on the return page: not «verificando», payment can be retried", () => {
    stubApi({});
    renderWithProviders(
      <OrderDetailView
        order={orderDto({ paymentStatus: "CANCELLED" })}
        paymentToken={GUEST_TOKEN}
        onRefresh={() => undefined}
        awaitingPaymentResult
      />,
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "El pago no se completó" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Estamos verificando tu pago")).toBeNull();
    expect(screen.getByText("Pago no completado", { selector: "span" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: /Pagar con Mercado Pago|Reintentar pago con Mercado Pago/,
      }),
    ).toBeInTheDocument();
    expect(cancel()).toBeInTheDocument();
  });

  it("reserved: cyan, «Completá tu compra» with the total and the reservation deadline", () => {
    stubApi({});
    renderWithProviders(<OrderDetailView order={orderDto()} paymentToken={GUEST_TOKEN} />);
    const panel = screen.getByRole("region", { name: "Completá tu compra" });
    expect(within(panel).getByText("Total a pagar")).toBeInTheDocument();
    expect(within(panel).getByText("Tus productos están reservados")).toBeInTheDocument();
    expect(within(panel).getByText(/quedan \d+ min/)).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Pagar con Mercado Pago" }),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/Pago procesado por Mercado Pago/)).toBeInTheDocument();
    expect(cancel()).toBeInTheDocument();
  });

  it("cancelled: gray, closed progress, nothing to pay", () => {
    stubApi({});
    renderWithProviders(
      <OrderDetailView order={orderDto({ status: "CANCELLED", stockReservedUntil: null })} />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Pedido cancelado" })).toBeInTheDocument();
    expect(within(progress()).getByText(/Pedido cancelado/)).toHaveTextContent("no completado");
    expect(pay()).toBeNull();
    expect(screen.getByRole("link", { name: "Volver al catálogo" })).toBeInTheDocument();
  });

  it("signed in: «Ver mis pedidos»", async () => {
    stubApi({ "GET /api/auth/me": { status: 200, body: TEST_USER } });
    renderWithProviders(
      <OrderDetailView order={orderDto({ status: "PAID", paymentStatus: "APPROVED" })} />,
    );
    expect(await screen.findByRole("link", { name: "Ver mis pedidos" })).toHaveAttribute(
      "href",
      "/account/orders",
    );
  });
});
