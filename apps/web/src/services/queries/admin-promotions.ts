import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminOrderDetailDto,
  AdminPromotionDto,
  AdminPromotionSummaryDto,
  CommercialSettingsDto,
  PaginationMeta,
  PromotionAuditEventDto,
  PromotionCatalogFacetsDto,
  PromotionCatalogIdsDto,
  PromotionCatalogPageDto,
  PromotionCatalogQuery,
  PromotionCatalogRowDto,
  PromotionGroupInput,
  PromotionKind,
  PromotionPhase,
  PromotionPreviewDto,
  PromotionStatus,
  SavePromotionRequest,
  UpdateCommercialSettingsRequest,
} from "@soluciones-opticas/shared";
import { apiGet, apiPost, apiPut } from "../api-client";
import { adminOrdersQueryKey } from "./admin-orders";

// «Promociones y descuentos» (docs/PROMOCIONES.md §9 y §12). The browser
// sends what the admin chose; every price, count and conflict shown comes
// back from the API — nothing is computed here.

export const adminPromotionsQueryKey = ["admin", "promotions"] as const;
const BASE = "/api/admin/promotions";

// -------- settings --------

export function usePromotionSettingsQuery() {
  return useQuery({
    queryKey: [...adminPromotionsQueryKey, "settings"],
    queryFn: () => apiGet<CommercialSettingsDto>(`${BASE}/settings`),
  });
}

export function useUpdatePromotionSettingsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateCommercialSettingsRequest) =>
      apiPut<CommercialSettingsDto>(`${BASE}/settings`, body),
    onSuccess: (settings) => {
      queryClient.setQueryData([...adminPromotionsQueryKey, "settings"], settings);
    },
  });
}

// -------- list --------

export interface PromotionListFilters {
  q: string;
  kind: PromotionKind | "";
  status: PromotionStatus | "";
  phase: PromotionPhase | "";
  from: string;
  to: string;
  page: number;
}

export const PROMOTIONS_PAGE_SIZE = 20;

export function usePromotionsListQuery(filters: PromotionListFilters) {
  return useQuery({
    queryKey: [...adminPromotionsQueryKey, "list", filters],
    queryFn: () =>
      apiGet<{ data: AdminPromotionSummaryDto[]; pagination: PaginationMeta }>(BASE, {
        q: filters.q || undefined,
        kind: filters.kind || undefined,
        status: filters.status || undefined,
        phase: filters.phase || undefined,
        from: filters.from || undefined,
        to: filters.to || undefined,
        page: filters.page,
        limit: PROMOTIONS_PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
  });
}

export function usePromotionQuery(id: string | undefined) {
  return useQuery({
    queryKey: [...adminPromotionsQueryKey, "detail", id],
    queryFn: () => apiGet<AdminPromotionDto>(`${BASE}/${encodeURIComponent(id ?? "")}`),
    enabled: !!id,
    // The wizard keeps its own copy while editing: never refetch under it.
    staleTime: Infinity,
    gcTime: 0,
  });
}

export function usePromotionAuditQuery(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...adminPromotionsQueryKey, "audit", id],
    queryFn: () =>
      apiGet<PromotionAuditEventDto[]>(`${BASE}/${encodeURIComponent(id ?? "")}/audit`),
    enabled: !!id && enabled,
  });
}

// -------- save / actions --------

export function useSavePromotionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: SavePromotionRequest }) =>
      id
        ? apiPut<AdminPromotionDto>(`${BASE}/${encodeURIComponent(id)}`, body)
        : apiPost<AdminPromotionDto>(BASE, body),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: adminPromotionsQueryKey });
    },
  });
}

export type PromotionAction = "activate" | "pause" | "archive" | "duplicate";

export function usePromotionActionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: PromotionAction }) =>
      apiPost<AdminPromotionDto>(`${BASE}/${encodeURIComponent(id)}/${action}`, {}),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: adminPromotionsQueryKey });
    },
  });
}

