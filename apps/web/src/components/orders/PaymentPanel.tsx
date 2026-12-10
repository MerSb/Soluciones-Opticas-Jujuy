import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { PublicOrderDto } from "@soluciones-opticas/shared";
import { formatPrice } from "../../lib/format-price";
import { formatOrderDateTime } from "../../lib/format-date";
import { CancelOrderButton } from "./CancelOrderButton";
import { OrderIcon } from "./OrderIcons";
import { PaymentCta, canStartPayment } from "./PaymentCta";
import { reservationDeadlinePassed } from "../../lib/order-refresh-policy";

// «Completá tu compra» (RF-11): the one place where a pending order is paid.
// Mercado Pago is identified by name only — no logo, promotion, installment
// or payment-method claim is made here (none is approved; the official
// brand asset is a pending item). The amount shown is the order's frozen
// total from the API; the browser never sends it.

function minutesLeft(until: string, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(until) - now) / 60_000));
}

/** One clock for the whole panel, so the countdown, the pay button and the
 * «confirming» note always agree. Ticks every 15 s and exactly at the
 * deadline (BUG-MP-001). */
function usePanelClock(until: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    if (!until) return;
    const left = Date.parse(until) - Date.now();
    if (!(left > 0)) return;
    // setTimeout caps at ~24.8 days; a reservation is minutes.
    const id = window.setTimeout(() => setNow(Date.now()), Math.min(left + 50, 2 ** 31 - 1));
    return () => window.clearTimeout(id);
  }, [until]);
  return now;
}

