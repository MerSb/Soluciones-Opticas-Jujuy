import type {
  PromotionGroupInput,
  PromotionKind,
  PromotionPhase,
  PromotionStatus,
  PromotionTargetType,
} from "@soluciones-opticas/shared";

// Wording and pure helpers of the promotions panel (docs/PROMOCIONES.md §9).
// Nothing here computes a price: the API does.

/** Percentages Roberto may enable (docs/PROMOCIONES.md §1, proposal). */
export const DISCOUNT_PRESETS = [5, 10, 15, 20, 25, 30, 40, 50] as const;

export const KIND_LABELS: Record<PromotionKind, string> = {
  PERCENTAGE: "Porcentaje",
  FIXED_AMOUNT: "Importe fijo",
  TWO_FOR_ONE: "2x1",
};

export const KIND_HELP: Record<PromotionKind, string> = {
  PERCENTAGE: "Un porcentaje de descuento sobre el precio de cada anteojo elegido.",
  FIXED_AMOUNT: "Un importe en pesos que se descuenta de cada anteojo elegido.",
  TWO_FOR_ONE:
    "Llevando dos anteojos elegidos, se paga el de mayor precio y el de menor precio sale gratis. Con una cantidad impar, el del medio paga completo. Ambos descuentan stock.",
};

export const STATUS_LABELS: Record<PromotionStatus, string> = {
  DRAFT: "Borrador",
  ACTIVE: "Activa",
  PAUSED: "Pausada",
  ARCHIVED: "Archivada",
};

export const PHASE_LABELS: Record<PromotionPhase, string> = {
  DRAFT: "Borrador",
  SCHEDULED: "Programada",
  RUNNING: "Vigente",
  PAUSED: "Pausada",
  ENDED: "Finalizada",
  ARCHIVED: "Archivada",
};

export const PHASE_TONE: Record<PromotionPhase, string> = {
  DRAFT: "border-border bg-surface-muted text-text-muted",
  SCHEDULED: "border-primary/40 bg-primary/10 text-primary",
  RUNNING: "border-success/40 bg-success/10 text-success",
  PAUSED: "border-warning/50 bg-warning/10 text-text",
  ENDED: "border-border bg-surface-muted text-text-muted",
  ARCHIVED: "border-border bg-surface-muted text-text-muted",
};

const moneyFormatter = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});

export function formatMoney(value: number): string {
  return moneyFormatter.format(value);
}

export function formatPercent(value: number): string {
  return `${new Intl.NumberFormat("es-AR", { maximumFractionDigits: 2 }).format(value)} %`;
}

export function formatValues(kind: PromotionKind, values: readonly number[]): string {
  if (kind === "TWO_FOR_ONE") return "2x1";
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.map((v) => (kind === "PERCENTAGE" ? formatPercent(v) : formatMoney(v))).join(" · ");
}

// -------- percentages --------

/** null = valid. At most 2 decimals, 0 < x < 100. */
export function validatePercentText(text: string): string | null {
  const value = text.trim().replace(",", ".");
  // Range first: «-5» or «150» say what the bound is, not «decimals».
  if (/^-?\d+(\.\d+)?$/.test(value)) {
    const n = Number(value);
    if (!(n > 0 && n < 100)) return "Tiene que ser mayor que 0 y menor que 100.";
  }
  if (!/^\d+(\.\d{1,2})?$/.test(value)) {
    return "Ingresá un número con hasta 2 decimales.";
  }
  return null;
}

export function parsePercent(text: string): number | null {
  const value = text.trim().replace(",", ".");
  if (value === "" || validatePercentText(value) !== null) return null;
  return Number(value);
}

/** Errors for the two custom percentages (index 0 and 1). */
export function validateCustomPercents(
  texts: readonly [string, string],
): [string | null, string | null] {
  const errors: [string | null, string | null] = [null, null];
  const parsed = texts.map((text) => (text.trim() === "" ? null : parsePercent(text)));
  texts.forEach((text, index) => {
    if (text.trim() === "") return;
    const own = validatePercentText(text);
    if (own) {
      errors[index as 0 | 1] = own;
      return;
    }
    const n = parsed[index] as number;
    if ((DISCOUNT_PRESETS as readonly number[]).includes(n)) {
      errors[index as 0 | 1] = `${formatPercent(n)} ya es una de las opciones fijas.`;
      return;
    }
    const other = parsed[index === 0 ? 1 : 0];
    if (other !== null && other === n) {
      errors[index as 0 | 1] = "Los dos descuentos personalizados no pueden ser iguales.";
    }
  });
  return errors;
}

/** null = valid. Amount in pesos, > 0, at most 2 decimals. */
export function validateAmountText(text: string): string | null {
  const value = text.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return "Ingresá un importe con hasta 2 decimales.";
  if (!(Number(value) > 0)) return "El importe tiene que ser mayor que 0.";
  return null;
}

