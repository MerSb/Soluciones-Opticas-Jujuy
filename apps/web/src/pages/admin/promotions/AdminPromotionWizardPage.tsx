import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type {
  AdminPromotionDto,
  PromotionConflictDto,
  PromotionKind,
} from "@soluciones-opticas/shared";
import { SeoHead } from "../../../components/ui/SeoHead";
import { ApiClientError } from "../../../services/api-client";
import {
  fetchCatalogRowsByIds,
  usePromotionActionMutation,
  usePromotionPreviewQuery,
  usePromotionQuery,
  usePromotionSettingsQuery,
  useSavePromotionMutation,
} from "../../../services/queries/admin-promotions";
import { ConfirmDialog } from "./ConfirmDialog";
import { PromotionConflictList } from "./PromotionConflictList";
import { PromotionPreviewTable } from "./PromotionPreviewTable";
import { VariantBulkSelector } from "./VariantBulkSelector";
import {
  argentinaToIso,
  EMPTY_SELECTION,
  formatArgentina,
  formatMoney,
  formatPercent,
  isoToArgentina,
  KIND_HELP,
  KIND_LABELS,
  localOverlaps,
  selectionCounterText,
  selectionCounts,
  selectionIsEmpty,
  toGroupInput,
  validateAmountText,
  type GroupSelection,
  type WizardGroup,
} from "./promotion-format";

// Create / edit a promotion in six steps (docs/PROMOCIONES.md §9). Every
// step keeps its data when you move around; nothing is saved until the
// last step, and activating is an explicit, confirmed action.

const FIELD =
  "rounded-md border border-border bg-surface-muted px-3 py-2 text-sm text-text placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";
const BTN =
  "rounded-md border border-border px-4 py-2 text-sm font-medium text-text hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60";
const PRIMARY =
  "rounded-md bg-primary px-4 py-2 text-sm font-semibold text-surface hover:bg-primary-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60";

const STEPS = ["Tipo", "Descuento", "Anteojos", "Revisión", "Vigencia", "Resumen"] as const;
const SINGLE = "single";

interface WizardInit {
  id: string | null;
  version: number | null;
  status: AdminPromotionDto["status"] | null;
  kind: PromotionKind | null;
  name: string;
  publicLabel: string;
  description: string;
  percents: number[];
  amountText: string;
  selections: Record<string, GroupSelection>;
  passthrough: Record<string, WizardGroup["passthrough"]>;
  startDate: string;
  startTime: string;
  noEnd: boolean;
  endDate: string;
  endTime: string;
}

function blankInit(): WizardInit {
  const today = isoToArgentina(new Date().toISOString()).date;
  return {
    id: null,
    version: null,
    status: null,
    kind: null,
    name: "",
    publicLabel: "",
    description: "",
    percents: [],
    amountText: "",
    selections: {},
    passthrough: {},
    startDate: today,
    startTime: "00:00",
    noEnd: true,
    endDate: today,
    endTime: "23:59",
  };
}