function ReservationNotice({ until, now }: { until: string; now: number }) {
  const left = minutesLeft(until, now);
  if (left === 0) {
    // The clock says it is over, the server has not confirmed it yet: the
    // page is asking (useOrderAutoRefresh); nothing is claimed meanwhile.
    return (
      <div
        role="status"
        className="flex items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3"
      >
        <OrderIcon name="clock" className="mt-0.5 h-5 w-5 text-warning" />
        <div className="text-sm">
          <p className="font-semibold text-text">El tiempo de reserva terminó</p>
          <p className="text-text-muted">
            Estamos confirmando el estado de tu pedido. Esta página se actualiza sola.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-3 rounded-lg border border-primary/40 bg-primary/10 p-3">
      <OrderIcon name="clock" className="mt-0.5 h-5 w-5 text-primary" />
      <div className="text-sm">
        <p className="font-semibold text-text">Tus productos están reservados</p>
        <p className="text-text-muted">
          Hasta el{" "}
          <time dateTime={until} className="font-semibold text-text">
            {formatOrderDateTime(until)}
          </time>
          {left > 1
            ? ` · quedan ${left} min`
            : Date.parse(until) - now < 60_000
              ? " · queda menos de 1 min"
              : " · queda 1 min"}
          .
        </p>
      </div>
    </div>
  );
}

export function PaymentPanel({
  order,
  token,
  onRefresh,
  refreshing = false,
  retryLink = false,
}: {
  order: PublicOrderDto;
  token: string | null;
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Back from Mercado Pago without a result yet: a way to the order page
   * in case the buyer did not finish paying. */
  retryLink?: boolean;
}) {
  const now = usePanelClock(order.status === "PENDING_PAYMENT" ? order.stockReservedUntil : null);
  if (order.status !== "PENDING_PAYMENT") return null;
  const rejected = order.paymentStatus === "REJECTED" || order.paymentRetryAfterRejection;

  // RF-14.3: a bank-transfer order is never paid through Mercado Pago.
  if (order.paymentMethod === "BANK_TRANSFER") {
    return (
      <section
        aria-labelledby="order-next-step"
        className="rounded-xl border border-primary/40 bg-surface-muted p-5 shadow-[var(--shadow-elevated)] sm:p-6"
      >
        <h2 id="order-next-step" className="font-display text-xl font-bold text-text">
          Pendiente de acreditación
        </h2>
        <div className="mt-4 space-y-4">
          {order.stockReservedUntil && (
            <ReservationNotice until={order.stockReservedUntil} now={now} />
          )}
          <div className="flex items-baseline justify-between gap-4 border-b border-border pb-4">
            <span className="text-sm text-text-muted">Total a transferir</span>
            <span className="font-display text-3xl font-bold text-text">
              {formatPrice(order.grandTotal)}
            </span>
          </div>
          <p className="text-sm text-text">
            Tenés que transferir y esperar la acreditación; te contactamos con los datos. Tu pedido
            se confirma cuando vemos el dinero acreditado.
          </p>
          <div className="flex justify-center border-t border-border pt-3">
            <CancelOrderButton order={order} token={token} />
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-labelledby="order-next-step"
      className="rounded-xl border border-primary/40 bg-surface-muted p-5 shadow-[var(--shadow-elevated)] sm:p-6"
    >
      <h2 id="order-next-step" className="font-display text-xl font-bold text-text">
        Completá tu compra
      </h2>

      <div className="mt-4 space-y-4">
        {order.stockReservedUntil && !order.paymentInProgress && (
          <ReservationNotice until={order.stockReservedUntil} now={now} />
        )}

        <div className="flex items-baseline justify-between gap-4 border-b border-border pb-4">
          <span className="text-sm text-text-muted">Total a pagar</span>
          <span className="font-display text-3xl font-bold text-text">
            {formatPrice(order.grandTotal)}
          </span>
        </div>

        {order.paymentInProgress ? (
          <div className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm">
            <p className="flex items-center gap-2 font-semibold text-warning">
              <OrderIcon name="clock" className="h-5 w-5" />
              Mercado Pago está procesando tu pago
            </p>
            <p className="mt-1 text-text">
              No hace falta pagar de nuevo. Te mostramos el resultado apenas Mercado Pago nos lo
              confirme; puede demorar unos minutos.
            </p>
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="mt-3 rounded-md border border-border bg-surface-muted px-4 py-2 font-semibold text-text hover:border-primary hover:text-primary disabled:opacity-60"
              >
                {refreshing ? "Consultando…" : "Consultar estado del pago"}
              </button>
            )}
            {retryLink && (
              <p className="mt-3 text-text-muted">
                ¿No llegaste a completar el pago?{" "}
                <Link
                  to={`/order/${encodeURIComponent(order.orderNumber)}`}
                  className="font-semibold text-primary underline"
                >
                  Ver el pedido para intentarlo
                </Link>
              </p>
            )}
          </div>
        ) : (
          <>
            {rejected && (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger"
              >
                <OrderIcon name="x" className="mt-0.5 h-5 w-5 shrink-0" />
                <span>
                  Mercado Pago rechazó el pago. Tus productos siguen reservados: podés intentarlo de
                  nuevo con otra tarjeta o medio de pago.
                </span>
              </p>
            )}
            <div className="flex items-center gap-3 rounded-lg border border-border bg-surface p-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                <OrderIcon name="card" className="h-5 w-5" />
              </span>
              <div className="text-sm">
                <p className="font-semibold text-text">Mercado Pago</p>
                <p className="text-text-muted">
                  Vas a completar el pago en el sitio de Mercado Pago y después volvés acá.
                </p>
              </div>
            </div>
            {canStartPayment(order, now) ? (
              <PaymentCta
                order={order}
                token={token}
                label={rejected ? "Reintentar pago con Mercado Pago" : "Pagar con Mercado Pago"}
              />
            ) : reservationDeadlinePassed(order, now) ? null : (
              <p className="text-sm text-text-muted">
                Por ahora no se puede iniciar el pago. Si tenés dudas, escribinos con tu número de
                pedido.
              </p>
            )}
            <p className="flex items-center justify-center gap-1.5 text-xs text-text-muted">
              <OrderIcon name="shield" className="h-4 w-4" />
              Pago procesado por Mercado Pago: tus datos de pago se ingresan solo allí.
            </p>
          </>
        )}

        {!order.paymentInProgress && (
          <div className="flex justify-center border-t border-border pt-3">
            <CancelOrderButton order={order} token={token} />
          </div>
        )}
      </div>
    </section>
  );
}
