import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import type {
  AdminPromotionSummaryDto,
  PromotionConflictDto,
  PromotionKind,
  PromotionPhase,
  PromotionStatus,
} from "@soluciones-opticas/shared";
import { SeoHead } from "../../../components/ui/SeoHead";
import { ApiClientError } from "../../../services/api-client";
import {
  usePromotionActionMutation,
  usePromotionsListQuery,
  type PromotionAction,
  type PromotionListFilters,
} from "../../../services/queries/admin-promotions";
import { ConfirmDialog } from "./ConfirmDialog";
import { PromotionConflictList } from "./PromotionConflictList";
import {
  formatArgentina,
  formatValues,
  KIND_LABELS,
  PHASE_LABELS,
  PHASE_TONE,
  STATUS_LABELS,
} from "./promotion-format";

const FIELD =
  "rounded-md border border-border bg-surface-muted px-3 py-2 text-sm text-text placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";
const BTN =
  "rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60";

const EMPTY_FILTERS: PromotionListFilters = {
  q: "",
  kind: "",
  status: "",
  phase: "",
  from: "",
  to: "",
  page: 1,
};

function availableActions(promotion: AdminPromotionSummaryDto): PromotionAction[] {
  switch (promotion.status) {
    case "DRAFT":
      return ["activate", "duplicate", "archive"];
    case "ACTIVE":
      return ["pause", "duplicate", "archive"];
    case "PAUSED":
      return ["activate", "duplicate", "archive"];
    default:
      return ["duplicate"];
  }
}

function actionLabel(action: PromotionAction, status: PromotionStatus): string {
  if (action === "activate") return status === "PAUSED" ? "Reactivar" : "Activar";
  return { pause: "Pausar", archive: "Archivar", duplicate: "Duplicar" }[action];
}

