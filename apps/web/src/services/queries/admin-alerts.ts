import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminAlertCountersDto,
  AdminAlertListDto,
  AdminPaymentAnomalyListDto,
  AdminPaymentReprocessDto,
} from "@soluciones-opticas/shared";
import { apiGet, apiPost } from "../api-client";

const key = ["admin", "alerts"] as const;

export function useAdminAlertCounters() {
  return useQuery({
    queryKey: [...key, "counters"],
    queryFn: () => apiGet<AdminAlertCountersDto>("/api/admin/alerts/counters"),
    refetchInterval: 30_000,
  });
}

export function useAdminAlerts(page: number, unreadOnly: boolean) {
  return useQuery({
    queryKey: [...key, page, unreadOnly],
    queryFn: () =>
      apiGet<AdminAlertListDto>("/api/admin/alerts", { page, unread: String(unreadOnly) }),
    refetchInterval: 30_000,
  });
}

export function useMarkAdminAlertRead() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiPost<AdminAlertCountersDto>(`/api/admin/alerts/${id}/read`, {}),
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
}

export function useAdminPaymentAnomalies(page: number) {
  return useQuery({
    queryKey: [...key, "payment-anomalies", page],
    queryFn: () =>
      apiGet<AdminPaymentAnomalyListDto>("/api/admin/payments/anomalies", { page, limit: 10 }),
    refetchInterval: 30_000,
  });
}

export function useReprocessPayment() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (paymentId: string) =>
      apiPost<AdminPaymentReprocessDto>(`/api/admin/payments/${paymentId}/reprocess`, {}),
    onSuccess: () => cache.invalidateQueries({ queryKey: [...key, "payment-anomalies"] }),
  });
}

export function useAcknowledgeAnomaly() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (anomalyId: string) =>
      apiPost<AdminAlertCountersDto>(`/api/admin/payments/anomalies/${anomalyId}/acknowledge`, {}),
    // The list and the navigation counter both change.
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
}
