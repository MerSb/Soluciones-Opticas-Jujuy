import { Link, useParams } from "react-router-dom";
import { StatusMessage } from "../../components/ui/StatusMessage";
import { OrderDetailView } from "../../components/orders/OrderDetailView";
import { AutoRefreshNote, OrderChangeAnnouncer } from "../../components/orders/RateLimitedMessage";
import { presentOrderState } from "../../lib/order-status";
import { useAccountOrderQuery } from "../../services/queries/orders";
import { useOrderAutoRefresh } from "../../services/queries/use-order-auto-refresh";

export function AccountOrderDetailPage() {
  const { orderNumber = "" } = useParams<{ orderNumber: string }>();
  const query = useAccountOrderQuery(orderNumber);
  const { data: order, isLoading } = query;
  // BUG-MP-001: same automatic follow-up as the guest order page.
  const live = useOrderAutoRefresh({
    order,
    error: query.error,
    isFetching: query.isFetching,
    lastAnswerAt: Math.max(query.dataUpdatedAt, query.errorUpdatedAt),
    refetch: query.refetch,
  });

  if (isLoading) return <StatusMessage variant="loading" message="Cargando tu pedido…" />;
  if (!order) {
    return (
      <StatusMessage
        variant="not-found"
        heading="Pedido no encontrado"
        message="No encontramos ese pedido en tu cuenta."
        action={
          <Link to="/account/orders" className="text-sm font-medium text-primary hover:underline">
            Volver a Mis pedidos
          </Link>
        }
      />
    );
  }
  return (
    <div className="space-y-6">
      <Link to="/account/orders" className="text-sm font-medium text-text-muted hover:text-primary">
        ← Mis pedidos
      </Link>
      <OrderChangeAnnouncer key={order.orderNumber} title={presentOrderState(order).title} />
      <AutoRefreshNote offline={live.offline} retrying={live.retrying} />
      <OrderDetailView
        order={order}
        onRefresh={() => void query.refetch()}
        refreshing={query.isFetching}
      />
    </div>
  );
}
