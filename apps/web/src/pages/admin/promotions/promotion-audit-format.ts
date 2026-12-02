import { formatArgentina, formatMoney } from "./promotion-format";

// Readable wording of a promotion's audit trail (docs/PROMOCIONES.md §12).
// The API stores `action` and a free `summary`; unknown values are shown
// plainly instead of hiding them.

const ACTION_LABELS: Record<string, string> = {
  CREATED: "Creó la promoción",
  CREATE: "Creó la promoción",
  UPDATED: "Modificó la promoción",
  UPDATE: "Modificó la promoción",
  ACTIVATED: "Activó la promoción",
  ACTIVATE: "Activó la promoción",
  PAUSED: "Pausó la promoción",
  PAUSE: "Pausó la promoción",
  ARCHIVED: "Archivó la promoción",
  ARCHIVE: "Archivó la promoción",
  DUPLICATED: "Duplicó la promoción",
  DUPLICATE: "Duplicó la promoción",
};

export function auditActionLabel(action: string): string {
  return ACTION_LABELS[action.toUpperCase()] ?? `Acción registrada (${action})`;
}

const KEY_LABELS: Record<string, string> = {
  name: "Nombre",
  kind: "Tipo",
  status: "Estado",
  from: "Estado anterior",
  to: "Estado nuevo",
  startsAt: "Inicio",
  endsAt: "Fin",
  percentOff: "Descuento",
  amountOff: "Importe",
  variantCount: "Variantes",
  productCount: "Productos",
  groupCount: "Grupos",
  version: "Versión",
  sourceId: "Copiada de",
};

const VALUE_LABELS: Record<string, string> = {
  DRAFT: "Borrador",
  ACTIVE: "Activa",
  PAUSED: "Pausada",
  ARCHIVED: "Archivada",
  PERCENTAGE: "Porcentaje",
  FIXED_AMOUNT: "Importe fijo",
  TWO_FOR_ONE: "2x1",
};

function formatValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    if (key === "percentOff") return `${value} %`;
    if (key === "amountOff") return formatMoney(value);
    return String(value);
  }
  if (typeof value === "boolean") return value ? "Sí" : "No";
  if (typeof value === "string") return VALUE_LABELS[value] ?? value;
  if (Array.isArray(value)) return `${value.length} elemento${value.length === 1 ? "" : "s"}`;
  return "(detalle)";
}

/** One «Etiqueta: valor» line per summary key; never throws on odd input. */
export function summarizeAudit(summary: unknown): string[] {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return [];
  return Object.entries(summary as Record<string, unknown>).map(([key, value]) => {
    const label = KEY_LABELS[key] ?? key;
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      "from" in value &&
      "to" in value
    ) {
      const change = value as { from: unknown; to: unknown };
      return `${label}: ${formatValue(key, change.from)} → ${formatValue(key, change.to)}`;
    }
    const text =
      key === "startsAt" || key === "endsAt" ? formatDateValue(value) : formatValue(key, value);
    return `${label}: ${text}`;
  });
}

function formatDateValue(value: unknown): string {
  return typeof value === "string" && !Number.isNaN(new Date(value).getTime())
    ? formatArgentina(value)
    : formatValue("", value);
}
