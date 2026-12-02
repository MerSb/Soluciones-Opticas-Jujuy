import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CART_CHECK_QUERY_KEY } from "./cart-problems";
import { CHECKOUT_QUOTE_QUERY_KEY } from "../../services/queries/pricing";
import { noteRevalidation, useRateLimitWait } from "./quote-freshness";

/** «Actualizar disponibilidad»: asks the cart check and the quote again, now,
 * whatever their freshness. Quantities and variants are never touched — the
 * buyer sees what the API answers and decides. While the API asked us to wait
 * (429) nothing is sent; the pause ends by itself and then both are asked. */
export function useAvailabilityRefresh() {
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const askAgain = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: CART_CHECK_QUERY_KEY, refetchType: "active" }),
      queryClient.invalidateQueries({ queryKey: CHECKOUT_QUOTE_QUERY_KEY, refetchType: "active" }),
    ]);
  }, [queryClient]);
  const waitSeconds = useRateLimitWait(askAgain);
  const refresh = useCallback(async () => {
    if (waitSeconds > 0 || refreshing) return;
    noteRevalidation();
    setRefreshing(true);
    try {
      await askAgain();
    } finally {
      setRefreshing(false);
    }
  }, [askAgain, waitSeconds, refreshing]);
  return { refresh, refreshing, waitSeconds };
}
