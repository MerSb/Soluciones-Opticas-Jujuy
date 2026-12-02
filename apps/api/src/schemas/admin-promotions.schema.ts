import { z } from "zod";
import { paginationSchema } from "./common.schema.js";
import { FACET_KEY_MAX } from "../lib/facet-key.js";

// RF-14 admin promotions (docs/PROMOCIONES.md §12). The browser sends what
// the admin chose — ids, percentages, dates; every price, count and
// conflict shown is computed by the API.

export const DISCOUNT_PRESETS = [5, 10, 15, 20, 25, 30, 40, 50] as const;
export const MAX_INSTALLMENTS = 3;
export const PROMOTION_SELECT_ALL_LIMIT = 2000;
export const BY_IDS_MAX = 500;
export const CATALOG_PAGE_SIZE_MAX = 50;
export const PREVIEW_MAX_ROWS = 200;

const twoDecimals = (value: number) => /^\d+(\.\d{1,2})?$/.test(String(value));

const percent = z
  .number()
  .gt(0, "El porcentaje tiene que ser mayor que 0.")
  .lt(100, "El porcentaje tiene que ser menor que 100.")
  .refine(twoDecimals, "El porcentaje admite hasta 2 decimales.");

const money = z
  .number()
  .gt(0, "El importe tiene que ser mayor que 0.")
  .max(99_999_999)
  .refine(twoDecimals, "El importe admite hasta 2 decimales.");

// ─── Settings ─────────────────────────────────────────────────────────

export const updateSettingsBodySchema = z
  .object({
    enabledPresets: z.array(z.number().int()).max(DISCOUNT_PRESETS.length),
    customPercent1: percent.nullable(),
    customPercent2: percent.nullable(),
    transfer: z.object({ enabled: z.boolean(), percentOff: percent.nullable() }).strict(),
    installments: z
      .object({
        enabled: z.boolean(),
        maxInstallments: z.number().int().nullable(),
        interestFree: z.boolean(),
        verified: z.boolean(),
        verificationNote: z.string().trim().max(500).nullable(),
        appliesToDiscounted: z.boolean(),
        note: z.string().trim().max(300).nullable(),
      })
      .strict(),
    expectedVersion: z.number().int().min(1),
  })
  .strict()
  .superRefine((value, ctx) => {
    const fail = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    const presets = value.enabledPresets;
    if (presets.some((p) => !(DISCOUNT_PRESETS as readonly number[]).includes(p))) {
      fail(["enabledPresets"], `Los porcentajes disponibles son ${DISCOUNT_PRESETS.join(", ")}.`);
    }
    if (new Set(presets).size !== presets.length) {
      fail(["enabledPresets"], "Un porcentaje disponible está repetido.");
    }
    const customs = [value.customPercent1, value.customPercent2];
    customs.forEach((custom, index) => {
      if (custom !== null && (DISCOUNT_PRESETS as readonly number[]).includes(custom)) {
        fail([`customPercent${index + 1}`], "Ese porcentaje ya está entre los disponibles.");
      }
    });
    if (customs[0] !== null && customs[0] === customs[1]) {
      fail(["customPercent2"], "Los dos porcentajes personalizados no pueden ser iguales.");
    }
    if (value.transfer.enabled && value.transfer.percentOff === null) {
      fail(["transfer", "percentOff"], "Indicá el porcentaje de descuento por transferencia.");
    }
    const { installments } = value;
    if (installments.enabled) {
      const max = installments.maxInstallments;
      if (max === null || max < 1 || max > MAX_INSTALLMENTS) {
        fail(
          ["installments", "maxInstallments"],
          `La cantidad de cuotas va de 1 a ${MAX_INSTALLMENTS}.`,
        );
      }
    } else if (
      installments.maxInstallments !== null &&
      installments.maxInstallments > MAX_INSTALLMENTS
    ) {
      fail(
        ["installments", "maxInstallments"],
        `La cantidad de cuotas va de 1 a ${MAX_INSTALLMENTS}.`,
      );
    }
  });
export type UpdateSettingsBody = z.infer<typeof updateSettingsBodySchema>;

// ─── Promotions ───────────────────────────────────────────────────────

const targetSchema = z
  .object({
    type: z.enum(["PRODUCT", "VARIANT", "BRAND", "CATEGORY", "MODEL_CODE"]),
    targetId: z.string().trim().min(1).max(100),
    excluded: z.boolean().optional().default(false),
  })
  .strict();

const groupSchema = z
  .object({
    percentOff: percent.nullable().optional(),
    amountOff: money.nullable().optional(),
    targets: z.array(targetSchema).min(1).max(PROMOTION_SELECT_ALL_LIMIT),
  })
  .strict();

const isoDate = z.string().datetime({ offset: true });

const promotionFields = {
  kind: z.enum(["PERCENTAGE", "FIXED_AMOUNT", "TWO_FOR_ONE"]),
  startsAt: isoDate,
  endsAt: isoDate.nullable().optional(),
  groups: z.array(groupSchema).min(1).max(20),
};

