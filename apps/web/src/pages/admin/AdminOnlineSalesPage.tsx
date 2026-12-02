import { useId, useState } from "react";
import type {
  OnlineOrdersLockedBy,
  OnlineSalesEventDto,
  OnlineSalesReasonCode,
  OnlineSalesStateDto,
} from "@soluciones-opticas/shared";
import { SeoHead } from "../../components/ui/SeoHead";
import { ApiClientError } from "../../services/api-client";
import {
  useOnlineSalesQuery,
  useUpdateOnlineSalesMutation,
} from "../../services/queries/admin-online-sales";
import { ConfirmDialog } from "./promotions/ConfirmDialog";

// RF-18 (ADR-0038): «Ventas online». The card says what the shop does right
// now, who changed it and when, and lets an admin pause or resume. Resuming
// is refused while the server configuration or the safety barrier closes
// the shop: the admin switch never overrides them.

const REASONS: Array<{ code: OnlineSalesReasonCode; label: string }> = [
  { code: "MAINTENANCE", label: "Mantenimiento" },
  { code: "PRICE_REVIEW", label: "Revisión de precios" },
  { code: "STOCK_REVIEW", label: "Revisión de stock" },
  { code: "PAYMENT_ISSUE", label: "Problema con los pagos" },
  { code: "SECURITY", label: "Seguridad" },
  { code: "OTHER", label: "Otro motivo" },
];
const reasonLabel = (code: OnlineSalesReasonCode | null) =>
  REASONS.find((r) => r.code === code)?.label ?? "Sin motivo";

const NOTE_MAX = 200;
const FIELD =
  "w-full rounded-md border border-border bg-surface-muted px-3 py-2 text-sm text-text placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";

const formatWhen = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "short" }).format(
        new Date(iso),
      )
    : "—";

interface StatusView {
  label: string;
  detail: string;
  tone: "open" | "paused" | "locked";
}

function statusOf(state: OnlineSalesStateDto): StatusView {
  if (state.open) {
    return { label: "Abiertas", detail: "Los compradores pueden confirmar pedidos.", tone: "open" };
  }
  const by: OnlineOrdersLockedBy | null = state.lockedBy;
  if (by === "ENV_LOCK") {
    return {
      label: "Bloqueadas por la configuración del servidor",
      detail:
        "El servidor está configurado sin ventas online. Este panel no puede reabrirlas: hay que cambiar la configuración del servidor.",
      tone: "locked",
    };
  }
  if (by === "SAFETY_BREAKER") {
    return {
      label: "Bloqueadas por una barrera de seguridad",
      detail:
        "El sistema cerró las ventas por seguridad. Este panel no puede reabrirlas: hay que revisarlo con quien administra el servidor.",
      tone: "locked",
    };
  }
  return {
    label: "Pausadas por administración",
    detail: "Nadie puede confirmar pedidos nuevos hasta que reanudes las ventas.",
    tone: "paused",
  };
}

const TONE_CLASS: Record<StatusView["tone"], string> = {
  open: "border-success/40 bg-success/10",
  paused: "border-warning/50 bg-warning/10",
  locked: "border-danger/40 bg-danger/10",
};
const TONE_TEXT: Record<StatusView["tone"], string> = {
  open: "text-success",
  paused: "text-warning",
  locked: "text-danger",
};

function HistoryItem({ event }: { event: OnlineSalesEventDto }) {
  return (
    <li className="rounded-md border border-border p-3 text-sm">
      <p className="font-semibold text-text">
        {event.action === "PAUSE" ? "Pausó las ventas" : "Reanudó las ventas"}
        <span className="font-normal text-text-muted">
          {" "}
          · {formatWhen(event.createdAt)} · {event.actor?.name ?? "Usuario eliminado"}
        </span>
      </p>
      {event.action === "PAUSE" && (
        <p className="mt-1 text-text-muted">Motivo: {reasonLabel(event.reasonCode)}</p>
      )}
      {event.note && <p className="mt-1 break-words text-text">«{event.note}»</p>}
    </li>
  );
}

