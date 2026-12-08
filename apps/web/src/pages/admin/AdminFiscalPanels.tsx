import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type {
  AdminFiscalOrderDto,
  FiscalCsvSeparator,
  ManualInvoiceReference,
  ManualInvoiceRevisionDto,
} from "@soluciones-opticas/shared";
import { ApiClientError } from "../../services/api-client";
import {
  useFiscalCapabilities,
  useFiscalExportMutation,
  useFiscalExports,
  useFiscalOrder,
  useFiscalOrderMutation,
  useFiscalPending,
  useFiscalPendingOrders,
} from "../../services/queries/admin-fiscal";
import { formatPrice } from "../../lib/format-price";
import { formatOrderDate, formatOrderDateTime } from "../../lib/format-date";
import {
  FISCAL_BLOCK_MESSAGES,
  FISCAL_STATUS_LABELS,
  REVISION_LABELS,
  voucherLabel,
} from "./fiscal-labels";
import { ORDER_LABELS } from "./order-labels";

const fieldClass =
  "rounded-md border border-border bg-surface-muted px-2 py-1.5 text-sm text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";
const buttonClass =
  "rounded-md border border-border px-3 py-2 text-sm font-medium text-text hover:bg-surface-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60";
const primaryClass =
  "rounded-md bg-primary px-4 py-2 text-sm font-semibold text-surface hover:bg-primary-dark focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60";
const labelClass = "grid gap-1 text-sm font-medium text-text";

function errorMessage(error: unknown) {
  return error instanceof ApiClientError ? error.message : "No se pudo completar la operación.";
}

export function NoFiscalPermission() {
  return (
    <p className="rounded-md border border-border bg-surface-muted p-3 text-sm text-text-muted">
      Tu cuenta de administración no tiene permiso para ver ni registrar datos fiscales. Pedile a
      quien administra el sistema que habilite tu usuario.
    </p>
  );
}

function Pager({
  page,
  totalPages,
  onPage,
  label,
}: {
  page: number;
  totalPages: number;
  onPage: (page: number) => void;
  label: string;
}) {
  if (totalPages <= 1) return null;
  return (
    <nav aria-label={label} className="mt-3 flex items-center gap-3 text-sm">
      <button
        type="button"
        className={buttonClass}
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        Anterior
      </button>
      <span className="text-text-muted">
        Página {page} de {totalPages}
      </span>
      <button
        type="button"
        className={buttonClass}
        disabled={page >= totalPages}
        onClick={() => onPage(page + 1)}
      >
        Siguiente
      </button>
    </nav>
  );
}

interface ReferenceFormProps {
  idPrefix: string;
  voucherTypes: number[];
  initial?: AdminFiscalOrderDto["reference"];
  submitLabel: string;
  pending: boolean;
  onSubmit: (value: ManualInvoiceReference) => void;
  onCancel?: () => void;
}

function ReferenceForm({
  idPrefix,
  voucherTypes,
  initial,
  submitLabel,
  pending,
  onSubmit,
  onCancel,
}: ReferenceFormProps) {
  const types =
    initial && !voucherTypes.includes(initial.voucherType)
      ? [initial.voucherType, ...voucherTypes]
      : voucherTypes;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onSubmit({
      voucherType: Number(form.get("voucherType")),
      pointOfSale: Number(form.get("pointOfSale")),
      number: Number(form.get("number")),
      issuedOn: String(form.get("issuedOn")),
      note: String(form.get("note") ?? "").trim() || null,
    });
  }
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
      <label className={labelClass} htmlFor={`${idPrefix}-type`}>
        Tipo de comprobante
        <select
          id={`${idPrefix}-type`}
          name="voucherType"
          required
          defaultValue={initial?.voucherType ?? ""}
          className={fieldClass}
        >
          <option value="" disabled>
            Elegí el tipo
          </option>
          {types.map((code) => (
            <option key={code} value={code}>
              {voucherLabel(code)}
            </option>
          ))}
        </select>
      </label>
      <label className={labelClass} htmlFor={`${idPrefix}-pos`}>
        Punto de venta
        <input
          id={`${idPrefix}-pos`}
          className={fieldClass}
          name="pointOfSale"
          type="number"
          inputMode="numeric"
          required
          min="1"
          max="99999"
          step="1"
          defaultValue={initial?.pointOfSale}
        />
      </label>
      <label className={labelClass} htmlFor={`${idPrefix}-number`}>
        Número
        <input
          id={`${idPrefix}-number`}
          className={fieldClass}
          name="number"
          type="number"
          inputMode="numeric"
          required
          min="1"
          max="99999999"
          step="1"
          defaultValue={initial?.number}
        />
      </label>
      <label className={labelClass} htmlFor={`${idPrefix}-date`}>
        Fecha de emisión
        <input
          id={`${idPrefix}-date`}
          className={fieldClass}
          name="issuedOn"
          type="date"
          required
          defaultValue={initial?.issuedOn}
        />
      </label>
      <label className={`${labelClass} sm:col-span-2`} htmlFor={`${idPrefix}-note`}>
        Nota (opcional)
        <textarea
          id={`${idPrefix}-note`}
          className={fieldClass}
          name="note"
          rows={2}
          maxLength={500}
          defaultValue={initial?.note ?? ""}
          aria-describedby={`${idPrefix}-note-help`}
        />
        <span id={`${idPrefix}-note-help`} className="text-xs font-normal text-text-muted">
          No cargues datos del comprador. Hasta 500 caracteres.
        </span>
      </label>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button className={primaryClass} type="submit" disabled={pending}>
          {submitLabel}
        </button>
        {onCancel && (
          <button className={buttonClass} type="button" onClick={onCancel}>
            Cancelar
          </button>
        )}
      </div>
    </form>
  );
}

