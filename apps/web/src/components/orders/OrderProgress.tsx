import type { PublicOrderDto } from "@soluciones-opticas/shared";
import { formatOrderDateTime } from "../../lib/format-date";
import { presentFulfillmentStage } from "../../lib/order-status";
import { OrderIcon, type OrderIconName } from "./OrderIcons";

// Order progress (RF-11), built ONLY from states the API can confirm:
//   created      — always (createdAt)
//   paid         — status PAID (verified by the webhook)
//   handed over  — fulfilledAt (the shop marked it picked up / shipped)
// «Preparing» / «ready» are shown only when the API reports them
// (`fulfillmentStage`, RF-20); they are never inferred.

type StepState = "done" | "current" | "todo" | "failed";
interface Step {
  key: string;
  label: string;
  detail?: string;
  state: StepState;
  icon: OrderIconName;
}

function stepsFor(order: PublicOrderDto): Step[] {
  const pickup = order.delivery.method === "PICKUP";
  const created: Step = {
    key: "created",
    label: "Pedido creado",
    detail: formatOrderDateTime(order.createdAt),
    state: "done",
    icon: "check",
  };
  if (order.status === "CANCELLED" || order.status === "EXPIRED") {
    return [
      created,
      {
        key: "closed",
        label: order.status === "CANCELLED" ? "Pedido cancelado" : "Reserva vencida",
        state: "failed",
        icon: "ban",
      },
    ];
  }
  const paid = order.status === "PAID";
  const delivered = order.fulfilledAt !== null;
  const stageText = presentFulfillmentStage(order.fulfillmentStage, pickup);
  const paidStageText = stageText === "Entregado" ? null : stageText;
  const paymentStep: Step = paid
    ? { key: "paid", label: "Pago confirmado", state: "done", icon: "check" }
    : order.status === "PAID_NEEDS_REVIEW"
      ? { key: "paid", label: "Pago en verificación", state: "current", icon: "clock" }
      : order.paymentInProgress
        ? { key: "paid", label: "Pago pendiente", state: "current", icon: "clock" }
        : order.paymentStatus === "REJECTED" || order.paymentRetryAfterRejection
          ? { key: "paid", label: "Pago rechazado", state: "failed", icon: "x" }
          : { key: "paid", label: "Pago", state: "current", icon: "card" };
  return [
    created,
    paymentStep,
    {
      key: "handover",
      label: pickup ? "Retirado" : "Entregado",
      detail: delivered
        ? `${stageText ?? "Entregado"} · ${formatOrderDateTime(order.fulfilledAt!)}`
        : paid
          ? (paidStageText ??
            (pickup
              ? "Te avisamos cuando esté listo para retirar"
              : "Te contactamos para coordinar el envío"))
          : undefined,
      state: delivered ? "done" : paid ? "current" : "todo",
      icon: delivered ? "check" : pickup ? "store" : "truck",
    },
  ];
}

const CIRCLE: Record<StepState, string> = {
  done: "border-success bg-success text-surface",
  current: "border-primary bg-primary/10 text-primary",
  todo: "border-border bg-surface-muted text-text-muted",
  failed: "border-danger/60 bg-danger/10 text-danger",
};
const BAR: Record<StepState, string> = {
  done: "bg-success",
  current: "bg-primary/40",
  todo: "bg-border",
  failed: "bg-danger/40",
};
const STATE_TEXT: Record<StepState, string> = {
  done: "completado",
  current: "en curso",
  todo: "pendiente",
  failed: "no completado",
};

export function OrderProgress({ order }: { order: PublicOrderDto }) {
  const steps = stepsFor(order);
  return (
    <section
      aria-labelledby="order-progress"
      className="rounded-xl border border-border bg-surface-muted p-5"
    >
      <h2 id="order-progress" className="font-display text-base font-semibold text-text">
        Estado de tu compra
      </h2>
      <ol className={`mt-4 grid gap-4 ${steps.length === 2 ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
        {steps.map((step) => (
          <li
            key={step.key}
            className="flex items-start gap-3 sm:flex-col sm:items-stretch sm:gap-2"
          >
            <div className={`hidden h-1 rounded-full sm:block ${BAR[step.state]}`} />
            <div className="flex items-start gap-3">
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 ${CIRCLE[step.state]}`}
              >
                <OrderIcon name={step.icon} className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-text">
                  {step.label}
                  <span className="sr-only"> — {STATE_TEXT[step.state]}</span>
                </p>
                {step.detail && <p className="text-xs text-text-muted">{step.detail}</p>}
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