function OnlineSalesCard({
  state,
  onReload,
}: {
  state: OnlineSalesStateDto;
  onReload: () => void;
}) {
  const update = useUpdateOnlineSalesMutation();
  const noteId = useId();
  const reasonId = useId();
  const noteCountId = useId();
  const resumeHelpId = useId();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [reason, setReason] = useState<OnlineSalesReasonCode | "">("");
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<"conflict" | "locked" | "other" | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const status = statusOf(state);
  const resuming = state.adminPaused;
  const lockedFromServer = state.lockedBy === "ENV_LOCK" || state.lockedBy === "SAFETY_BREAKER";
  const resumeBlocked = resuming && lockedFromServer;

  function close() {
    setDialogOpen(false);
    setReason("");
    setNote("");
  }

  function confirm() {
    if (!resuming && reason === "") return;
    setProblem(null);
    setDone(null);
    const trimmed = note.trim();
    update.mutate(
      resuming
        ? { paused: false, expectedVersion: state.version, confirm: true }
        : {
            paused: true,
            expectedVersion: state.version,
            confirm: true,
            reasonCode: reason as OnlineSalesReasonCode,
            ...(trimmed ? { note: trimmed } : {}),
          },
      {
        onSuccess: () => {
          setDone(resuming ? "Las ventas online se reanudaron." : "Las ventas online se pausaron.");
          close();
        },
        onError: (error) => {
          close();
          if (error instanceof ApiClientError && error.code === "VERSION_CONFLICT") {
            setProblem("conflict");
          } else if (error instanceof ApiClientError && error.code === "ONLINE_ORDERS_LOCKED") {
            setProblem("locked");
            onReload();
          } else {
            setProblem("other");
          }
        },
      },
    );
  }

  return (
    <section
      aria-labelledby="online-sales-heading"
      className={`space-y-4 rounded-lg border p-5 ${TONE_CLASS[status.tone]}`}
    >
      <div>
        <h3 id="online-sales-heading" className="text-sm font-medium text-text-muted">
          Estado de las ventas online
        </h3>
        <p className={`mt-1 font-display text-2xl font-semibold ${TONE_TEXT[status.tone]}`}>
          {status.label}
        </p>
        <p className="mt-1 text-sm text-text">{status.detail}</p>
      </div>

      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-text-muted">Último cambio</dt>
          <dd className="font-medium text-text">{formatWhen(state.updatedAt)}</dd>
        </div>
        <div>
          <dt className="text-text-muted">Cambiado por</dt>
          <dd className="font-medium text-text">{state.updatedBy?.name ?? "—"}</dd>
        </div>
        <div>
          <dt className="text-text-muted">Motivo de la pausa</dt>
          <dd className="font-medium text-text">
            {state.adminPaused ? reasonLabel(state.reasonCode) : "—"}
          </dd>
        </div>
      </dl>
      {state.adminPaused && state.note && (
        <p className="break-words text-sm text-text">Nota: «{state.note}»</p>
      )}

      <div>
        <button
          type="button"
          onClick={() => {
            // aria-disabled (not disabled): it keeps the keyboard focus and
            // its explanation is read, but it does nothing.
            if (resumeBlocked || update.isPending) return;
            setDone(null);
            setProblem(null);
            setDialogOpen(true);
          }}
          aria-disabled={resumeBlocked || update.isPending}
          aria-describedby={resumeBlocked ? resumeHelpId : undefined}
          className={`min-h-11 rounded-md px-4 py-2.5 text-sm font-semibold text-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 ${
            resuming ? "bg-primary hover:bg-primary-dark" : "bg-danger hover:opacity-90"
          }`}
        >
          {resuming ? "Reanudar ventas" : "Pausar ventas"}
        </button>
        {resumeBlocked && (
          <p id={resumeHelpId} className="mt-2 text-sm text-text">
            No se pueden reanudar desde acá: las ventas siguen cerradas por el servidor aunque
            termine tu pausa.
          </p>
        )}
        {!resuming && lockedFromServer && (
          <p className="mt-2 text-sm text-text-muted">
            Las ventas ya están cerradas por el servidor. Si pausás, la pausa queda registrada y
            seguirá vigente cuando el servidor las habilite.
          </p>
        )}
      </div>

      <div role="status" className="text-sm text-success">
        {done}
      </div>
      {problem && (
        <div role="alert" className="rounded-md border border-danger/40 bg-surface p-3 text-sm">
          <p className="font-medium text-danger">
            {problem === "conflict" &&
              "Otra persona cambió el estado mientras lo mirabas. No se guardó nada: recargá para ver el estado actual."}
            {problem === "locked" &&
              "No se pueden reanudar: las ventas siguen cerradas por el servidor. No se cambió nada."}
            {problem === "other" && "No pudimos guardar el cambio. Intentá de nuevo en un momento."}
          </p>
          {problem !== "locked" && (
            <button
              type="button"
              onClick={() => {
                setProblem(null);
                onReload();
              }}
              className="mt-2 min-h-11 rounded-md border border-border px-3 py-1.5 font-medium text-text hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Recargar el estado actual
            </button>
          )}
        </div>
      )}

      <div>
        <h3 className="text-sm font-semibold text-text">Historial (últimos 20 cambios)</h3>
        {state.history.length === 0 ? (
          <p className="mt-1 text-sm text-text-muted">Todavía no hay cambios registrados.</p>
        ) : (
          <ol className="mt-2 space-y-2">
            {state.history.map((event) => (
              <HistoryItem key={event.id} event={event} />
            ))}
          </ol>
        )}
      </div>

      {dialogOpen && (
        <ConfirmDialog
          title={resuming ? "¿Reanudar las ventas online?" : "¿Pausar las ventas online?"}
          confirmLabel={resuming ? "Reanudar ventas" : "Pausar ventas"}
          tone={resuming ? "primary" : "danger"}
          busy={update.isPending}
          confirmDisabled={!resuming && reason === ""}
          onConfirm={confirm}
          onCancel={close}
        >
          {resuming ? (
            <p>
              Los compradores vuelven a poder confirmar pedidos y pagar los que tienen pendientes.
            </p>
          ) : (
            <>
              <p>
                Nadie podrá confirmar pedidos nuevos ni iniciar pagos. Los carritos, el catálogo y
                los precios siguen funcionando; los pagos ya hechos se registran igual.
              </p>
              <div className="space-y-1">
                <label htmlFor={reasonId} className="block font-medium text-text">
                  Motivo (obligatorio)
                </label>
                <select
                  id={reasonId}
                  value={reason}
                  onChange={(event) => setReason(event.target.value as OnlineSalesReasonCode | "")}
                  className={FIELD}
                >
                  <option value="">Elegí un motivo…</option>
                  {REASONS.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor={noteId} className="block font-medium text-text">
                  Nota (opcional)
                </label>
                <textarea
                  id={noteId}
                  value={note}
                  maxLength={NOTE_MAX}
                  rows={3}
                  aria-describedby={noteCountId}
                  onChange={(event) => setNote(event.target.value)}
                  className={FIELD}
                />
                <p id={noteCountId} className="text-xs text-text-muted">
                  {note.length}/{NOTE_MAX}. No escribas datos personales de compradores.
                </p>
              </div>
            </>
          )}
        </ConfirmDialog>
      )}
    </section>
  );
}

export function AdminOnlineSalesPage() {
  const query = useOnlineSalesQuery();
  return (
    <div className="space-y-5">
      <SeoHead noIndex title="Ventas online — Administración" />
      <h2 className="font-display text-xl font-semibold text-text">Ventas online</h2>
      <p className="max-w-prose text-sm text-text-muted">
        Pausá las compras online si hace falta (por ejemplo, para revisar precios). El catálogo, los
        precios y el carrito siguen funcionando; los compradores ven un aviso y pueden consultar por
        WhatsApp.
      </p>
      {query.isLoading && <p className="text-sm text-text-muted">Cargando…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-danger">
          No pudimos cargar el estado de las ventas online.
        </p>
      )}
      {query.data && <OnlineSalesCard state={query.data} onReload={() => void query.refetch()} />}
    </div>
  );
}