async function initFromPromotion(promotion: AdminPromotionDto): Promise<WizardInit> {
  const init = blankInit();
  init.id = promotion.id;
  init.version = promotion.version;
  init.status = promotion.status;
  init.kind = promotion.kind;
  init.name = promotion.name;
  init.publicLabel = promotion.publicLabel ?? "";
  init.description = promotion.description ?? "";
  const start = isoToArgentina(promotion.startsAt);
  init.startDate = start.date;
  init.startTime = start.time;
  if (promotion.endsAt) {
    const end = isoToArgentina(promotion.endsAt);
    init.noEnd = false;
    init.endDate = end.date;
    init.endTime = end.time;
  }
  // Which product each chosen variant belongs to, for the counters.
  const variantIds = promotion.groups.flatMap((g) =>
    g.targets.filter((t) => t.type === "VARIANT" && !t.excluded).map((t) => t.targetId),
  );
  const rows = await fetchCatalogRowsByIds(variantIds);
  const productOf = new Map(rows.map((row) => [row.variantId, row.productId]));
  for (const group of promotion.groups) {
    const key =
      promotion.kind === "PERCENTAGE" && group.percentOff !== null
        ? `p:${group.percentOff}`
        : SINGLE;
    const selection: GroupSelection = { variants: {}, wholeProducts: {} };
    const passthrough: WizardGroup["passthrough"] = [];
    for (const target of group.targets) {
      if (target.excluded) {
        passthrough.push({ type: target.type, targetId: target.targetId, excluded: true });
      } else if (target.type === "PRODUCT") {
        selection.wholeProducts[target.targetId] = true;
      } else if (target.type === "VARIANT" && productOf.has(target.targetId)) {
        selection.variants[target.targetId] = productOf.get(target.targetId) as string;
      } else {
        passthrough.push({ type: target.type, targetId: target.targetId });
      }
    }
    init.selections[key] = selection;
    init.passthrough[key] = passthrough;
    if (key.startsWith("p:") && group.percentOff !== null) init.percents.push(group.percentOff);
    if (promotion.kind === "FIXED_AMOUNT" && group.amountOff !== null) {
      init.amountText = String(group.amountOff).replace(".", ",");
    }
  }
  init.percents.sort((a, b) => a - b);
  return init;
}

function groupLabel(group: WizardGroup, kind: PromotionKind | null): string {
  const value = group.value as { percentOff?: number; amountOff?: number };
  if (value.percentOff !== undefined) return formatPercent(value.percentOff);
  if (value.amountOff !== undefined) return formatMoney(value.amountOff);
  return kind === "TWO_FOR_ONE" ? "2x1" : "Importe fijo";
}

