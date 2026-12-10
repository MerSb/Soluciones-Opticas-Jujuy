import type {
  OrderFulfillmentView,
  OrderPaymentStatus,
  OrderStatus,
  PaymentMethod,
} from "@soluciones-opticas/shared";

// Presentation of order states (RF-11). The UI never shows an enum as-is,
// and never claims a payment succeeded unless the API says the order is
// PAID — which only happens after the verified Mercado Pago webhook.
//
// Semantic palette, always with an icon AND a text label (never color
// alone):
//   success  green  — payment confirmed
//   warning  amber  — payment pending / being verified
//   danger   red    — payment rejected
//   info     cyan   — order reserved, waiting for the payment
//   neutral  gray   — cancelled, expired

export type OrderStatusTone = "success" | "warning" | "danger" | "info" | "neutral";
export type OrderStateIcon = "check" | "clock" | "x" | "bag" | "ban";

export interface OrderStatusPresentation {
  /** Short badge text. */
  label: string;
  /** Headline of the status banner. */
  title: string;
  description: string;
  tone: OrderStatusTone;
  icon: OrderStateIcon;
}

const BY_STATUS: Record<OrderStatus, OrderStatusPresentation> = {
  PENDING_PAYMENT: {
    label: "Pedido reservado",
    title: "Tu pedido está reservado",
    description: "Completá el pago para confirmar tu compra.",
    tone: "info",
    icon: "bag",
  },
  PAID: {
    label: "Pago confirmado",
    title: "¡Gracias por tu compra!",
    description: "Recibimos tu pago. Te vamos a contactar para coordinar la entrega.",
    tone: "success",
    icon: "check",
  },
  PAID_NEEDS_REVIEW: {
    label: "Pago en verificación",
    title: "Pago recibido — estamos verificando tu pedido",
    description: "Nos comunicaremos con vos si necesitamos confirmar algún detalle.",
    tone: "warning",
    icon: "clock",
  },
  EXPIRED: {
    label: "Reserva vencida",
    title: "La reserva de tu pedido venció",
    description:
      "La reserva venció antes de completar el pago, así que los productos se liberaron. Si llegaste a pagar, escribinos con tu número de pedido y lo revisamos.",
    tone: "neutral",
    icon: "ban",
  },
  CANCELLED: {
    label: "Pedido cancelado",
    title: "Pedido cancelado",
    description: "La compra no se completó. Si tenés dudas, escribinos con tu número de pedido.",
    tone: "neutral",
    icon: "ban",
  },
};

const PAYMENT_IN_PROGRESS: OrderStatusPresentation = {
  label: "Pago pendiente",
  title: "Estamos verificando tu pago",
  description:
    "Mercado Pago nos confirma el resultado directamente. Puede demorar unos minutos: podés actualizar el estado acá o volver más tarde con tu número de pedido.",
  tone: "warning",
  icon: "clock",
};

const PAYMENT_REJECTED: OrderStatusPresentation = {
  label: "Pago rechazado",
  title: "El pago no se aprobó",
  description:
    "Mercado Pago no aprobó el pago. Tus productos siguen reservados: podés intentar nuevamente.",
  tone: "danger",
  icon: "x",
};

// RF-20 — the buyer closed or cancelled the Mercado Pago checkout (or it
// expired there): no money moved and the order can be paid again.
const PAYMENT_CANCELLED: OrderStatusPresentation = {
  label: "Pago no completado",
  title: "El pago no se completó",
  description:
    "El pago se canceló en Mercado Pago y no se cobró nada. Tus productos siguen reservados: podés intentar nuevamente.",
  tone: "neutral",
  icon: "ban",
};

// RF-14.3 — a bank-transfer order does not wait for Mercado Pago: it waits
// for the shop to see the money. No bank details are shown or invented; the
// shop contacts the buyer with them.
export const TRANSFER_PENDING: OrderStatusPresentation = {
  label: "Pendiente de acreditación",
  title: "Estamos esperando tu transferencia",
  description:
    "Tenés que transferir y esperar la acreditación; te contactamos con los datos. Tus productos quedan reservados por un tiempo limitado.",
  tone: "warning",
  icon: "clock",
};

