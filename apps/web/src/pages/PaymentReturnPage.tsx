import { Link, useParams } from "react-router-dom";
import { Container } from "../components/ui/Container";
import { SeoHead } from "../components/ui/SeoHead";
import { StatusMessage } from "../components/ui/StatusMessage";
import { OrderDetailView } from "../components/orders/OrderDetailView";
import {
  AutoRefreshNote,
  OrderChangeAnnouncer,
  RateLimitedMessage,
  RateLimitedNote,
} from "../components/orders/RateLimitedMessage";
import { useViewerOrder } from "../services/queries/orders";
import { useOrderAutoRefresh } from "../services/queries/use-order-auto-refresh";
import { presentOrderState } from "../lib/order-status";

// /order/:orderNumber/payment/:result (Payments V1 — D1): where Mercado
// Pago sends the buyer back. The URL's `result` segment and every query
// parameter Mercado Pago appends (status=approved, payment_id…) are
// deliberately IGNORED for the outcome: anyone can type them. The only
// truth is our own order, read from the API — which only changes once
// the provider notifies it server-side (webhook, D2). The guest token is
// still in this tab's sessionStorage after the round trip.

export function PaymentReturnPage() {
  const { orderNumber = "" } = useParams<{ orderNumber: string }>();
  const { token, order, loading, rateLimited, refetch, isFetching, error, lastAnswerAt } =
    useViewerOrder(orderNumber);
  // While the result is unknown, ask our API again (every few seconds at
  // first: the webhook usually arrives within seconds), never the URL: only
  // our order decides. Unlike the first version, the page keeps following
  // the order after two minutes, more slowly (BUG-MP-001), and a 429 waits
  // for the limiter's Retry-After instead of insisting
  // (lib/order-refresh-policy.ts).
  const live = useOrderAutoRefresh({
    order,
    error,
    isFetching,
    lastAnswerAt,
    refetch,
    awaitingPaymentResult: true,
  });

  if (loading) {
    return (
      <Container className="py-16">
        <SeoHead title="Verificando tu pago" />
        <StatusMessage variant="loading" message="Consultando el estado de tu pedido…" />
      </Container>
    );
  }

  if (!order && rateLimited) {
    return (
      <Container className="py-16">
        <SeoHead title="Pedido" />
        <RateLimitedMessage retryAfterSeconds={rateLimited.retryAfterSeconds} />
      </Container>
    );
  }

  if (!order) {
    return (
      <Container className="py-16">
        <SeoHead title="Pedido" />
        <StatusMessage
          variant="not-found"
          heading="No podemos mostrar este pedido acá"
          message="Si pagaste desde otro navegador o cerraste esta sesión, escribinos con tu número de pedido y lo revisamos."
          action={
            <Link to="/products" className="text-sm font-medium text-text-muted hover:text-primary">
              Volver al catálogo
            </Link>
          }
        />
      </Container>
    );
  }

  // The banner of OrderDetailView carries the result (the copy of the
  // previous return banner lives in lib/order-status.ts); here only the
  // page title and a polite announcement for screen readers.
  const state = presentOrderState(order);
  return (
    <Container className="py-10">
      <SeoHead title={state.title} />
      <OrderChangeAnnouncer key={order.orderNumber} title={state.title} />
      {rateLimited && <RateLimitedNote retryAfterSeconds={rateLimited.retryAfterSeconds} />}
      {!rateLimited && <AutoRefreshNote offline={live.offline} retrying={live.retrying} />}
      <OrderDetailView
        order={order}
        paymentToken={token}
        onRefresh={() => void refetch()}
        refreshing={isFetching}
        awaitingPaymentResult
      />
    </Container>
  );
}
