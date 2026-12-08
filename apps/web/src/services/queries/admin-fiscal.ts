import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminFiscalOrderDto,
  FiscalCapabilitiesDto,
  FiscalCsvSeparator,
  FiscalExportAuditPage,
  FiscalPendingPage,
  FiscalStatus,
  ManualInvoiceReference,
} from "@soluciones-opticas/shared";
import { apiGet, apiPatch, apiPost, apiPostBlob } from "../api-client";
import { adminOrdersQueryKey } from "./admin-orders";

// Manual invoice register (ADR-0041). Every fiscal query waits for the
// capability probe: an admin without the fiscal assignment never triggers a
// request that would answer 403.

export const fiscalKey = ["admin", "fiscal"] as const;
const base = "/api/admin/fiscal";

export function useFiscalCapabilities() {
  return useQuery({
    queryKey: [...fiscalKey, "capabilities"],
    queryFn: () => apiGet<FiscalCapabilitiesDto>(`${base}/capabilities`),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useFiscalPending(enabled: boolean) {
  return useQuery({
    queryKey: [...fiscalKey, "pending"],
    queryFn: () => apiGet<{ pending: number }>(`${base}/pending`),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useFiscalPendingOrders(page: number, enabled: boolean) {
  return useQuery({
    queryKey: [...fiscalKey, "pending-orders", page],
    queryFn: () => apiGet<FiscalPendingPage>(`${base}/pending-orders`, { page, limit: 20 }),
    enabled,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useFiscalExports(page: number, enabled: boolean) {
  return useQuery({
    queryKey: [...fiscalKey, "exports", page],
    queryFn: () => apiGet<FiscalExportAuditPage>(`${base}/exports`, { page, limit: 10 }),
    enabled,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useFiscalStatuses(orderNumbers: string[], enabled: boolean) {
  const key = orderNumbers.join(",");
  return useQuery({
    queryKey: [...fiscalKey, "statuses", key],
    queryFn: () =>
      apiGet<{ statuses: Record<string, FiscalStatus> }>(`${base}/order-statuses`, {
        orderNumbers: key,
      }),
    enabled: enabled && orderNumbers.length > 0,
    retry: false,
  });
}

export function useFiscalOrder(orderNumber: string, enabled: boolean) {
  return useQuery({
    queryKey: [...fiscalKey, "order", orderNumber],
    queryFn: () => apiGet<AdminFiscalOrderDto>(`${base}/orders/${encodeURIComponent(orderNumber)}`),
    enabled,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export type FiscalOrderAction =
  | { kind: "register"; input: ManualInvoiceReference }
  | { kind: "correct"; input: Partial<ManualInvoiceReference> }
  | { kind: "void"; reason: string };

export function useFiscalOrderMutation(orderNumber: string) {
  const cache = useQueryClient();
  const path = `${base}/orders/${encodeURIComponent(orderNumber)}`;
  return useMutation({
    mutationFn: (action: FiscalOrderAction) =>
      action.kind === "register"
        ? apiPost<AdminFiscalOrderDto>(path, action.input)
        : action.kind === "correct"
          ? apiPatch<AdminFiscalOrderDto>(path, action.input)
          : apiPost<AdminFiscalOrderDto>(`${path}/void`, { reason: action.reason }),
    onSuccess: (value) => {
      cache.setQueryData([...fiscalKey, "order", orderNumber], value);
      for (const part of ["pending", "pending-orders", "statuses"]) {
        void cache.invalidateQueries({ queryKey: [...fiscalKey, part] });
      }
      void cache.invalidateQueries({ queryKey: adminOrdersQueryKey });
    },
  });
}

export function useFiscalExportMutation() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (range: { from: string; to: string; separator: FiscalCsvSeparator }) =>
      apiPostBlob(`${base}/export.csv`, range),
    onSuccess: (blob) => {
      void cache.invalidateQueries({ queryKey: [...fiscalKey, "exports"] });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "pedidos-fiscales.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    },
  });
}