function describe(values: ManualInvoiceRevisionDto["next"] | null) {
  if (!values) return "—";
  const parts = [
    `tipo ${values.voucherType}`,
    `punto ${values.pointOfSale}`,
    `n.º ${values.number}`,
    `${values.issuedOn}`,
  ];
  if (values.note) parts.push(`nota: ${values.note}`);
  if (values.voidReason) parts.push(`motivo: ${values.voidReason}`);
  return parts.join(", ");
}

function RevisionList({ revisions }: { revisions: ManualInvoiceRevisionDto[] }) {
  if (revisions.length === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium text-text">
        Historial del comprobante ({revisions.length})
      </summary>
      <ol className="mt-2 space-y-2">
        {revisions.map((revision, index) => (
          <li
            key={`${revision.createdAt}-${index}`}
            className="rounded-md border border-border p-2"
          >
            <p className="font-medium text-text">
              {REVISION_LABELS[revision.action]} · {formatOrderDateTime(revision.createdAt)}
              {revision.actorEmail ? ` · ${revision.actorEmail}` : ""}
            </p>
            {revision.previous && (
              <p className="text-text-muted">Antes: {describe(revision.previous)}</p>
            )}
            <p className="text-text-muted">Después: {describe(revision.next)}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function AdminFiscalOrderPanel({ orderNumber }: { orderNumber: string }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"view" | "edit" | "void">("view");
  const caps = useFiscalCapabilities();
  const allowed = caps.data?.fiscalAccess === true;
  const data = useFiscalOrder(orderNumber, open && allowed);
  const save = useFiscalOrderMutation(orderNumber);
  const voucherTypes = caps.data?.voucherTypes ?? [];
  const order = data.data;

  function run(action: Parameters<typeof save.mutate>[0]) {
    save.mutate(action, { onSuccess: () => setMode("view") });
  }

  return (
    <section
      aria-labelledby="fiscal-heading"
      className="space-y-3 rounded-lg border border-border p-4"
    >
      <h2 id="fiscal-heading" className="font-semibold">
        Datos fiscales
      </h2>
      {caps.isLoading && <p role="status">Verificando permisos…</p>}
      {caps.isError && <p>No se pudo verificar el permiso fiscal. {errorMessage(caps.error)}</p>}
      {caps.data && !allowed && <NoFiscalPermission />}
      {allowed && !open && (
        <button className={buttonClass} type="button" onClick={() => setOpen(true)}>
          Consultar datos fiscales
        </button>
      )}
      {open && allowed && data.isLoading && <p role="status">Cargando datos fiscales…</p>}
      {data.isError && <p role="alert">{errorMessage(data.error)}</p>}
      {order && (
        <>
          <p className="font-medium" role="status">
            {FISCAL_STATUS_LABELS[order.status]}
          </p>
          <dl className="grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="text-text-muted">Estado del pedido</dt>
            <dd>{ORDER_LABELS[order.orderStatus]}</dd>
            <dt className="text-text-muted">Comprobante solicitado</dt>
            <dd>{order.requested ? "Sí" : "No"}</dd>
            <dt className="text-text-muted">Nombre fiscal</dt>
            <dd>{order.name ?? "Sin informar"}</dd>
            <dt className="text-text-muted">CUIT o DNI</dt>
            <dd>{order.taxId ?? "Sin informar"}</dd>
            <dt className="text-text-muted">Domicilio fiscal</dt>
            <dd>{order.address ?? "Sin informar"}</dd>
            <dt className="text-text-muted">Tipo de documento</dt>
            <dd>{order.docType ?? "Sin informar"}</dd>
            <dt className="text-text-muted">Condición IVA</dt>
            <dd>{order.ivaConditionCode ?? "Sin informar"}</dd>
          </dl>

          {order.blockReason && (
            <p className="rounded-md border border-border bg-surface-muted p-3 text-sm">
              {FISCAL_BLOCK_MESSAGES[order.blockReason]}
            </p>
          )}

          {order.reference && mode === "view" && (
            <div className="space-y-2 text-sm">
              <p>
                {voucherLabel(order.reference.voucherType)}, punto de venta{" "}
                {order.reference.pointOfSale}, número {order.reference.number} · emitido el{" "}
                {order.reference.issuedOn}
              </p>
              {order.reference.note && (
                <p className="text-text-muted">Nota: {order.reference.note}</p>
              )}
              {order.canModify && (
                <div className="flex flex-wrap gap-2">
                  <button className={buttonClass} type="button" onClick={() => setMode("edit")}>
                    Corregir comprobante
                  </button>
                  <button className={buttonClass} type="button" onClick={() => setMode("void")}>
                    Anular comprobante
                  </button>
                </div>
              )}
            </div>
          )}

          {order.reference && order.canModify && mode === "edit" && (
            <ReferenceForm
              idPrefix="fiscal-edit"
              voucherTypes={voucherTypes}
              initial={order.reference}
              submitLabel="Guardar corrección"
              pending={save.isPending}
              onCancel={() => setMode("view")}
              onSubmit={(value) => {
                const before = order.reference!;
                const changes: Partial<ManualInvoiceReference> = {};
                if (value.voucherType !== before.voucherType)
                  changes.voucherType = value.voucherType;
                if (value.pointOfSale !== before.pointOfSale)
                  changes.pointOfSale = value.pointOfSale;
                if (value.number !== before.number) changes.number = value.number;
                if (value.issuedOn !== before.issuedOn) changes.issuedOn = value.issuedOn;
                if ((value.note ?? null) !== (before.note ?? null))
                  changes.note = value.note ?? null;
                run({ kind: "correct", input: changes });
              }}
            />
          )}

          {order.reference && order.canModify && mode === "void" && (
            <form
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
                run({ kind: "void", reason });
              }}
            >
              <p className="text-sm">
                Al anular, el comprobante queda guardado con su motivo y el pedido vuelve a
                pendiente. El número queda libre para registrarlo otra vez.
              </p>
              <label className={labelClass} htmlFor="fiscal-void-reason">
                Motivo de la anulación
                <textarea
                  id="fiscal-void-reason"
                  className={fieldClass}
                  name="reason"
                  rows={2}
                  required
                  minLength={3}
                  maxLength={300}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button className={primaryClass} type="submit" disabled={save.isPending}>
                  Confirmar anulación
                </button>
                <button className={buttonClass} type="button" onClick={() => setMode("view")}>
                  Cancelar
                </button>
              </div>
            </form>
          )}

          {order.voided && (
            <p className="text-sm text-text-muted">
              Comprobante anulado el {formatOrderDateTime(order.voided.at)}. Motivo:{" "}
              {order.voided.reason}
            </p>
          )}

          {order.canRegister && (
            <div className="space-y-2">
              <p className="text-sm">
                Registrá los datos del comprobante ya emitido en tu sistema fiscal. Esta pantalla no
                emite comprobantes.
              </p>
              <ReferenceForm
                idPrefix="fiscal-new"
                voucherTypes={voucherTypes}
                submitLabel="Registrar comprobante ya emitido"
                pending={save.isPending}
                onSubmit={(value) => run({ kind: "register", input: value })}
              />
            </div>
          )}

          <RevisionList revisions={order.revisions} />
          {save.isError && <p role="alert">{errorMessage(save.error)}</p>}
        </>
      )}
    </section>
  );
}

export function AdminFiscalSection() {
  const caps = useFiscalCapabilities();
  const allowed = caps.data?.fiscalAccess === true;
  const [page, setPage] = useState(1);
  const [exportsPage, setExportsPage] = useState(1);
  const counter = useFiscalPending(allowed);
  const pending = useFiscalPendingOrders(page, allowed);
  const history = useFiscalExports(exportsPage, allowed);
  const download = useFiscalExportMutation();

  return (
    <section
      aria-labelledby="fiscal-section-heading"
      className="my-4 space-y-4 rounded-lg border border-border p-4"
    >
      <h2 id="fiscal-section-heading" className="font-semibold">
        Comprobantes externos
      </h2>
      {caps.isLoading && <p role="status">Verificando permisos…</p>}
      {caps.isError && <p>No se pudo verificar el permiso fiscal. {errorMessage(caps.error)}</p>}
      {caps.data && !allowed && <NoFiscalPermission />}
      {allowed && (
        <>
          {!caps.data!.manualRegistrationEnabled && (
            <p className="rounded-md border border-border bg-surface-muted p-3 text-sm">
              {FISCAL_BLOCK_MESSAGES.ARCA_ACTIVE} Podés seguir consultando los pendientes y
              exportando.
            </p>
          )}
          <p role="status" aria-live="polite" className="text-sm font-medium text-text">
            {counter.isLoading && "Cargando pendientes…"}
            {counter.isError && "No se pudo cargar el contador de pendientes."}
            {counter.data && `Pedidos pagados sin comprobante: ${counter.data.pending}`}
          </p>

          <div>
            <h3 className="text-sm font-semibold text-text">Pedidos pagados sin comprobante</h3>
            {pending.isError && <p role="alert">{errorMessage(pending.error)}</p>}
            {pending.data && pending.data.data.length === 0 && (
              <p className="mt-2 text-sm text-text-muted">No hay pedidos pendientes.</p>
            )}
            {pending.data && pending.data.data.length > 0 && (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[480px] border-collapse text-left text-sm">
                  <caption className="sr-only">Pedidos pagados sin comprobante</caption>
                  <thead>
                    <tr className="border-b border-border text-text-muted">
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Pedido
                      </th>
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Pagado
                      </th>
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Total
                      </th>
                      <th scope="col" className="py-2 font-medium">
                        Pidió comprobante
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {pending.data.data.map((order) => (
                      <tr key={order.orderNumber} className="border-b border-border">
                        <td className="py-2 pr-4">
                          <Link
                            to={`/admin/orders/${encodeURIComponent(order.orderNumber)}`}
                            className="font-medium text-primary hover:underline"
                          >
                            {order.orderNumber}
                          </Link>
                        </td>
                        <td className="py-2 pr-4">{formatOrderDateTime(order.paidAt)}</td>
                        <td className="py-2 pr-4">{formatPrice(order.grandTotal)}</td>
                        <td className="py-2">{order.invoiceRequested ? "Sí" : "No"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Pager
                  label="Páginas de pedidos pendientes"
                  page={page}
                  totalPages={pending.data.pagination.totalPages}
                  onPage={setPage}
                />
              </div>
            )}
          </div>

          <form
            className="flex flex-wrap items-end gap-3"
            aria-label="Exportar pedidos para el contador"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              download.mutate({
                from: String(form.get("from")),
                to: String(form.get("to")),
                separator: String(form.get("separator")) as FiscalCsvSeparator,
              });
            }}
          >
            <label className={labelClass}>
              Desde
              <input className={fieldClass} name="from" type="date" required />
            </label>
            <label className={labelClass}>
              Hasta
              <input className={fieldClass} name="to" type="date" required />
            </label>
            <label className={labelClass}>
              Separador de columnas
              <select className={fieldClass} name="separator" defaultValue="comma">
                <option value="comma">Coma (,)</option>
                <option value="semicolon">Punto y coma (;) para Excel en español</option>
              </select>
            </label>
            <button className={buttonClass} disabled={download.isPending} type="submit">
              Descargar CSV fiscal
            </button>
          </form>
          {download.isError && <p role="alert">{errorMessage(download.error)}</p>}

          <div>
            <h3 className="text-sm font-semibold text-text">Historial de exportaciones</h3>
            {history.isError && <p role="alert">{errorMessage(history.error)}</p>}
            {history.data && history.data.data.length === 0 && (
              <p className="mt-2 text-sm text-text-muted">Todavía no se exportó nada.</p>
            )}
            {history.data && history.data.data.length > 0 && (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[480px] border-collapse text-left text-sm">
                  <caption className="sr-only">Exportaciones fiscales realizadas</caption>
                  <thead>
                    <tr className="border-b border-border text-text-muted">
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Fecha
                      </th>
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Quién
                      </th>
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Período
                      </th>
                      <th scope="col" className="py-2 font-medium">
                        Filas
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.data.data.map((row) => (
                      <tr key={row.id} className="border-b border-border">
                        <td className="py-2 pr-4">{formatOrderDateTime(row.createdAt)}</td>
                        <td className="py-2 pr-4">{row.actorEmail ?? "—"}</td>
                        <td className="py-2 pr-4">
                          {formatOrderDate(`${row.rangeFrom}T12:00:00-03:00`)} al{" "}
                          {formatOrderDate(`${row.rangeTo}T12:00:00-03:00`)}
                        </td>
                        <td className="py-2">{row.rowCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Pager
                  label="Páginas del historial de exportaciones"
                  page={exportsPage}
                  totalPages={history.data.pagination.totalPages}
                  onPage={setExportsPage}
                />
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
