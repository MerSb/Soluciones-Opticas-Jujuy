import { WhatsAppButton } from "../ui/WhatsAppButton";

// RF-18: online orders are paused (by the shop, or closed by the server).
// The buyer is never told why — only that the cart is kept and that the shop
// answers by WhatsApp. Shared by the cart, the checkout and the payment CTA.
export const ONLINE_ORDERS_PAUSED_TITLE = "Las compras online están pausadas en este momento";
export const ONLINE_ORDERS_PAUSED_TEXT =
  "Tu carrito y los datos que cargaste quedan guardados. Podés consultarnos por WhatsApp y te ayudamos a completar la compra.";

export function OnlineOrdersPausedNotice({
  message = "Hola, quisiera hacer una compra y las compras online están pausadas.",
  compact = false,
  order = false,
  className = "",
  id,
  onRetry,
  retrying = false,
  retryMessage,
}: {
  /** What the buyer's WhatsApp message says. */
  message?: string;
  /** Short text for the cart (no repeated second sentence). */
  compact?: boolean;
  /** On a placed order: the order stays as it is, no new payment was started. */
  order?: boolean;
  className?: string;
  /** Lets a control point at the notice with aria-describedby. */
  id?: string;
  /** Checkout: «Volver a intentar» reads the shop's state again. */
  onRetry?: () => void;
  retrying?: boolean;
  /** What the buyer reads after a retry that still finds the shop paused. */
  retryMessage?: string;
}) {
  return (
    <div
      id={id}
      role="status"
      data-notice="online-orders-paused"
      className={`rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm text-text ${className}`}
    >
      <p className="font-semibold text-warning">{ONLINE_ORDERS_PAUSED_TITLE}.</p>
      <p className="mt-1">
        {order
          ? "No iniciamos un nuevo pago y tu pedido sigue como lo ves arriba. Consultanos por WhatsApp para completar el pago."
          : compact
            ? "Tu carrito queda guardado. Podés seguir mirando el catálogo o consultarnos por WhatsApp."
            : ONLINE_ORDERS_PAUSED_TEXT}
      </p>
      {retryMessage && <p className="mt-1 text-text-muted">{retryMessage}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <WhatsAppButton message={message}>Consultar por WhatsApp</WhatsAppButton>
        {onRetry && (
          <button
            type="button"
            onClick={() => {
              if (!retrying) onRetry();
            }}
            aria-disabled={retrying}
            aria-busy={retrying}
            className="rounded-md border border-border bg-surface px-3 py-2 text-sm font-semibold text-text hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-disabled:cursor-wait aria-disabled:opacity-60"
          >
            {retrying ? "Consultando…" : "Volver a intentar"}
          </button>
        )}
      </div>
    </div>
  );
}