function Wizard({ init }: { init: WizardInit }) {
  const navigate = useNavigate();
  const settings = usePromotionSettingsQuery();
  const save = useSavePromotionMutation();
  const act = usePromotionActionMutation();

  const [step, setStep] = useState(1);
  const [maxStep, setMaxStep] = useState(init.id ? 6 : 1);
  const [selectorMounted, setSelectorMounted] = useState(false);
  const [kind, setKind] = useState<PromotionKind | null>(init.kind);
  const [name, setName] = useState(init.name);
  const [publicLabel, setPublicLabel] = useState(init.publicLabel);
  const [description, setDescription] = useState(init.description);
  const [percents, setPercents] = useState<number[]>(init.percents);
  const [amountText, setAmountText] = useState(init.amountText);
  const [selections, setSelections] = useState(init.selections);
  const [activeKey, setActiveKey] = useState<string>(
    init.percents[0] !== undefined ? `p:${init.percents[0]}` : SINGLE,
  );
  const [startDate, setStartDate] = useState(init.startDate);
  const [startTime, setStartTime] = useState(init.startTime);
  const [noEnd, setNoEnd] = useState(init.noEnd);
  const [endDate, setEndDate] = useState(init.endDate);
  const [endTime, setEndTime] = useState(init.endTime);
  const [confirmActivate, setConfirmActivate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveConflicts, setSaveConflicts] = useState<PromotionConflictDto[]>([]);
  // Used only when the start date is not valid yet, so the preview has a
  // stable instant to ask with.
  const [fallbackStart] = useState(() => new Date().toISOString());

  // Percentages offered: the ones enabled in settings + custom ones, plus any
  // the promotion being edited already uses.
  const offered = useMemo(() => {
    const list = new Set<number>(settings.data?.enabledPresets ?? []);
    for (const custom of [settings.data?.customPercent1, settings.data?.customPercent2]) {
      if (custom !== null && custom !== undefined) list.add(custom);
    }
    for (const p of percents) list.add(p);
    return [...list].sort((a, b) => a - b);
  }, [settings.data, percents]);

  const amountError = kind === "FIXED_AMOUNT" ? validateAmountText(amountText) : null;
  const amountValue =
    amountError === null && amountText.trim() !== "" ? Number(amountText.replace(",", ".")) : null;

  const groups: WizardGroup[] = useMemo(() => {
    const make = (key: string, value: WizardGroup["value"]): WizardGroup => ({
      key,
      value,
      selection: selections[key] ?? EMPTY_SELECTION,
      passthrough: kind === init.kind ? (init.passthrough[key] ?? []) : [],
    });
    if (kind === "PERCENTAGE") return percents.map((p) => make(`p:${p}`, { percentOff: p }));
    if (kind === "FIXED_AMOUNT")
      return [make(SINGLE, amountValue !== null ? { amountOff: amountValue } : {})];
    if (kind === "TWO_FOR_ONE") return [make(SINGLE, {})];
    return [];
  }, [kind, percents, amountValue, selections, init.passthrough, init.kind]);

  const labelOf = (group: WizardGroup) => groupLabel(group, kind);

  const activeGroup = groups.find((g) => g.key === activeKey) ?? groups[0];
  const takenElsewhere = useMemo(() => {
    const taken: Record<string, string> = {};
    for (const group of groups) {
      if (group.key === activeGroup?.key) continue;
      for (const variantId of Object.keys(group.selection.variants))
        taken[variantId] = groupLabel(group, kind);
    }
    return taken;
  }, [groups, activeGroup?.key, kind]);
  const overlaps = useMemo(
    () => localOverlaps(groups, (group) => groupLabel(group, kind)),
    [groups, kind],
  );

  const startsAt = argentinaToIso(startDate, startTime);
  const endsAt = noEnd ? null : argentinaToIso(endDate, endTime);
  const datesError = !startsAt
    ? "Elegí la fecha y la hora de inicio."
    : !noEnd && !endsAt
      ? "Elegí la fecha y la hora de fin, o marcá «Sin fecha de fin»."
      : endsAt && new Date(endsAt) <= new Date(startsAt)
        ? "El fin tiene que ser posterior al inicio."
        : null;

  const groupsReady =
    groups.length > 0 &&
    groups.every((g) => !selectionIsEmpty(g.selection) || g.passthrough.some((t) => !t.excluded));
  const valueReady =
    kind === "PERCENTAGE"
      ? percents.length > 0
      : kind === "FIXED_AMOUNT"
        ? amountError === null
        : kind === "TWO_FOR_ONE";

  const previewPayload = {
    kind: kind ?? "PERCENTAGE",
    groups: groups.map(toGroupInput),
    startsAt: startsAt ?? fallbackStart,
    endsAt,
    ...(init.id ? { promotionId: init.id } : {}),
  };
  const preview = usePromotionPreviewQuery(
    previewPayload,
    step >= 4 && kind !== null && valueReady && groupsReady,
  );
  const previewReady = !!preview.data && !preview.isFetching && !preview.isError;
  const conflictCount = (preview.data?.conflicts.length ?? 0) + overlaps.length;

  const blocker: string | null =
    step === 1
      ? !kind
        ? "Elegí un tipo de promoción."
        : name.trim() === ""
          ? "Escribí un nombre para identificarla."
          : null
      : step === 2
        ? !valueReady
          ? kind === "PERCENTAGE"
            ? "Elegí al menos un porcentaje."
            : "Ingresá un importe válido."
          : null
        : step === 3
          ? !groupsReady
            ? "Cada grupo necesita al menos un anteojo seleccionado."
            : null
          : step === 4
            ? conflictCount > 0
              ? "Hay anteojos repetidos o en otra promoción. Sacalos de la selección para seguir."
              : !previewReady
                ? "Esperá a que termine la revisión."
                : null
            : step === 5
              ? datesError
              : null;

  function goTo(target: number) {
    setStep(target);
    setMaxStep((m) => Math.max(m, target));
    if (target === 3) setSelectorMounted(true);
  }

  function togglePercent(value: number) {
    setPercents((current) => {
      const next = current.includes(value)
        ? current.filter((p) => p !== value)
        : [...current, value].sort((a, b) => a - b);
      if (!next.includes(Number(activeKey.slice(2))))
        setActiveKey(next[0] !== undefined ? `p:${next[0]}` : SINGLE);
      return next;
    });
  }

  function pickKind(next: PromotionKind) {
    if (next === kind) return;
    setKind(next);
    // Selections belong to a group of the previous kind: start clean.
    setSelections({});
    setActiveKey(SINGLE);
    setPercents([]);
  }

  const canActivate = init.status === null || init.status === "DRAFT" || init.status === "PAUSED";
  const busy = save.isPending || act.isPending;

  async function submit(activate: boolean) {
    if (!kind || !startsAt || conflictCount > 0 || !previewReady) return;
    setError(null);
    setSaveConflicts([]);
    try {
      const saved = await save.mutateAsync({
        id: init.id ?? undefined,
        body: {
          name: name.trim(),
          publicLabel: publicLabel.trim() || null,
          description: description.trim() || null,
          kind,
          startsAt,
          endsAt,
          groups: groups.map(toGroupInput),
          ...(init.id ? { expectedVersion: init.version ?? undefined } : {}),
        },
      });
      if (activate) await act.mutateAsync({ id: saved.id, action: "activate" });
      void navigate("/admin/promotions", {
        state: {
          notice: activate
            ? `«${saved.name}» se guardó y quedó activa.`
            : `«${saved.name}» se guardó como borrador. No se activó.`,
        },
      });
    } catch (err) {
      setConfirmActivate(false);
      if (err instanceof ApiClientError && err.code === "PROMOTION_CONFLICTS") {
        setSaveConflicts(
          (err.details as { conflicts?: PromotionConflictDto[] } | undefined)?.conflicts ?? [],
        );
        setError(
          "Se guardó, pero no se pudo activar: hay anteojos en otra promoción vigente en esas fechas.",
        );
      } else if (err instanceof ApiClientError && err.status === 409) {
        setError(
          "Otra persona modificó esta promoción mientras la editabas. Volvé a abrirla para ver la versión actual.",
        );
      } else {
        setError(err instanceof ApiClientError ? err.message : "No pudimos guardar la promoción.");
      }
    }
  }

  const totalCounts = groups.reduce(
    (acc, g) => {
      const c = selectionCounts(g.selection);
      return { variants: acc.variants + c.variants, products: acc.products + c.products };
    },
    { variants: 0, products: 0 },
  );

  return (
    <div className="space-y-5">
      <Link to="/admin/promotions" className="text-sm font-medium text-primary hover:underline">
        ← Promociones y descuentos
      </Link>
      <h2 className="font-display text-xl font-semibold text-text">
        {init.id ? "Editar promoción" : "Nueva promoción"}
      </h2>
      {init.id && (
        <Link
          to={`/admin/promotions/${init.id}/history`}
          className="inline-block text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Ver historial de cambios
        </Link>
      )}

      <ol aria-label="Pasos" className="flex flex-wrap gap-2">
        {STEPS.map((label, index) => {
          const number = index + 1;
          const reachable = number <= maxStep;
          return (
            <li key={label}>
              <button
                type="button"
                disabled={!reachable}
                aria-current={step === number ? "step" : undefined}
                onClick={() => goTo(number)}
                className={`rounded-full border px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
                  step === number
                    ? "border-primary bg-primary text-surface"
                    : number < step || reachable
                      ? "border-primary/40 text-primary hover:bg-primary/10"
                      : "border-border text-text-muted"
                }`}
              >
                {number}. {label}
              </button>
            </li>
          );
        })}
      </ol>

      <section aria-label={`Paso ${step}: ${STEPS[step - 1]}`} className="space-y-4">
        {step === 1 && (
          <div className="space-y-4">
            <fieldset className="space-y-2">
              <legend className="text-base font-semibold text-text">
                ¿Qué tipo de promoción es?
              </legend>
              <div className="grid gap-3 md:grid-cols-3">
                {(Object.keys(KIND_LABELS) as PromotionKind[]).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={kind === option}
                    onClick={() => pickKind(option)}
                    className={`rounded-lg border p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      kind === option
                        ? "border-primary bg-primary/10"
                        : "border-border hover:bg-surface-muted"
                    }`}
                  >
                    <span className="block text-base font-semibold text-text">
                      {KIND_LABELS[option]}
                    </span>
                    <span className="mt-1 block text-sm text-text-muted">{KIND_HELP[option]}</span>
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="flex flex-col gap-1 text-sm text-text">
                Nombre (solo lo ves vos)
                <input
                  type="text"
                  value={name}
                  maxLength={120}
                  onChange={(e) => setName(e.target.value)}
                  className={FIELD}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm text-text">
                Etiqueta para el comprador (opcional)
                <input
                  type="text"
                  value={publicLabel}
                  maxLength={60}
                  onChange={(e) => setPublicLabel(e.target.value)}
                  className={FIELD}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm text-text md:col-span-2">
                Descripción interna (opcional)
                <textarea
                  value={description}
                  maxLength={500}
                  rows={2}
                  onChange={(e) => setDescription(e.target.value)}
                  className={FIELD}
                />
              </label>
            </div>
          </div>
        )}

        {step === 2 && kind === "PERCENTAGE" && (
          <fieldset className="space-y-3">
            <legend className="text-base font-semibold text-text">Elegí los porcentajes</legend>
            <p className="text-sm text-text-muted">
              Podés elegir varios: cada porcentaje es un grupo con sus propios anteojos (por ejemplo
              10 % a unos y 20 % a otros).
            </p>
            {settings.isLoading && <p className="text-sm text-text-muted">Cargando…</p>}
            {offered.length === 0 && !settings.isLoading && (
              <p
                role="note"
                className="rounded-md border border-warning/50 bg-warning/10 p-3 text-sm text-text"
              >
                Todavía no hay porcentajes disponibles.{" "}
                <Link
                  to="/admin/promotions/settings"
                  className="font-medium text-primary underline"
                >
                  Elegilos en la configuración de descuentos
                </Link>
                .
              </p>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {offered.map((value) => {
                const on = percents.includes(value);
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={on}
                    onClick={() => togglePercent(value)}
                    className={`rounded-lg border px-3 py-3 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      on
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-surface text-text hover:bg-surface-muted"
                    }`}
                  >
                    {formatPercent(value)}
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}
        {step === 2 && kind === "FIXED_AMOUNT" && (
          <div className="space-y-2">
            <label className="flex flex-col gap-1 text-sm text-text">
              Importe a descontar por anteojo (en pesos)
              <input
                type="text"
                inputMode="decimal"
                value={amountText}
                aria-invalid={amountText !== "" && amountError !== null}
                onChange={(e) => setAmountText(e.target.value)}
                className={`${FIELD} max-w-48`}
              />
            </label>
            {amountText !== "" && amountError && (
              <p role="alert" className="text-sm text-danger">
                {amountError}
              </p>
            )}
          </div>
        )}
        {step === 2 && kind === "TWO_FOR_ONE" && (
          <div className="rounded-md border border-border p-4 text-sm text-text">
            <p className="font-semibold">El 2x1 no lleva valor.</p>
            <p className="mt-1 text-text-muted">{KIND_HELP.TWO_FOR_ONE}</p>
          </div>
        )}

        {selectorMounted && (
          <div hidden={step !== 3} className="space-y-3">
            <h3 className="text-base font-semibold text-text">Elegí los anteojos</h3>
            {groups.length > 1 && (
              <div
                role="tablist"
                aria-label="Asignar a"
                className="flex flex-wrap items-center gap-2"
              >
                <span className="text-sm text-text-muted">Asignar a:</span>
                {groups.map((group) => {
                  const selected = group.key === activeGroup?.key;
                  return (
                    <button
                      key={group.key}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setActiveKey(group.key)}
                      className={`rounded-full border px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                        selected
                          ? "border-primary bg-primary text-surface"
                          : "border-border text-text hover:bg-surface-muted"
                      }`}
                    >
                      {labelOf(group)} ({selectionCounts(group.selection).variants})
                    </button>
                  );
                })}
              </div>
            )}
            {activeGroup && (
              <VariantBulkSelector
                groupLabel={labelOf(activeGroup)}
                selection={activeGroup.selection}
                takenElsewhere={takenElsewhere}
                onChange={(next) =>
                  setSelections((current) => ({ ...current, [activeGroup.key]: next }))
                }
              />
            )}
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <h3 className="text-base font-semibold text-text">Revisá fotos y precios</h3>
            {preview.isLoading && <p className="text-sm text-text-muted">Calculando…</p>}
            {preview.isError && (
              <p role="alert" className="text-sm text-danger">
                No pudimos calcular la revisión. Probá de nuevo.
              </p>
            )}
            {preview.data && (
              <>
                <p role="status" className="text-sm font-medium text-text">
                  Alcanza {preview.data.variantCount}{" "}
                  {preview.data.variantCount === 1 ? "variante" : "variantes"} de{" "}
                  {preview.data.productCount}{" "}
                  {preview.data.productCount === 1 ? "producto" : "productos"}.
                </p>
                {conflictCount > 0 && (
                  <div
                    role="alert"
                    className="space-y-2 rounded-md border border-danger/40 bg-danger/5 p-3 text-sm"
                  >
                    <p className="font-semibold text-danger">
                      {conflictCount} {conflictCount === 1 ? "conflicto" : "conflictos"}: no se
                      puede guardar ni activar así.
                    </p>
                    {overlaps.length > 0 && (
                      <p>
                        {overlaps.length}{" "}
                        {overlaps.length === 1 ? "variante está" : "variantes están"} en más de un
                        grupo ({[...new Set(overlaps.flatMap((o) => o.labels))].join(", ")}). Volvé
                        al paso 3 y sacala de uno.
                      </p>
                    )}
                    <PromotionConflictList conflicts={preview.data.conflicts} />
                  </div>
                )}
                <PromotionPreviewTable rows={preview.data.rows} kind={kind ?? "PERCENTAGE"} />
                {preview.data.truncated && (
                  <p className="text-xs text-text-muted">
                    Se muestra una muestra; los conteos incluyen todas las variantes.
                  </p>
                )}
              </>
            )}
          </div>
        )}

        {step === 5 && (
          <fieldset className="space-y-4">
            <legend className="text-base font-semibold text-text">
              Vigencia (hora de Argentina)
            </legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-sm text-text">
                Fecha de inicio
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className={FIELD}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm text-text">
                Hora de inicio
                <input
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className={FIELD}
                />
              </label>
            </div>
            <label className="flex items-center gap-2 text-sm text-text">
              <input
                type="checkbox"
                checked={noEnd}
                onChange={(e) => setNoEnd(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              Sin fecha de fin
            </label>
            {!noEnd && (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm text-text">
                  Fecha de fin
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className={FIELD}
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm text-text">
                  Hora de fin
                  <input
                    type="time"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className={FIELD}
                  />
                </label>
              </div>
            )}
            {datesError && (
              <p role="alert" className="text-sm text-danger">
                {datesError}
              </p>
            )}
          </fieldset>
        )}

        {step === 6 && (
          <div className="space-y-4">
            <h3 className="text-base font-semibold text-text">Resumen</h3>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-text-muted">Nombre</dt>
                <dd className="font-medium text-text">{name}</dd>
              </div>
              <div>
                <dt className="text-text-muted">Tipo</dt>
                <dd className="font-medium text-text">{kind ? KIND_LABELS[kind] : "—"}</dd>
              </div>
              <div>
                <dt className="text-text-muted">Descuento</dt>
                <dd className="font-medium text-text">
                  {kind === "TWO_FOR_ONE" ? "2x1" : groups.map(labelOf).join(" · ")}
                </dd>
              </div>
              <div>
                <dt className="text-text-muted">Vigencia</dt>
                <dd className="font-medium text-text">
                  {startsAt ? formatArgentina(startsAt) : "—"}{" "}
                  {endsAt ? `→ ${formatArgentina(endsAt)}` : "→ sin fin"}{" "}
                  <span className="font-normal text-text-muted">(hora de Argentina)</span>
                </dd>
              </div>
            </dl>
            <div>
              <h4 className="text-sm font-semibold text-text">Qué alcanza</h4>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-text">
                {groups.map((group) => (
                  <li key={group.key}>
                    {groups.length > 1 || kind !== "TWO_FOR_ONE" ? `Grupo ${labelOf(group)}: ` : ""}
                    {selectionCounterText(group.selection)}
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-sm text-text-muted">
                En total: {totalCounts.variants} variantes marcadas
                {preview.data
                  ? ` · la revisión alcanza ${preview.data.variantCount} variantes de ${preview.data.productCount} productos`
                  : ""}
                .
              </p>
            </div>
            {preview.data && (
              <div className="space-y-2">
                <h4 className="text-sm font-semibold text-text">
                  Precios anteriores y nuevos (muestra)
                </h4>
                <PromotionPreviewTable
                  rows={preview.data.rows.slice(0, 5)}
                  kind={kind ?? "PERCENTAGE"}
                  allowMore={false}
                  initialCount={5}
                />
              </div>
            )}
            {conflictCount > 0 ? (
              <div
                role="alert"
                className="rounded-md border border-danger/40 bg-danger/5 p-3 text-sm"
              >
                <p className="font-semibold text-danger">
                  Hay {conflictCount} {conflictCount === 1 ? "conflicto" : "conflictos"}. Resolvelos
                  en el paso 3 o 4 antes de guardar.
                </p>
                <PromotionConflictList conflicts={preview.data?.conflicts ?? []} />
              </div>
            ) : (
              <p className="text-sm text-success">Sin conflictos con otras promociones.</p>
            )}
            {error && (
              <div role="alert" className="space-y-2 text-sm">
                <p className="font-medium text-danger">{error}</p>
                <PromotionConflictList conflicts={saveConflicts} />
              </div>
            )}
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                className={BTN}
                disabled={busy || conflictCount > 0 || !previewReady}
                onClick={() => void submit(false)}
              >
                {init.id ? "Guardar cambios" : "Guardar borrador"}
              </button>
              {canActivate && (
                <button
                  type="button"
                  className={PRIMARY}
                  disabled={busy || conflictCount > 0 || !previewReady}
                  onClick={() => setConfirmActivate(true)}
                >
                  {init.status === "PAUSED" ? "Guardar y reactivar" : "Guardar y activar"}
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <button type="button" className={BTN} disabled={step === 1} onClick={() => goTo(step - 1)}>
          Atrás
        </button>
        {blocker && step < 6 && <p className="text-sm text-text-muted">{blocker}</p>}
        {step < 6 && (
          <button
            type="button"
            className={PRIMARY}
            disabled={blocker !== null}
            onClick={() => goTo(step + 1)}
          >
            Continuar
          </button>
        )}
      </div>

      {confirmActivate && (
        <ConfirmDialog
          title="Activar la promoción"
          confirmLabel="Sí, guardar y activar"
          busy={busy}
          onCancel={() => setConfirmActivate(false)}
          onConfirm={() => void submit(true)}
        >
          <p>
            «{name}» se aplicará a {preview.data?.variantCount ?? totalCounts.variants} variantes
            desde {startsAt ? formatArgentina(startsAt) : "la fecha elegida"}. Los compradores van a
            ver los precios nuevos en la tienda.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

export function AdminPromotionWizardPage() {
  const { id } = useParams();
  const promotion = usePromotionQuery(id);
  const [init, setInit] = useState<WizardInit | null>(() => (id ? null : blankInit()));
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    if (!id || !promotion.data) return;
    let cancelled = false;
    initFromPromotion(promotion.data)
      .then((value) => {
        if (!cancelled) setInit(value);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [id, promotion.data]);

  return (
    <div>
      <SeoHead noIndex title="Promoción — Administración" />
      {id && promotion.isError && (
        <p role="alert" className="text-sm text-danger">
          No encontramos esa promoción.
        </p>
      )}
      {loadError && (
        <p role="alert" className="text-sm text-danger">
          No pudimos cargar los anteojos de la promoción.
        </p>
      )}
      {!init && !promotion.isError && !loadError && (
        <p className="text-sm text-text-muted">Cargando…</p>
      )}
      {init && <Wizard key={init.id ?? "new"} init={init} />}
    </div>
  );
}
