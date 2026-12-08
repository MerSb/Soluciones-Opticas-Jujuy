import { useRef, useState } from "react";
import type { PublicOrderDto } from "@soluciones-opticas/shared";
import { ApiClientError } from "../../services/api-client";
import { useInitiatePaymentMutation } from "../../services/queries/orders";
import { ensureFreshSession } from "../../services/queries/auth";
import { useQueryClient } from "@tanstack/react-query";
import { externalNavigation, isTrustedCheckoutUrl } from "../../lib/external-navigation";
import { OrderIcon } from "./OrderIcons";
import { OnlineOrdersPausedNotice } from "../checkout/OnlineOrdersPausedNotice";

// "Pagar con Mercado Pago" (Payments V1 — D1): asks our API to start the
// payment and sends the buyer to Mercado Pago's Checkout Pro. Nothing
// about the payment is decided here — no amount is sent, and coming back
// never marks the order paid (the API learns that from Mercado Pago).

const COPY_BY_CODE: Record<string, string> = {
  ORDER_EXPIRED: "La reserva de este pedido venció, así que ya no se puede pagar.",
  ORDER_ALREADY_PAID: "Este pedido ya tiene un pago registrado.",
  ORDER_CANCELLED: "Este pedido fue cancelado.",
  PAYMENT_ALREADY_SUBMITTED: "Ya recibimos un pago para este pedido y lo estamos verificando.",
  PAYMENT_PROVIDER_NOT_CONFIGURED:
    "El pago online todavía no está disponible. Escribinos por WhatsApp para coordinar el pago; tu pedido sigue reservado.",
  // 404: the API could not tie this browser to the order — an expired
  // session sends no cookie, so it looked like a guest without the token.
  // Never presented as a connection problem (RF-07).
  NOT_FOUND:
    "No pudimos confirmar que este pedido sea tuyo. Si lo hiciste con tu cuenta, ingresá de nuevo; si fue sin cuenta, abrilo desde el mismo navegador donde lo creaste.",
  RATE_LIMITED: "Hiciste muchos intentos seguidos. Esperá unos minutos y volvé a intentar.",
};
const FALLBACK =
  "No pudimos conectar con Mercado Pago. Tu pedido sigue reservado: intentá de nuevo en unos segundos.";

export function canStartPayment(order: PublicOrderDto, now = Date.now()): boolean {
  return (
    order.status === "PENDING_PAYMENT" &&
    // Never a second payment while Mercado Pago is processing one.
    !order.paymentInProgress &&
    order.stockReservedUntil !== null &&
    Date.parse(order.stockReservedUntil) > now
  );
}

export function PaymentCta({
  order,
  token,
  label = "Pagar con Mercado Pago",
}: {
  order: PublicOrderDto;
  token: string | null;
  /** «Reintentar pago» after a rejection: same order, a new attempt. */
  label?: string;
}) {
  const pay = useInitiatePaymentMutation(order.orderNumber, token);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  // RF-18: 503 ONLINE_ORDERS_PAUSED is not a failed payment: the order stays
  // as it is and the shop is asked by WhatsApp.
  const [paused, setPaused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const inFlight = useRef(false);
  // 409 PAYMENT_ALREADY_SUBMITTED is good news, not an error: Mercado Pago
  // already has a payment (the API applied it while answering). The button
  // goes away and the page shows the order's real state on its next read.
  const [submitted, setSubmitted] = useState(false);

  if (!canStartPayment(order)) return null;
  if (submitted) {
    return (
      <div
        role="status"
        className="flex items-start gap-2 rounded-lg border border-primary/40 bg-primary/10 p-3 text-sm text-text"
      >
        <OrderIcon name="clock" className="mt-0.5 h-5 w-5 text-primary" />
        <p>
          <span className="font-semibold">Ya recibimos un pago para este pedido.</span> Lo estamos
          verificando con Mercado Pago; no hace falta pagar de nuevo. Esta página se actualiza sola.
        </p>
      </div>
    );
  }

  async function handleClick() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setPaused(false);
    // An account order (no guest token): renew an expired session first,
    // or the request would arrive as an anonymous visitor (RF-07).
    if (!token) await ensureFreshSession(queryClient);
    pay.mutate(undefined, {
      onSuccess: ({ checkoutUrl }) => {
        if (!isTrustedCheckoutUrl(checkoutUrl)) {
          inFlight.current = false;
          setError(FALLBACK);
          return;
        }
        setLeaving(true);
        externalNavigation.assign(checkoutUrl);
      },
      onError: (caught) => {
        inFlight.current = false;
        if (caught instanceof ApiClientError && caught.code === "ONLINE_ORDERS_PAUSED") {
          setPaused(true);
          return;
        }
        if (caught instanceof ApiClientError && caught.code === "PAYMENT_ALREADY_SUBMITTED") {
          setSubmitted(true);
          return;
        }
        setError(
          caught instanceof ApiClientError ? (COPY_BY_CODE[caught.code] ?? FALLBACK) : FALLBACK,
        );
      },
    });
  }

  const busy = pay.isPending || leaving;
  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={busy}
        aria-disabled={busy}
        aria-busy={busy}
        className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-primary px-6 py-3 text-base font-bold text-surface shadow-[var(--shadow-elevated)] transition hover:bg-primary-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-wait disabled:opacity-70"
      >
        {busy ? (
          <span
            aria-hidden="true"
            className="h-4 w-4 rounded-full border-2 border-surface/40 border-t-surface motion-safe:animate-spin"
          />
        ) : (
          <OrderIcon name="lock" className="h-5 w-5" />
        )}
        {busy ? "Conectando con Mercado Pago…" : label}
      </button>
      {paused && (
        <OnlineOrdersPausedNotice
          order
          message={`Hola, quisiera pagar mi pedido ${order.orderNumber} y las compras online están pausadas.`}
        />
      )}
      <div aria-live="assertive">
        {error && (
          <p
            role="alert"
            className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
