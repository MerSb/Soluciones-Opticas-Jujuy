import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OrderDetailView } from "../src/components/orders/OrderDetailView";
import { renderWithProviders } from "./test-utils";
import { GUEST_TOKEN, orderDto, requestsTo, stubApi } from "./order-fixtures";

// «Cancelar pedido» (docs/PEDIDOS_Y_PAGOS.md): only for pending orders,
// confirmed first, with the guest token in a header — never in the URL.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pending = () =>
  orderDto({
    status: "PENDING_PAYMENT",
    stockReservedUntil: new Date(Date.now() + 20 * 60_000).toISOString(),
  });

describe("buyer cancels a pending order", () => {
  it("asks first, then cancels with the guest token header", async () => {
    const fetchMock = stubApi({
      "POST /api/orders/SOJ-000123/cancel": {
        status: 200,
        body: { orderNumber: "SOJ-000123", status: "CANCELLED" },
      },
    });
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    renderWithProviders(<OrderDetailView order={pending()} paymentToken={GUEST_TOKEN} />);

    await userEvent.click(screen.getByRole("button", { name: "Cancelar pedido" }));
    expect(requestsTo(fetchMock, "POST", "/api/orders/SOJ-000123/cancel")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Cancelar pedido" }));
    await waitFor(() =>
      expect(requestsTo(fetchMock, "POST", "/api/orders/SOJ-000123/cancel")).toHaveLength(1),
    );
    const [url, init] = requestsTo(fetchMock, "POST", "/api/orders/SOJ-000123/cancel")[0]!;
    expect(String(url)).not.toContain(GUEST_TOKEN);
    expect((init!.headers as Record<string, string>)["X-Order-Access-Token"]).toBe(GUEST_TOKEN);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("explains a refusal while Mercado Pago processes a payment", async () => {
    stubApi({
      "POST /api/orders/SOJ-000123/cancel": {
        status: 409,
        body: { error: { code: "PAYMENT_IN_PROGRESS", message: "x" } },
      },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderWithProviders(<OrderDetailView order={pending()} paymentToken={GUEST_TOKEN} />);
    await userEvent.click(screen.getByRole("button", { name: "Cancelar pedido" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/está procesando un pago/);
  });

  it("is not offered once the order is no longer pending", () => {
    stubApi({});
    renderWithProviders(
      <OrderDetailView order={orderDto({ status: "PAID" })} paymentToken={GUEST_TOKEN} />,
    );
    expect(screen.queryByRole("button", { name: "Cancelar pedido" })).toBeNull();
  });
});
