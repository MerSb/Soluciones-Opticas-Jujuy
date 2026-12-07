import { Link, useParams } from "react-router-dom";
import { Container } from "../components/ui/Container";
import { SeoHead } from "../components/ui/SeoHead";
import { StatusMessage } from "../components/ui/StatusMessage";
import { WhatsAppButton } from "../components/ui/WhatsAppButton";
import { OrderDetailView } from "../components/orders/OrderDetailView";
import {
  AutoRefreshNote,
  OrderChangeAnnouncer,
  RateLimitedMessage,
  RateLimitedNote,
} from "../components/orders/RateLimitedMessage";
import { presentOrderState } from "../lib/order-status";
import { useViewerOrder } from "../services/queries/orders";
import { useOrderAutoRefresh } from "../services/queries/use-order-auto-refresh";

// /order/:orderNumber (Payments V1 — Phase C). The order number in the URL
// is not a secret; the guest token is never in the URL — it is read from
// sessionStorage and sent only in the X-Order-Access-Token header. With
// no token in this browser session, a signed-in buyer reads the order
// through their account instead.

export function OrderPage() {
  const { orderNumber = "" } = useParams<{ orderNumber: string }>();
  const { token, order, loading, rateLimited, refetch, isFetching, error, lastAnswerAt } =
    useViewerOrder(orderNumber);
  // BUG-MP-001: the page follows the server (expiry, payment result, the
  // shop's preparation stages) without a manual reload.
  const live = useOrderAutoRefresh({ order, error, isFetching, lastAnswerAt, refetch });

  if (loading) {
    return (
      <Container className="py-16">
        <SeoHead title="Tu pedido" />
        <StatusMessage variant="loading" message="Cargando tu pedido…" />
      </Container>
    );
  }

  if (order) {
    return (
      <Container className="py-10">
        <SeoHead title={`Pedido ${order.orderNumber}`} />
        <OrderChangeAnnouncer key={order.orderNumber} title={presentOrderState(order).title} />
        {rateLimited && <RateLimitedNote retryAfterSeconds={rateLimited.retryAfterSeconds} />}
        {!rateLimited && <AutoRefreshNote offline={live.offline} retrying={live.retrying} />}
        <OrderDetailView
          order={order}
          paymentToken={token}
          onRefresh={() => void refetch()}
          refreshing={isFetching}
        />
      </Container>
    );
  }

  if (rateLimited) {
    return (
      <Container className="py-16">
        <SeoHead title="Pedido" />
        <RateLimitedMessage retryAfterSeconds={rateLimited.retryAfterSeconds} />
      </Container>
    );
  }

  // No access from this browser (no token, not signed in), or the API
  // answered 404 — deliberately the same message: nothing reveals whether
  // this order number exists.
  return (
    <Container className="py-16">
      <SeoHead title="Pedido" />
      <StatusMessage
        variant="not-found"
        heading="No podemos mostrar este pedido acá"
        message="Por seguridad, el detalle de un pedido sin cuenta solo se ve en el navegador donde se hizo. Si necesitás ayuda, escribinos con tu número de pedido."
        action={
          <div className="flex flex-wrap items-center justify-center gap-4">
            <WhatsAppButton message={`Hola, quisiera consultar por mi pedido ${orderNumber}.`}>
              Consultar por WhatsApp
            </WhatsAppButton>
            <Link to="/products" className="text-sm font-medium text-text-muted hover:text-primary">
              Volver al catálogo
            </Link>
          </div>
        }
      />
    </Container>
  );
}
