import { useQuery } from "@tanstack/react-query";
import type { CheckoutOptionsDto } from "@soluciones-opticas/shared";
import { apiGet } from "../api-client";

/** What the checkout may offer now (RF-03, RF-04): pickup branches and
 * price, and whether home delivery is enabled — decided by the API. */
export const CHECKOUT_OPTIONS_QUERY_KEY = ["checkout", "options"] as const;

export function useCheckoutOptionsQuery() {
  return useQuery({
    queryKey: CHECKOUT_OPTIONS_QUERY_KEY,
    queryFn: () => apiGet<CheckoutOptionsDto>("/api/checkout/options"),
    staleTime: 60_000,
  });
}