export const TRANSFER_PAID: OrderStatusPresentation = {
  label: "Transferencia acreditada",
  title: "¡Gracias por tu compra!",
  description: "Acreditamos tu transferencia. Te vamos a contactar para coordinar la entrega.",
  tone: "success",
  icon: "check",
};

export const TRANSFER_EXPIRED: OrderStatusPresentation = {
  label: "Reserva vencida",
  title: "La reserva de tu pedido venció",
  description:
    "La reserva venció sin que se acreditara la transferencia, así que los productos se liberaron. Si ya transferiste, escribinos con tu número de pedido y lo revisamos.",
  tone: "neutral",
  icon: "ban",
};

/** Overrides for BANK_TRANSFER orders; null = use the generic copy. */
function presentTransferState(status: OrderStatus): OrderStatusPresentation | null {
  if (status === "PENDING_PAYMENT") return TRANSFER_PENDING;
  if (status === "PAID") return TRANSFER_PAID;
  if (status === "EXPIRED") return TRANSFER_EXPIRED;
  return null;
}

/** Status only (lists, where the payment detail is not loaded). */
export function presentOrderStatus(status: OrderStatus): OrderStatusPresentation {
  return BY_STATUS[status];
}

/** Status of one order, refined by what is known about its payment. A
 * pending order is "reserved" until Mercado Pago reports a payment being
 * processed (amber) or the last attempt was rejected (red). */
export function presentOrderState(order: {
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  paymentInProgress?: boolean;
  /** MP rejected the last card attempt but left the order open to retry. */
  paymentRetryAfterRejection?: boolean;
  paymentMethod?: PaymentMethod;
}): OrderStatusPresentation {
  if (order.paymentMethod === "BANK_TRANSFER") {
    const transfer = presentTransferState(order.status);
    if (transfer) return transfer;
  }
  if (order.status === "PENDING_PAYMENT") {
    if (order.paymentInProgress) return PAYMENT_IN_PROGRESS;
    if (order.paymentStatus === "REJECTED" || order.paymentRetryAfterRejection)
      return PAYMENT_REJECTED;
    if (order.paymentStatus === "CANCELLED") return PAYMENT_CANCELLED;
  }
  return BY_STATUS[order.status];
}

/** RF-20: what the buyer is told after paying. Only what the API reports
 * (`fulfillmentStage`); null/absent/NOT_STARTED → nothing to add. */
export function presentFulfillmentStage(
  stage: OrderFulfillmentView | null | undefined,
  pickup: boolean,
): string | null {
  switch (stage) {
    case "PREPARING":
      return "Estamos preparando tu pedido";
    case "READY":
      return pickup ? "Tu pedido está listo para retirar" : "Tu pedido está listo para despachar";
    case "DELIVERED":
      return "Entregado";
    default:
      return null;
  }
}

const PAYMENT_LABELS: Record<OrderPaymentStatus, string> = {
  NOT_STARTED: "Sin iniciar",
  PENDING: "En proceso",
  APPROVED: "Aprobado",
  REJECTED: "Rechazado",
  CANCELLED: "Cancelado",
  REFUNDED: "Reintegrado",
  CHARGED_BACK: "Desconocido por el titular (contracargo)",
};

export function presentPaymentStatus(status: OrderPaymentStatus): string {
  return PAYMENT_LABELS[status];
}

/** Badge: tinted background, colored border, readable text. */
export const ORDER_STATUS_TONE_CLASS: Record<OrderStatusTone, string> = {
  success: "border-success/50 bg-success/10 text-success-strong",
  warning: "border-warning/50 bg-warning/10 text-warning",
  danger: "border-danger/50 bg-danger/10 text-danger",
  info: "border-primary/50 bg-primary/10 text-primary",
  neutral: "border-border bg-surface-sunken text-text-muted",
};

/** Large banner / panel surfaces of each tone. */
export const ORDER_STATUS_PANEL_CLASS: Record<OrderStatusTone, string> = {
  success: "border-success/40 bg-success/10",
  warning: "border-warning/40 bg-warning/10",
  danger: "border-danger/40 bg-danger/10",
  info: "border-primary/40 bg-primary/10",
  neutral: "border-border bg-surface-sunken",
};

/** Text color of each tone (titles and icons). */
export const ORDER_STATUS_TEXT_CLASS: Record<OrderStatusTone, string> = {
  success: "text-success-strong",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-primary",
  neutral: "text-text-muted",
};
