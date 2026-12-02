import { Link, useParams } from "react-router-dom";
import { SeoHead } from "../../../components/ui/SeoHead";
import {
  usePromotionAuditQuery,
  usePromotionQuery,
} from "../../../services/queries/admin-promotions";
import { auditActionLabel, summarizeAudit } from "./promotion-audit-format";
import { formatArgentina } from "./promotion-format";

export function AdminPromotionHistoryPage() {
  const { id } = useParams();
  const promotion = usePromotionQuery(id);
  const audit = usePromotionAuditQuery(id, true);

  return (
    <div className="space-y-5">
      <SeoHead noIndex title="Historial de la promoción — Administración" />
      <Link
        to={id ? `/admin/promotions/${id}` : "/admin/promotions"}
        className="text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        ← Volver a la promoción
      </Link>
      <h2 className="font-display text-xl font-semibold text-text">
        Historial{promotion.data ? ` — ${promotion.data.name}` : ""}
      </h2>
      <p className="text-sm text-text-muted">
        Quién cambió qué y cuándo (hora de Argentina). Es un registro: no se puede editar.
      </p>

      {audit.isPending && <p className="text-sm text-text-muted">Cargando…</p>}
      {audit.isError && (
        <p role="alert" className="text-sm text-danger">
          No pudimos cargar el historial. Intentá de nuevo en unos minutos.
        </p>
      )}
      {audit.data && audit.data.length === 0 && (
        <p className="text-sm text-text-muted">Todavía no hay movimientos registrados.</p>
      )}
      {audit.data && audit.data.length > 0 && (
        <ol aria-label="Historial de cambios" className="space-y-3">
          {audit.data.map((event) => {
            const lines = summarizeAudit(event.summary);
            return (
              <li key={event.id} className="rounded-lg border border-border bg-surface p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-semibold text-text">{auditActionLabel(event.action)}</p>
                  <time dateTime={event.createdAt} className="text-sm text-text-muted">
                    {formatArgentina(event.createdAt)}
                  </time>
                </div>
                <p className="text-sm text-text-muted">Por {event.actorEmail ?? "el sistema"}</p>
                {lines.length > 0 && (
                  <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-text">
                    {lines.map((line) => (
                      <li key={line} className="break-words">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
