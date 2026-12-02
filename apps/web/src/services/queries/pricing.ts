import { useQuery } from "@tanstack/react-query";
import type {
  CheckoutItemInput,
  CheckoutQuoteDto,
  CheckoutQuoteRequest,
  PaymentMethod,
} from "@soluciones-opticas/shared";
import { apiPost } from "../api-client";
import type { CartLine } from "../../lib/cart/cart";
import { buildQuoteItems } from "../../lib/cart/quote-items";
import {
  ANSWER_FRESH_MS,
  PROBLEM_FRESH_MS,
  respectingRateLimit,
  useSettled,
} from "../../lib/cart/quote-freshness";

// RF-16 — the price the buyer sees in the cart and the checkout is the
// API's: POST /api/checkout/quote computes it (promotions, transfer) and
// reserves nothing. The browser only shows what comes back.

export const CHECKOUT_QUOTE_QUERY_KEY = ["checkout", "quote"] as const;

/** Re-asked when the lines, their quantities or the method change (after the
 * buyer stops changing them), when the answer is old and the tab is shown
 * again, the connection comes back or the page is entered. A line the API
 * cannot sell is asked again sooner. A cached answer is only what is shown:
 * the order is priced by the API again and compared with expectedGrandTotal. */
export function useCheckoutQuote(lines: CartLine[], paymentMethod: PaymentMethod) {
  const { value: items, settled } = useSettled<CheckoutItemInput[]>(buildQuoteItems(lines));
  const query = useQuery({
    queryKey: [...CHECKOUT_QUOTE_QUERY_KEY, paymentMethod, items],
    queryFn: () =>
      respectingRateLimit(() =>
        apiPost<CheckoutQuoteDto>("/api/checkout/quote", {
          items,
          paymentMethod,
        } satisfies CheckoutQuoteRequest),
      ),
    enabled: items.length > 0,
    staleTime: (q) =>
      q.state.data?.lines.some((line) => line.problem || line.maxQuantity < line.quantity)
        ? PROBLEM_FRESH_MS
        : ANSWER_FRESH_MS,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: false,
  });
  // While the buyer is still changing quantities the answer belongs to the
  // previous lines: it is not shown, and the quote counts as being asked.
  return settled ? query : { ...query, data: undefined, isFetching: true };
}
