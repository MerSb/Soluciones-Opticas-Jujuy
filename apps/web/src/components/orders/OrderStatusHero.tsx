import type { ReactNode } from "react";
import type { PublicOrderDto } from "@soluciones-opticas/shared";
import { formatPrice } from "../../lib/format-price";
import {
  ORDER_STATUS_PANEL_CLASS,
  ORDER_STATUS_TEXT_CLASS,
  presentOrderState,
} from "../../lib/order-status";
import { OrderIcon } from "./OrderIcons";
import { OrderStatusBadge } from "./OrderStatusBadge";

// The status banner at the top of an order (RF-11). Success is shown only
// when the API says PAID — i.e. after Mercado Pago's verified webhook; the
// return URL never decides it. The check animates briefly, and not at all
// with prefers-reduced-motion.

export function OrderStatusHero({
  order,
  action,
}: {
  order: PublicOrderDto;
  /** e.g. «Actualizar estado» while the payment is being verified. */
  action?: ReactNode;
}) {
  const state = presentOrderState(order);
  const paid = order.status === "PAID";
  return (
    <section
      aria-labelledby="order-heading"
      className={`rounded-xl border p-6 text-center sm:p-8 ${ORDER_STATUS_PANEL_CLASS[state.tone]}`}
    >
      <div
        className={`mx-auto flex h-16 w-16 items-center justify-center rounded-full border-2 bg-surface-muted ${ORDER_STATUS_TEXT_CLASS[state.tone]} ${
          paid
            ? "border-success/50 motion-safe:animate-[soj-pop_450ms_ease-out]"
            : "border-current/30"
        }`}
      >
        <OrderIcon name={state.icon} className="h-8 w-8" />
      </div>
      <h1
        id="order-heading"
        className={`mt-4 font-display text-2xl font-bold sm:text-3xl ${ORDER_STATUS_TEXT_CLASS[state.tone]}`}
      >
        {state.title}
      </h1>
      <div className="mt-3 flex justify-center">
        <OrderStatusBadge
          status={order.status}
          paymentStatus={order.paymentStatus}
          paymentInProgress={order.paymentInProgress}
          paymentRetryAfterRejection={order.paymentRetryAfterRejection}
          paymentMethod={order.paymentMethod}
        />
      </div>
      <p className="mx-auto mt-3 max-w-prose text-text">{state.description}</p>
      <p className="mt-4 text-sm text-text-muted">
        Pedido <span className="font-semibold text-text">{order.orderNumber}</span>
      </p>
      {paid && (
        <>
          <p className="mt-1 font-display text-3xl font-bold text-success-strong">
            {formatPrice(order.grandTotal)}
          </p>
          <p className="text-sm text-text-muted">Total abonado</p>
        </>
      )}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </section>
  );
}
