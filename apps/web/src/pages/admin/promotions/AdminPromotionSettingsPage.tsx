import { useState } from "react";
import { Link } from "react-router-dom";
import type { CommercialSettingsDto } from "@soluciones-opticas/shared";
import { SeoHead } from "../../../components/ui/SeoHead";
import { ApiClientError } from "../../../services/api-client";
import {
  usePromotionSettingsQuery,
  useUpdatePromotionSettingsMutation,
} from "../../../services/queries/admin-promotions";
import {
  DISCOUNT_PRESETS,
  formatPercent,
  parsePercent,
  validateCustomPercents,
  validatePercentText,
} from "./promotion-format";

const FIELD =
  "rounded-md border border-border bg-surface-muted px-3 py-2 text-sm text-text placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";

const numberText = (value: number | null) =>
  value === null ? "" : String(value).replace(".", ",");

function SettingsForm({
  settings,
  onReload,
}: {
  settings: CommercialSettingsDto;
  onReload: () => void;
}) {
  const save = useUpdatePromotionSettingsMutation();
  const [presets, setPresets] = useState<number[]>(settings.enabledPresets);
  const [custom, setCustom] = useState<[string, string]>([
    numberText(settings.customPercent1),
    numberText(settings.customPercent2),
  ]);
  const [transferEnabled, setTransferEnabled] = useState(settings.transfer.enabled);
  const [transferPercent, setTransferPercent] = useState(numberText(settings.transfer.percentOff));
  const [instEnabled, setInstEnabled] = useState(settings.installments.enabled);
  const [instMax, setInstMax] = useState(settings.installments.maxInstallments ?? 3);
  const [instInterestFree, setInstInterestFree] = useState(settings.installments.interestFree);
  const [instDiscounted, setInstDiscounted] = useState(settings.installments.appliesToDiscounted);
  const [instNote, setInstNote] = useState(settings.installments.note ?? "");
  const [instVerified, setInstVerified] = useState(settings.installments.verifiedAt !== null);
  const [saved, setSaved] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const customErrors = validateCustomPercents(custom);
  const transferError =
    transferEnabled && validatePercentText(transferPercent)
      ? validatePercentText(transferPercent)
      : null;
  const hasErrors = customErrors.some(Boolean) || transferError !== null;

  function togglePreset(value: number) {
    setSaved(false);
    setPresets((current) =>
      current.includes(value)
        ? current.filter((p) => p !== value)
        : [...current, value].sort((a, b) => a - b),
    );
  }

  function submit() {
    if (hasErrors) return;
    setSaved(false);
    setConflict(false);
    setFailure(null);
    save.mutate(
      {
        enabledPresets: presets,
        customPercent1: parsePercent(custom[0]),
        customPercent2: parsePercent(custom[1]),
        transfer: {
          enabled: transferEnabled,
          percentOff: transferEnabled ? parsePercent(transferPercent) : null,
        },
        installments: {
          enabled: instEnabled,
          maxInstallments: instEnabled ? instMax : null,
          interestFree: instInterestFree,
          verified: instVerified,
          verificationNote: settings.installments.verificationNote,
          appliesToDiscounted: instDiscounted,
          note: instNote.trim() === "" ? null : instNote.trim(),
        },
        expectedVersion: settings.version,
      },
      {
        onSuccess: () => setSaved(true),
        onError: (error) => {
          if (error instanceof ApiClientError && error.status === 409) setConflict(true);
          else setFailure(error instanceof ApiClientError ? error.message : "No pudimos guardar.");
        },
      },
    );
  }

  return (
    <form
      className="space-y-8"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <p
        role="note"
        className="rounded-md border border-primary/30 bg-primary/5 p-3 text-sm text-text"
      >
        <strong>Ninguna opción crea ni activa una promoción.</strong> Acá solo elegís qué
        porcentajes se ofrecen al armar una; las promociones se crean y se activan aparte.
      </p>

      <fieldset className="space-y-3">
        <legend className="text-base font-semibold text-text">Porcentajes disponibles</legend>
        <p className="text-sm text-text-muted">
          Tocá los que quieras tener a mano. Podés elegir varios.
        </p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {DISCOUNT_PRESETS.map((value) => {
            const on = presets.includes(value);
            return (
              <button
                key={value}
                type="button"
                aria-pressed={on}
                onClick={() => togglePreset(value)}
                className={`rounded-lg border px-3 py-3 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  on
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-surface text-text hover:bg-surface-muted"
                }`}
              >
                {value} %
                <span className="block text-xs font-normal">
                  {on ? "Disponible" : "No disponible"}
                </span>
              </button>
            );
          })}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {([0, 1] as const).map((index) => (
            <div key={index}>
              <label className="flex flex-col gap-1 text-sm text-text">
                Descuento personalizado {index + 1}
                <input
                  type="text"
                  inputMode="decimal"
                  value={custom[index]}
                  placeholder="Ej.: 12,5"
                  aria-invalid={customErrors[index] !== null}
                  aria-describedby={customErrors[index] ? `custom-error-${index}` : undefined}
                  onChange={(event) => {
                    setSaved(false);
                    setCustom((current) => {
                      const next: [string, string] = [current[0], current[1]];
                      next[index] = event.target.value;
                      return next;
                    });
                  }}
                  className={`${FIELD} max-w-40`}
                />
              </label>
              {customErrors[index] && (
                <p id={`custom-error-${index}`} role="alert" className="mt-1 text-sm text-danger">
                  {customErrors[index]}
                </p>
              )}
            </div>
          ))}
        </div>
        <p className="text-xs text-text-muted">
          Mayor que 0 y menor que 100, hasta 2 decimales. Vacío = sin personalizado.
        </p>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-base font-semibold text-text">Transferencia bancaria</legend>
        <label className="flex items-center gap-2 text-sm text-text">
          <input
            type="checkbox"
            checked={transferEnabled}
            onChange={(event) => {
              setSaved(false);
              setTransferEnabled(event.target.checked);
            }}
            className="h-4 w-4 accent-primary"
          />
          Ofrecer descuento por pagar con transferencia
        </label>
        {transferEnabled && (
          <div>
            <label className="flex flex-col gap-1 text-sm text-text">
              Porcentaje por transferencia (confirmado: 20 %)
              <input
                type="text"
                inputMode="decimal"
                value={transferPercent}
                aria-invalid={transferError !== null}
                onChange={(event) => {
                  setSaved(false);
                  setTransferPercent(event.target.value);
                }}
                className={`${FIELD} max-w-40`}
              />
            </label>
            {transferError && (
              <p role="alert" className="mt-1 text-sm text-danger">
                {transferError}
              </p>
            )}
          </div>
        )}
        <p className="text-xs text-text-muted">
          No se acumula con otra promoción: el comprador recibe el mayor de los dos beneficios.
        </p>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-base font-semibold text-text">Cuotas</legend>
        <label className="flex items-center gap-2 text-sm text-text">
          <input
            type="checkbox"
            checked={instEnabled}
            onChange={(event) => {
              setSaved(false);
              setInstEnabled(event.target.checked);
            }}
            className="h-4 w-4 accent-primary"
          />
          Mostrar cuotas en la tienda
        </label>
        {instEnabled && (
          <div className="space-y-3 rounded-md border border-border p-3">
            <label className="flex flex-col gap-1 text-sm text-text">
              Máximo de cuotas
              <select
                value={instMax}
                onChange={(event) => {
                  setSaved(false);
                  setInstMax(Number(event.target.value));
                }}
                className={`${FIELD} max-w-40`}
              >
                {[1, 2, 3].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm text-text">
              <input
                type="checkbox"
                checked={instInterestFree}
                onChange={(event) => {
                  setSaved(false);
                  setInstInterestFree(event.target.checked);
                }}
                className="h-4 w-4 accent-primary"
              />
              Sin interés
            </label>
            <label className="flex items-center gap-2 text-sm text-text">
              <input
                type="checkbox"
                checked={instDiscounted}
                onChange={(event) => {
                  setSaved(false);
                  setInstDiscounted(event.target.checked);
                }}
                className="h-4 w-4 accent-primary"
              />
              También aplican a productos rebajados
            </label>
            <label className="flex flex-col gap-1 text-sm text-text">
              Nota para el comprador (opcional)
              <input
                type="text"
                value={instNote}
                maxLength={200}
                onChange={(event) => {
                  setSaved(false);
                  setInstNote(event.target.value);
                }}
                className={FIELD}
              />
            </label>
            <label className="flex items-start gap-2 text-sm text-text">
              <input
                type="checkbox"
                checked={instVerified}
                onChange={(event) => {
                  setSaved(false);
                  setInstVerified(event.target.checked);
                }}
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              Verifiqué en mi cuenta de Mercado Pago que estas cuotas son sin interés para el
              comercio
            </label>
            {!instVerified && (
              <p className="text-xs text-text-muted">
                Mientras no lo marques, las cuotas no se muestran en la tienda.
              </p>
            )}
          </div>
        )}
      </fieldset>

      {conflict && (
        <div role="alert" className="rounded-md border border-danger/40 bg-danger/5 p-3 text-sm">
          <p className="font-medium text-danger">
            Otra persona cambió esta configuración mientras la editabas. No se guardó nada.
          </p>
          <button
            type="button"
            onClick={onReload}
            className="mt-2 rounded-md border border-border px-3 py-1.5 font-medium text-text hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Recargar la configuración actual
          </button>
        </div>
      )}
      {failure && (
        <p role="alert" className="text-sm text-danger">
          {failure}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={save.isPending || hasErrors}
          className="rounded-md bg-primary px-4 py-2.5 text-sm font-semibold text-surface hover:bg-primary-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
        >
          Guardar configuración
        </button>
        <span role="status" className="text-sm text-success">
          {saved && "Configuración guardada. No se activó ninguna promoción."}
        </span>
      </div>
      <p className="text-xs text-text-muted">
        Disponibles ahora:{" "}
        {presets.length === 0 ? "ninguno" : presets.map((p) => formatPercent(p)).join(", ")}.
      </p>
    </form>
  );
}

export function AdminPromotionSettingsPage() {
  const query = usePromotionSettingsQuery();
  // A new key rebuilds the form from the server's current values (reload after a 409).
  const [formKey, setFormKey] = useState(0);
  return (
    <div className="space-y-5">
      <SeoHead noIndex title="Configuración de descuentos — Administración" />
      <Link to="/admin/promotions" className="text-sm font-medium text-primary hover:underline">
        ← Promociones y descuentos
      </Link>
      <h2 className="font-display text-xl font-semibold text-text">Configuración de descuentos</h2>
      {query.isLoading && <p className="text-sm text-text-muted">Cargando…</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-danger">
          No pudimos cargar la configuración.
        </p>
      )}
      {query.data && (
        <SettingsForm
          key={formKey}
          settings={query.data}
          onReload={() => void query.refetch().then(() => setFormKey((k) => k + 1))}
        />
      )}
    </div>
  );
}