export function AdminPromotionsPage() {
  const location = useLocation();
  const notice = (location.state as { notice?: string } | null)?.notice ?? null;
  const [filters, setFilters] = useState<PromotionListFilters>(EMPTY_FILTERS);
  const [qDraft, setQDraft] = useState("");
  const query = usePromotionsListQuery(filters);
  const act = usePromotionActionMutation();
  const [archiving, setArchiving] = useState<AdminPromotionSummaryDto | null>(null);
  const [message, setMessage] = useState<string | null>(notice);
  const [conflicts, setConflicts] = useState<PromotionConflictDto[]>([]);
  const [error, setError] = useState<string | null>(null);

  function setFilter<K extends keyof PromotionListFilters>(key: K, value: PromotionListFilters[K]) {
    setFilters((current) => ({
      ...current,
      [key]: value,
      page: key === "page" ? (value as number) : 1,
    }));
  }

  function run(promotion: AdminPromotionSummaryDto, action: PromotionAction) {
    setError(null);
    setConflicts([]);
    setMessage(null);
    act.mutate(
      { id: promotion.id, action },
      {
        onSuccess: () => {
          setArchiving(null);
          setMessage(
            {
              activate: `«${promotion.name}» quedó activa.`,
              pause: `«${promotion.name}» quedó pausada.`,
              archive: `«${promotion.name}» se archivó.`,
              duplicate: `Se creó una copia de «${promotion.name}» como borrador.`,
            }[action],
          );
        },
        onError: (err) => {
          setArchiving(null);
          if (err instanceof ApiClientError && err.code === "PROMOTION_CONFLICTS") {
            const details = err.details as { conflicts?: PromotionConflictDto[] } | undefined;
            setConflicts(details?.conflicts ?? []);
            setError(
              "No se puede activar: hay anteojos que ya están en otra promoción vigente en esas fechas.",
            );
          } else {
            setError(
              err instanceof ApiClientError ? err.message : "No pudimos completar la acción.",
            );
          }
        },
      },
    );
  }

  function onSearch(event: FormEvent) {
    event.preventDefault();
    setFilter("q", qDraft.trim());
  }

  const rows = query.data?.data ?? [];
  const pagination = query.data?.pagination;

  return (
    <div className="space-y-5">
      <SeoHead noIndex title="Promociones — Administración" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-xl font-semibold text-text">Promociones y descuentos</h2>
        <div className="flex flex-wrap gap-2">
          <Link to="/admin/promotions/settings" className={BTN}>
            Configuración de descuentos
          </Link>
          <Link
            to="/admin/promotions/new"
            className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-surface hover:bg-primary-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            Nueva promoción
          </Link>
        </div>
      </div>

      <div role="status" className="text-sm text-success">
        {message}
      </div>
      {error && (
        <div
          role="alert"
          className="space-y-2 rounded-md border border-danger/40 bg-danger/5 p-3 text-sm"
        >
          <p className="font-medium text-danger">{error}</p>
          <PromotionConflictList conflicts={conflicts} />
        </div>
      )}

      <form onSubmit={onSearch} className="flex flex-wrap items-end gap-3" aria-label="Filtros">
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          Buscar por nombre
          <input
            type="search"
            value={qDraft}
            onChange={(event) => setQDraft(event.target.value)}
            placeholder="Nombre de la promoción…"
            className={`${FIELD} w-60`}
          />
        </label>
        <button type="submit" className={BTN}>
          Buscar
        </button>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          Tipo
          <select
            value={filters.kind}
            onChange={(event) => setFilter("kind", event.target.value as PromotionKind | "")}
            className={FIELD}
          >
            <option value="">Todos</option>
            {(Object.keys(KIND_LABELS) as PromotionKind[]).map((kind) => (
              <option key={kind} value={kind}>
                {KIND_LABELS[kind]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          Estado
          <select
            value={filters.phase}
            onChange={(event) => setFilter("phase", event.target.value as PromotionPhase | "")}
            className={FIELD}
          >
            <option value="">Todos</option>
            {(Object.keys(PHASE_LABELS) as PromotionPhase[]).map((phase) => (
              <option key={phase} value={phase}>
                {PHASE_LABELS[phase]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          Desde
          <input
            type="date"
            value={filters.from}
            onChange={(event) => setFilter("from", event.target.value)}
            className={FIELD}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          Hasta
          <input
            type="date"
            value={filters.to}
            onChange={(event) => setFilter("to", event.target.value)}
            className={FIELD}
          />
        </label>
        <button
          type="button"
          className={BTN}
          onClick={() => {
            setQDraft("");
            setFilters(EMPTY_FILTERS);
          }}
        >
          Limpiar filtros
        </button>
      </form>

      {query.isLoading && <p className="text-sm text-text-muted">Cargando…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-danger">
          No pudimos cargar las promociones.
        </p>
      )}
      {query.data && rows.length === 0 && (
        <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-text-muted">
          No hay promociones con estos filtros. Ninguna se activa sola: todas se crean y se activan
          desde acá.
        </p>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="bg-surface-muted text-text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  Nombre
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Tipo
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Estado
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Alcance
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Inicio
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Fin
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Valores
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Acciones
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((promotion) => (
                <tr key={promotion.id} className="border-t border-border align-top">
                  <th scope="row" className="px-3 py-2 text-left font-medium text-text">
                    {promotion.name}
                    {promotion.usedInOrders > 0 && (
                      <span className="block text-xs font-normal text-text-muted">
                        Usada en {promotion.usedInOrders}{" "}
                        {promotion.usedInOrders === 1 ? "pedido" : "pedidos"}
                      </span>
                    )}
                  </th>
                  <td className="px-3 py-2">{KIND_LABELS[promotion.kind]}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${PHASE_TONE[promotion.phase]}`}
                    >
                      {PHASE_LABELS[promotion.phase]}
                    </span>
                    {promotion.status === "ACTIVE" && promotion.phase !== "RUNNING" && (
                      <span className="block text-xs text-text-muted">
                        {STATUS_LABELS[promotion.status]}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {promotion.variantCount}{" "}
                    {promotion.variantCount === 1 ? "variante" : "variantes"} de{" "}
                    {promotion.productCount}{" "}
                    {promotion.productCount === 1 ? "producto" : "productos"}
                  </td>
                  <td className="px-3 py-2">{formatArgentina(promotion.startsAt)}</td>
                  <td className="px-3 py-2">
                    {promotion.endsAt ? formatArgentina(promotion.endsAt) : "Sin fin"}
                  </td>
                  <td className="px-3 py-2">{formatValues(promotion.kind, promotion.values)}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1.5">
                      {promotion.status !== "ARCHIVED" && (
                        <Link
                          to={`/admin/promotions/${promotion.id}`}
                          className={BTN}
                          aria-label={`Editar ${promotion.name}`}
                        >
                          Editar
                        </Link>
                      )}
                      {availableActions(promotion).map((action) => (
                        <button
                          key={action}
                          type="button"
                          disabled={act.isPending}
                          aria-label={`${actionLabel(action, promotion.status)} ${promotion.name}`}
                          className={`${BTN} ${action === "archive" ? "text-danger" : ""}`}
                          onClick={() =>
                            action === "archive" ? setArchiving(promotion) : run(promotion, action)
                          }
                        >
                          {actionLabel(action, promotion.status)}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pagination && pagination.totalPages > 1 && (
        <nav aria-label="Paginación" className="flex items-center justify-center gap-3 text-sm">
          <button
            type="button"
            className={BTN}
            disabled={pagination.page <= 1}
            onClick={() => setFilter("page", pagination.page - 1)}
          >
            Anterior
          </button>
          <span>
            Página {pagination.page} de {pagination.totalPages}
          </span>
          <button
            type="button"
            className={BTN}
            disabled={pagination.page >= pagination.totalPages}
            onClick={() => setFilter("page", pagination.page + 1)}
          >
            Siguiente
          </button>
        </nav>
      )}

      {archiving && (
        <ConfirmDialog
          title={`Archivar «${archiving.name}»`}
          tone="danger"
          confirmLabel="Archivar"
          busy={act.isPending}
          onCancel={() => setArchiving(null)}
          onConfirm={() => run(archiving, "archive")}
        >
          <p>
            Una promoción archivada deja de aplicarse y no se puede volver a activar (sí se puede
            duplicar). Los pedidos ya hechos no cambian.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
