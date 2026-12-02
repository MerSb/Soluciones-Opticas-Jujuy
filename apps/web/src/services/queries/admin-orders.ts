import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminOrderDetailDto,
  AdminOrderView,
  AdminOrdersPage,
} from "@soluciones-opticas/shared";
import { apiGet, apiPost } from "../api-client";
import { invoicingQueryKey } from "./admin-invoicing";

// Online orders in the admin (docs/PEDIDOS_Y_PAGOS.md). Every action is a
// state transition the API re-checks atomically; there is no action that
// marks a Mercado Pago payment as approved.

export const adminOrdersQueryKey = ["admin", "orders"] as const;

export interface AdminOrdersFilters {
  page: number;
  view: AdminOrderView;
  q: string;
  from: string;
  to: string;
}

export function useAdminOrdersQuery(filters: AdminOrdersFilters) {
  return useQuery({
    queryKey: [...adminOrdersQueryKey, "list", filters],
    queryFn: () =>
      apiGet<AdminOrdersPage>("/api/admin/orders", {
        page: filters.page,
        view: filters.view === "ALL" ? undefined : filters.view,
        q: filters.q || undefined,
        from: filters.from || undefined,
        to: filters.to || undefined,
      }),
    placeholderData: keepPreviousData,
  });
}

export function useAdminOrderQuery(orderNumber: string) {
  return useQuery({
    queryKey: [...adminOrdersQueryKey, "detail", orderNumber],
    queryFn: () =>
      apiGet<AdminOrderDetailDto>(`/api/admin/orders/${encodeURIComponent(orderNumber)}`),
  });
}

export type AdminOrderAction =
  | { kind: "cancel" }
  | { kind: "fulfill" }
  | { kind: "return" }
  | { kind: "stage"; stage: "PREPARING" | "READY" }
  | { kind: "review"; resolution: "KEEP" | "CLOSE" };

export function useAdminOrderActionMutation(orderNumber: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: AdminOrderAction) => {
      const base = `/api/admin/orders/${encodeURIComponent(orderNumber)}`;
      if (action.kind === "review") {
        return apiPost<AdminOrderDetailDto>(`${base}/review`, { resolution: action.resolution });
      }
      if (action.kind === "stage") {
        return apiPost<AdminOrderDetailDto>(`${base}/fulfillment-stage`, { stage: action.stage });
      }
      return apiPost<AdminOrderDetailDto>(`${base}/${action.kind}`, {});
    },
    onSuccess: (detail) => {
      queryClient.setQueryData([...adminOrdersQueryKey, "detail", orderNumber], detail);
    },
    // Success or refusal: lists, stock figures and invoices may have changed.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: adminOrdersQueryKey });
      void queryClient.invalidateQueries({ queryKey: invoicingQueryKey });
      void queryClient.invalidateQueries({ queryKey: ["admin", "products"] });
    },
  });
}
