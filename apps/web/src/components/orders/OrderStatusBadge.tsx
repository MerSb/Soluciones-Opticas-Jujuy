import type { OrderPaymentStatus, OrderStatus, PaymentMethod } from "@soluciones-opticas/shared";
import { ORDER_STATUS_TONE_CLASS, presentOrderState } from "../../lib/order-status";
import { OrderIcon } from "./OrderIcons";

/** Icon + text + color: the state never depends on color alone. */
export function OrderStatusBadge({
  status,
  paymentStatus = "NOT_STARTED",
  paymentInProgress = false,
  paymentRetryAfterRejection = false,
  paymentMethod,
}: {
  status: OrderStatus;
  paymentStatus?: OrderPaymentStatus;
  paymentInProgress?: boolean;
  paymentRetryAfterRejection?: boolean;
  paymentMethod?: PaymentMethod;
}) {
  const presentation = presentOrderState({
    status,
    paymentStatus,
    paymentInProgress,
    paymentRetryAfterRejection,
    paymentMethod,
  });
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-semibold ${ORDER_STATUS_TONE_CLASS[presentation.tone]}`}
    >
      <OrderIcon name={presentation.icon} className="h-4 w-4" />
      {presentation.label}
    </span>
  );
}
