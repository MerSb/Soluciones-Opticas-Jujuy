import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OnlineSalesStateDto, UpdateOnlineSalesInput } from "@soluciones-opticas/shared";
import { apiGet, apiPut } from "../api-client";
import { CHECKOUT_OPTIONS_QUERY_KEY } from "./checkout";

// RF-18: the admin switch for online orders (ADR-0038). Every state shown
// (open, who locked it, history) comes from the API; nothing is derived here.

export const adminOnlineSalesQueryKey = ["admin", "online-sales"] as const;
const URL = "/api/admin/online-sales";

export function useOnlineSalesQuery() {
  return useQuery({
    queryKey: adminOnlineSalesQueryKey,
    queryFn: () => apiGet<OnlineSalesStateDto>(URL),
    staleTime: 0,
  });
}

export function useUpdateOnlineSalesMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateOnlineSalesInput) => apiPut<OnlineSalesStateDto>(URL, body),
    onSuccess: (state) => {
      queryClient.setQueryData(adminOnlineSalesQueryKey, state);
      // What the shop tells buyers changes with it.
      void queryClient.invalidateQueries({ queryKey: CHECKOUT_OPTIONS_QUERY_KEY });
    },
  });
}
