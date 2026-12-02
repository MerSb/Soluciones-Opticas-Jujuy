import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Container } from "../components/ui/Container";
import { SeoHead } from "../components/ui/SeoHead";
import { StatusMessage } from "../components/ui/StatusMessage";
import { OrderDetailView } from "../components/orders/OrderDetailView";
import { RateLimitedMessage, RateLimitedNote } from "../components/orders/RateLimitedMessage";
import { useViewerOrder } from "../services/queries/orders";
import { presentOrderState } from "../lib/order-status";

// /order/:orderNumber/payment/:result (Payments V1 — D1): where Mercado
// Pago sends the buyer back. The URL's `result` segment and every query
// parameter Mercado Pago appends (status=approved, payment_id…) are
// deliberately IGNORED for the outcome: anyone can type them. The only
// truth is our own order, read from the API — which only changes once
// the provider notifies it server-side (webhook, D2). The guest token is
// still in this tab's sessionStorage after the round trip.

const MAX_POLLS = 24;
const POLL_INTERVAL_MS = 5_000;
const DEFAULT_RETRY_MS = 60_000;
const MAX_RETRY_MS = 15 * 60_000;

function rateLimitRetryDelayMs(retryAfterSeconds?: number): number {
  if (!retryAfterSeconds || !Number.isFinite(retryAfterSeconds) || retryAfterSeconds <= 0) {
    return DEFAULT_RETRY_MS;
  }
  return Math.min(retryAfterSeconds * 1000, MAX_RETRY_MS);
}

export function PaymentReturnPage() {
  const { orderNumber = "" } = useParams<{ orderNumber: string }>();
  const { token, order, loading, rateLimited, refetch, isFetching } = useViewerOrder(orderNumber);
  // While the result is unknown, ask our API again every few seconds for
  // two minutes (the webhook usually arrives within seconds). Never the
  // URL: only our order decides.
  // On a 429 the interval stops: hammering a rate limiter only prolongs it.
  // Instead ONE timer waits the limiter's Retry-After and asks once; if
  // that works, interval polling resumes. Both share one budget of
  // MAX_POLLS requests per visit (the retry counts as one), so a limiter
  // that keeps answering 429 can never turn this into a request loop.
  const pendingResult =
    order?.status === "PENDING_PAYMENT" &&
    order.paymentStatus !== "REJECTED" &&
    order.paymentStatus !== "CANCELLED";
  const polls = useRef(0);
  const [retries, setRetries] = useState(0);
  const retryAfterSeconds = rateLimited?.retryAfterSeconds;
  const isRateLimited = rateLimited !== null;
  useEffect(() => {
    if (!pendingResult || isRateLimited) return;
    const id = window.setInterval(() => {
      if (polls.current >= MAX_POLLS) window.clearInterval(id);
      else {
        polls.current += 1;
        void refetch();
      }
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [pendingResult, isRateLimited, refetch]);
  // `retries` is a dependency so that a retry answered with a 429 again
  // (same Retry-After, same flags) schedules the next wait.
  useEffect(() => {
    if (!pendingResult || !isRateLimited || isFetching || polls.current >= MAX_POLLS) return;
    const id = window.setTimeout(() => {
      polls.current += 1;
      void refetch().finally(() => setRetries((n) => n + 1));
    }, rateLimitRetryDelayMs(retryAfterSeconds));
    return () => window.clearTimeout(id);
  }, [pendingResult, isRateLimited, retryAfterSeconds, isFetching, retries, refetch]);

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
      <p className="sr-only" aria-live="polite">
        {isFetching ? "" : state.title}
      </p>
      {rateLimited && <RateLimitedNote retryAfterSeconds={rateLimited.retryAfterSeconds} />}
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