// -------- preview --------

export interface PromotionPreviewPayload {
  kind: PromotionKind;
  groups: PromotionGroupInput[];
  startsAt: string;
  endsAt: string | null;
  promotionId?: string;
}

export function usePromotionPreviewQuery(payload: PromotionPreviewPayload, enabled: boolean) {
  return useQuery({
    queryKey: [...adminPromotionsQueryKey, "preview", payload],
    queryFn: () => apiPost<PromotionPreviewDto>(`${BASE}/preview`, payload),
    enabled,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
}

// -------- catalog selector --------

export const CATALOG_PAGE_SIZE = 24;
export const BY_IDS_CHUNK = 500;

export function usePromotionCatalogQuery(filters: PromotionCatalogQuery, enabled: boolean) {
  return useQuery({
    queryKey: [...adminPromotionsQueryKey, "catalog", filters],
    queryFn: () =>
      apiGet<PromotionCatalogPageDto>(BASE + "/catalog", {
        q: filters.q || undefined,
        sku: filters.sku || undefined,
        modelCode: filters.modelCode || undefined,
        brandId: filters.brandId || undefined,
        categoryId: filters.categoryId || undefined,
        color: filters.color || undefined,
        colors: filters.colors?.length ? filters.colors : undefined,
        materials: filters.materials?.length ? filters.materials : undefined,
        brandIds: filters.brandIds?.length ? filters.brandIds : undefined,
        categoryIds: filters.categoryIds?.length ? filters.categoryIds : undefined,
        minPrice: filters.minPrice,
        maxPrice: filters.maxPrice,
        availability: filters.availability || undefined,
        page: filters.page,
        pageSize: CATALOG_PAGE_SIZE,
      }),
    enabled,
    placeholderData: keepPreviousData,
  });
}

/** RF-22. Colors and materials grouped by the API (key, label, counts). Opening
 * and closing a selector never asks again: fresh for 5 minutes. */
export function usePromotionFacetsQuery() {
  return useQuery({
    // Own key, outside adminPromotionsQueryKey: saving a promotion does not
    // change the catalog colors, so it must not refetch them (5 min cache).
    queryKey: ["admin", "promotion-catalog-facets"],
    queryFn: () => apiGet<PromotionCatalogFacetsDto>(BASE + "/catalog/facets"),
    staleTime: 5 * 60_000,
  });
}

/** Every variant id matching the filters (the API caps it and says so). */
export function fetchCatalogIds(filters: PromotionCatalogQuery): Promise<PromotionCatalogIdsDto> {
  const { page: _page, pageSize: _pageSize, ...rest } = filters;
  return apiPost<PromotionCatalogIdsDto>(`${BASE}/catalog/ids`, { filters: rest });
}

/** Rows of specific variants (the API takes at most 500 per request). */
export async function fetchCatalogRowsByIds(
  variantIds: readonly string[],
): Promise<PromotionCatalogRowDto[]> {
  const rows: PromotionCatalogRowDto[] = [];
  for (let start = 0; start < variantIds.length; start += BY_IDS_CHUNK) {
    const chunk = variantIds.slice(start, start + BY_IDS_CHUNK);
    const response = await apiPost<{ rows: PromotionCatalogRowDto[] }>(`${BASE}/catalog/by-ids`, {
      variantIds: chunk,
    });
    rows.push(...response.rows);
  }
  return rows;
}

// -------- bank transfer (order detail) --------

export function useConfirmTransferMutation(orderNumber: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (reference: string) =>
      apiPost<AdminOrderDetailDto>(
        `/api/admin/orders/${encodeURIComponent(orderNumber)}/confirm-transfer`,
        { reference },
      ),
    onSuccess: (detail) => {
      queryClient.setQueryData([...adminOrdersQueryKey, "detail", orderNumber], detail);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: adminOrdersQueryKey });
      void queryClient.invalidateQueries({ queryKey: ["admin", "products"] });
    },
  });
}
