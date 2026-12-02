import { useState } from "react";
import type { PublicOrderDto } from "@soluciones-opticas/shared";
import { ApiClientError } from "../../services/api-client";
import { useCancelOrderMutation } from "../../services/queries/orders";
import { ensureFreshSession } from "../../services/queries/auth";
import { useQueryClient } from "@tanstack/react-query";

// «Cancelar pedido» for a pending order (docs/PEDIDOS_Y_PAGOS.md): the
// reservation is released at once instead of waiting for it to run out.
// The API refuses it while Mercado Pago is processing a payment.

const COPY_BY_CODE: Record<string, string> = {
  PAYMENT_IN_PROGRESS:
    "Mercado Pago está procesando un pago de este pedido. Esperá su resultado; si no se aprueba, vas a poder cancelarlo.",
  ORDER_NOT_CANCELLABLE: "Este pedido ya no está pendiente de pago.",
  NOT_FOUND:
    "No pudimos confirmar que este pedido sea tuyo. Si lo hiciste con tu cuenta, ingresá de nuevo; si fue sin cuenta, abrilo desde el mismo navegador donde lo creaste.",
};

export function CancelOrderButton({
  order,
  token,
}: {
  order: PublicOrderDto;
  token: string | null;
}) {
  const cancel = useCancelOrderMutation(order.orderNumber, token);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  if (order.status !== "PENDING_PAYMENT") return null;

  return (
    <div className="space-y-2">
      <button
        type="button"
        disabled={cancel.isPending}
        onClick={() => {
          if (
            !window.confirm(
              "¿Cancelar este pedido? Los productos dejan de estar reservados para vos.",
            )
          ) {
            return;
          }
          setError(null);
          // Account order: renew an expired session first (RF-07).
          void (token ? Promise.resolve(null) : ensureFreshSession(queryClient)).then(() =>
            cancel.mutate(undefined, {
              onError: (caught) =>
                setError(
                  caught instanceof ApiClientError
                    ? (COPY_BY_CODE[caught.code] ?? caught.message)
                    : "No pudimos cancelar el pedido. Probá de nuevo.",
                ),
            }),
          );
        }}
        className="text-sm font-medium text-text-muted underline hover:text-danger disabled:opacity-60"
      >
        {cancel.isPending ? "Cancelando…" : "Cancelar pedido"}
      </button>
      <div aria-live="assertive">
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