// -------- Argentina time (America/Argentina/Buenos_Aires = UTC−3, no DST) --------

const AR_OFFSET_MS = 3 * 60 * 60 * 1000;

/** «2026-12-01» + «09:30» in Argentina → ISO UTC. null when invalid. */
export function argentinaToIso(date: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const instant = new Date(`${date}T${time}:00-03:00`);
  return Number.isNaN(instant.getTime()) ? null : instant.toISOString();
}

/** ISO UTC → { date, time } as wall-clock in Argentina. */
export function isoToArgentina(iso: string): { date: string; time: string } {
  const shifted = new Date(new Date(iso).getTime() - AR_OFFSET_MS).toISOString();
  return { date: shifted.slice(0, 10), time: shifted.slice(11, 16) };
}

const argentinaFormatter = new Intl.DateTimeFormat("es-AR", {
  timeZone: "America/Argentina/Buenos_Aires",
  dateStyle: "medium",
  timeStyle: "short",
});

export function formatArgentina(iso: string): string {
  return argentinaFormatter.format(new Date(iso));
}

// -------- selection (per group) --------

/** What one group will reach. `variants` maps variantId → productId;
 * `wholeProducts` are products chosen with «todas las variantes». */
export interface GroupSelection {
  variants: Record<string, string>;
  wholeProducts: Record<string, true>;
}

export const EMPTY_SELECTION: GroupSelection = { variants: {}, wholeProducts: {} };

export function selectionCounts(selection: GroupSelection): {
  variants: number;
  products: number;
  wholeProducts: number;
} {
  const products = new Set<string>(Object.values(selection.variants));
  for (const id of Object.keys(selection.wholeProducts)) products.add(id);
  return {
    variants: Object.keys(selection.variants).length,
    products: products.size,
    wholeProducts: Object.keys(selection.wholeProducts).length,
  };
}

export function selectionIsEmpty(selection: GroupSelection): boolean {
  return (
    Object.keys(selection.variants).length === 0 &&
    Object.keys(selection.wholeProducts).length === 0
  );
}

export function selectionCounterText(selection: GroupSelection): string {
  const { variants, products, wholeProducts } = selectionCounts(selection);
  const base = `${variants} ${variants === 1 ? "variante" : "variantes"} de ${products} ${products === 1 ? "producto seleccionadas" : "productos seleccionadas"}`;
  return wholeProducts > 0
    ? `${base} (incluye ${wholeProducts} ${wholeProducts === 1 ? "producto completo" : "productos completos"}: todas sus variantes)`
    : base;
}

/** Targets sent to the API: PRODUCT for whole products, VARIANT for the
 * remaining variants. */
export function selectionToTargets(
  selection: GroupSelection,
): { type: PromotionTargetType; targetId: string }[] {
  const targets: { type: PromotionTargetType; targetId: string }[] = [];
  for (const productId of Object.keys(selection.wholeProducts)) {
    targets.push({ type: "PRODUCT", targetId: productId });
  }
  for (const [variantId, productId] of Object.entries(selection.variants)) {
    if (!selection.wholeProducts[productId]) targets.push({ type: "VARIANT", targetId: variantId });
  }
  return targets;
}

export type GroupValue = { percentOff: number } | { amountOff: number } | Record<string, never>;

export interface WizardGroup {
  /** "p:10" for a percentage, "single" for amount / 2x1. */
  key: string;
  value: GroupValue;
  selection: GroupSelection;
  /** Targets the wizard cannot represent (brand, category, exclusions…):
   * kept as they came and saved unchanged. */
  passthrough: PromotionGroupInput["targets"];
}

export function toGroupInput(group: WizardGroup): PromotionGroupInput {
  const value = group.value as { percentOff?: number; amountOff?: number };
  return {
    ...(value.percentOff !== undefined ? { percentOff: value.percentOff } : {}),
    ...(value.amountOff !== undefined ? { amountOff: value.amountOff } : {}),
    targets: [...selectionToTargets(group.selection), ...group.passthrough],
  };
}

/** Variants chosen in more than one group, with the groups involved —
 * computed locally so the warning is immediate (the API re-checks). */
export function localOverlaps(
  groups: readonly WizardGroup[],
  labelOf: (group: WizardGroup) => string,
): { variantId: string; labels: string[] }[] {
  const seen = new Map<string, string[]>();
  for (const group of groups) {
    for (const variantId of Object.keys(group.selection.variants)) {
      seen.set(variantId, [...(seen.get(variantId) ?? []), labelOf(group)]);
    }
  }
  return [...seen.entries()]
    .filter(([, labels]) => labels.length > 1)
    .map(([variantId, labels]) => ({ variantId, labels }));
}