/** Kind rules shared by save and preview. */
function checkPromotionShape(
  value: {
    kind: "PERCENTAGE" | "FIXED_AMOUNT" | "TWO_FOR_ONE";
    startsAt: string;
    endsAt?: string | null | undefined;
    groups: {
      percentOff?: number | null | undefined;
      amountOff?: number | null | undefined;
      targets: { type: string; targetId: string; excluded: boolean }[];
    }[];
  },
  ctx: z.RefinementCtx,
) {
  const fail = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
  if (value.endsAt && new Date(value.endsAt) <= new Date(value.startsAt)) {
    fail(["endsAt"], "La fecha de fin tiene que ser posterior a la de inicio.");
  }
  const totalTargets = value.groups.reduce((sum, group) => sum + group.targets.length, 0);
  if (totalTargets > PROMOTION_SELECT_ALL_LIMIT) {
    fail(
      ["groups"],
      `Una promoción admite hasta ${PROMOTION_SELECT_ALL_LIMIT} productos en total; esta tiene ${totalTargets}.`,
    );
  }
  if (value.kind === "TWO_FOR_ONE" && value.groups.length !== 1) {
    fail(["groups"], "El 2x1 lleva un solo grupo de productos.");
  }
  value.groups.forEach((group, index) => {
    const at = (key: string) => ["groups", index, key];
    if (value.kind === "PERCENTAGE") {
      if (group.percentOff == null) fail(at("percentOff"), "Indicá el porcentaje de este grupo.");
      if (group.amountOff != null)
        fail(at("amountOff"), "Un descuento por porcentaje no lleva importe.");
    } else if (value.kind === "FIXED_AMOUNT") {
      if (group.amountOff == null) fail(at("amountOff"), "Indicá el importe de este grupo.");
      if (group.percentOff != null)
        fail(at("percentOff"), "Un descuento de importe fijo no lleva porcentaje.");
    } else if (group.percentOff != null || group.amountOff != null) {
      fail(at("percentOff"), "El 2x1 no lleva porcentaje ni importe.");
    }
    if (!group.targets.some((target) => !target.excluded)) {
      fail(at("targets"), "Cada grupo necesita al menos un producto incluido.");
    }
    const seen = new Set<string>();
    for (const target of group.targets) {
      const key = `${target.type}:${target.targetId.toUpperCase()}`;
      if (seen.has(key)) fail(at("targets"), "Hay un producto repetido en el grupo.");
      seen.add(key);
      if (target.type !== "MODEL_CODE" && !z.string().uuid().safeParse(target.targetId).success) {
        fail(at("targets"), "Uno de los productos elegidos no es válido.");
      }
    }
  });
}

export const savePromotionBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    publicLabel: z.string().trim().max(80).nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    ...promotionFields,
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict()
  .superRefine(checkPromotionShape);
export type SavePromotionBody = z.infer<typeof savePromotionBodySchema>;

export const previewBodySchema = z
  .object({
    ...promotionFields,
    endsAt: isoDate.nullable().optional(),
    promotionId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine(checkPromotionShape);
export type PreviewBody = z.infer<typeof previewBodySchema>;

export const promotionListQuerySchema = paginationSchema.extend({
  q: z.string().trim().max(120).optional(),
  status: z.enum(["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"]).optional(),
  kind: z.enum(["PERCENTAGE", "FIXED_AMOUNT", "TWO_FOR_ONE"]).optional(),
  phase: z.enum(["DRAFT", "SCHEDULED", "RUNNING", "PAUSED", "ENDED", "ARCHIVED"]).optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
export type PromotionListQuery = z.infer<typeof promotionListQuerySchema>;

// ─── Catalog selector ─────────────────────────────────────────────────

const optionalText = z.string().trim().max(100).optional();

// RF-22 multi-value filters. GET sends repeated params (`colors=a&colors=b`),
// so a single value arrives as a string: normalized to a list here.
const FACET_LIST_MAX = 50;
const listOf = <T extends z.ZodTypeAny>(item: T) =>
  z.preprocess(
    (value) => (typeof value === "string" ? [value] : value),
    z.array(item).max(FACET_LIST_MAX),
  );
const facetKeys = listOf(z.string().max(FACET_KEY_MAX)).optional();
const uuidList = listOf(z.string().uuid()).optional();
const filtersShape = {
  q: optionalText,
  sku: optionalText,
  modelCode: optionalText,
  brandId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional(),
  color: optionalText,
  colors: facetKeys,
  materials: facetKeys,
  brandIds: uuidList,
  categoryIds: uuidList,
  minPrice: z.coerce.number().min(0).max(99_999_999).optional(),
  maxPrice: z.coerce.number().min(0).max(99_999_999).optional(),
  availability: z.enum(["IN_STOCK", "OUT_OF_STOCK"]).optional(),
};

export const catalogFiltersSchema = z.object(filtersShape);
export type CatalogFilters = z.infer<typeof catalogFiltersSchema>;

export const catalogQuerySchema = z.object({
  ...filtersShape,
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(CATALOG_PAGE_SIZE_MAX).default(24),
});
export type CatalogQuery = z.infer<typeof catalogQuerySchema>;

export const catalogIdsBodySchema = z
  .object({ filters: catalogFiltersSchema.default({}) })
  .strict();
export const catalogByIdsBodySchema = z
  .object({
    variantIds: z.array(z.string().uuid()).min(1).max(BY_IDS_MAX),
  })
  .strict();
