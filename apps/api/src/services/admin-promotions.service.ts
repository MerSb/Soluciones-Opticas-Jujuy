import { Prisma, type PromotionStatus } from "@prisma/client";
import type {
  AdminPromotionDto,
  AdminPromotionSummaryDto,
  ColorTone,
  CommercialSettingsDto,
  PromotionAuditEventDto,
  PromotionCatalogFacetsDto,
  PromotionFacetDto,
  PromotionCatalogIdsDto,
  PromotionCatalogPageDto,
  PromotionCatalogRowDto,
  PromotionConflictDto,
  PromotionPhase,
  PromotionPreviewDto,
  PromotionPreviewRowDto,
  PromotionTargetDto,
} from "@soluciones-opticas/shared";
import { prisma } from "../lib/prisma.js";
import { FACET_NONE, facetKey } from "../lib/facet-key.js";
import { effectiveTones } from "../lib/color-tones.js";
import { ApiError } from "../lib/api-error.js";
import { IMAGE_ORDER } from "../lib/image-order.js";
import { normalizeSkuText, suggestedModelCode } from "../lib/model-code.js";
import { discountPercentOf, groupMatches, type PricingLine } from "../lib/pricing/engine.js";
import {
  PREVIEW_MAX_ROWS,
  PROMOTION_SELECT_ALL_LIMIT,
  type CatalogFilters,
  type CatalogQuery,
  type PreviewBody,
  type PromotionListQuery,
  type SavePromotionBody,
  type UpdateSettingsBody,
} from "../schemas/admin-promotions.schema.js";
import { centsToNumber, loadActiveGroups, toCents } from "./pricing.service.js";

// Admin side of «Promociones y descuentos» (docs/PROMOCIONES.md §9, §12).
//
// Concurrency (review of ADR-0037): the checkout never locks promotions;
// the FK from order_promotions takes only a KEY SHARE. So this service
// never does SELECT … FOR UPDATE on `promotions` (it would queue behind
// every checkout) and never touches product_variants: edits are
// updateMany conditioned by `version`, and activation is serialized by a
// transaction-level advisory lock so two activations cannot both pass the
// overlap check.

type Db = Prisma.TransactionClient;

const ACTIVATION_LOCK_KEY = 7_203_001;
const MAX_CONFLICTS = 200;
const AR_OFFSET = "-03:00";

// ─── Settings ─────────────────────────────────────────────────────────

function toSettingsDto(row: Prisma.CommercialSettingsGetPayload<object>): CommercialSettingsDto {
  return {
    enabledPresets: [...row.enabledPresets].sort((a, b) => a - b),
    customPercent1: row.customPercent1?.toNumber() ?? null,
    customPercent2: row.customPercent2?.toNumber() ?? null,
    transfer: {
      enabled: row.transferEnabled,
      percentOff: row.transferPercentOff?.toNumber() ?? null,
    },
    installments: {
      enabled: row.installmentsEnabled,
      maxInstallments: row.installmentsMax,
      interestFree: row.installmentsInterestFree,
      verifiedAt: row.installmentsVerifiedAt?.toISOString() ?? null,
      verificationNote: row.installmentsVerificationNote,
      appliesToDiscounted: row.installmentsAppliesToDiscounted,
      note: row.installmentsNote,
    },
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getSettings(): Promise<CommercialSettingsDto> {
  const row = await prisma.commercialSettings.findUnique({ where: { id: 1 } });
  if (!row) throw ApiError.notFound("No se encontró la configuración comercial.");
  return toSettingsDto(row);
}

const versionConflict = (what: string) =>
  new ApiError(
    409,
    "VERSION_CONFLICT",
    `${what} cambió mientras la editabas. Recargá la página para ver la última versión.`,
  );

export async function updateSettings(
  body: UpdateSettingsBody,
  actorUserId: string,
  now = new Date(),
): Promise<CommercialSettingsDto> {
  const current = await prisma.commercialSettings.findUnique({ where: { id: 1 } });
  if (!current) throw ApiError.notFound("No se encontró la configuración comercial.");
  const { installments } = body;
  // Verifying keeps its first date; un-verifying clears it.
  const verifiedAt = installments.verified ? (current.installmentsVerifiedAt ?? now) : null;
  const { count } = await prisma.commercialSettings.updateMany({
    where: { id: 1, version: body.expectedVersion },
    data: {
      enabledPresets: [...body.enabledPresets].sort((a, b) => a - b),
      customPercent1: body.customPercent1,
      customPercent2: body.customPercent2,
      transferEnabled: body.transfer.enabled,
      transferPercentOff: body.transfer.percentOff,
      installmentsEnabled: installments.enabled,
      installmentsMax: installments.maxInstallments,
      installmentsInterestFree: installments.interestFree,
      installmentsVerifiedAt: verifiedAt,
      installmentsVerificationNote: installments.verificationNote || null,
      installmentsAppliesToDiscounted: installments.appliesToDiscounted,
      installmentsNote: installments.note || null,
      version: { increment: 1 },
      updatedById: actorUserId,
    },
  });
  if (count !== 1) throw versionConflict("La configuración");
  // No personal data: who, what kind of change. (Settings have no table of
  // their own for history; promotions keep theirs.)
  console.info(
    `[promotions] ${JSON.stringify({
      op: "SETTINGS_UPDATED",
      actorUserId,
      transferEnabled: body.transfer.enabled,
      installmentsEnabled: installments.enabled,
      installmentsVerified: installments.verified,
    })}`,
  );
  return getSettings();
}

// ─── Target resolution ────────────────────────────────────────────────

interface ResolvedVariant {
  variantId: string;
  productId: string;
  brandId: string;
  categoryId: string;
  sku: string;
  color: string | null;
  productName: string;
  priceCents: bigint;
}

interface TargetInput {
  type: "PRODUCT" | "VARIANT" | "BRAND" | "CATEGORY" | "MODEL_CODE";
  targetId: string;
  excluded: boolean;
}

const VARIANT_RESOLVE_SELECT = {
  id: true,
  sku: true,
  color: true,
  priceOverride: true,
  product: {
    select: { id: true, name: true, basePrice: true, brandId: true, categoryId: true },
  },
} satisfies Prisma.ProductVariantSelect;

function toResolved(
  row: Prisma.ProductVariantGetPayload<{ select: typeof VARIANT_RESOLVE_SELECT }>,
): ResolvedVariant {
  return {
    variantId: row.id,
    productId: row.product.id,
    brandId: row.product.brandId,
    categoryId: row.product.categoryId,
    sku: row.sku,
    color: row.color,
    productName: row.product.name,
    priceCents: toCents(row.priceOverride ?? row.product.basePrice),
  };
}

async function variantsByModelCodes(db: Db, codes: string[]): Promise<ResolvedVariant[]> {
  const wanted = new Set(codes.map(normalizeSkuText).filter(Boolean));
  if (wanted.size === 0) return [];
  const patterns = [...wanted].map((code) => `${code}%`);
  // Cheap prefilter in SQL (SKU without punctuation starts with the code),
  // exact reading of the code in JS (lib/model-code.ts).
  const ids = await db.$queryRaw<{ id: string }[]>`
    SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id
    WHERE p.deleted_at IS NULL
      AND regexp_replace(upper(v.sku), '[^A-Z0-9]', '', 'g') LIKE ANY(${patterns}::text[])`;
  if (ids.length === 0) return [];
  const rows = await db.productVariant.findMany({
    where: { id: { in: ids.map((r) => r.id) } },
    select: VARIANT_RESOLVE_SELECT,
  });
  return rows
    .filter((row) => {
      const code = suggestedModelCode(row.sku);
      return code !== null && wanted.has(normalizeSkuText(code));
    })
    .map(toResolved);
}

async function variantsFor(
  db: Db,
  type: TargetInput["type"],
  targetIds: string[],
): Promise<ResolvedVariant[]> {
  if (targetIds.length === 0) return [];
  if (type === "MODEL_CODE") return variantsByModelCodes(db, targetIds);
  const live = { deletedAt: null } as const;
  const where: Prisma.ProductVariantWhereInput =
    type === "VARIANT"
      ? { id: { in: targetIds }, product: live }
      : type === "PRODUCT"
        ? { productId: { in: targetIds }, product: live }
        : type === "BRAND"
          ? { product: { ...live, brandId: { in: targetIds } } }
          : { product: { ...live, categoryId: { in: targetIds } } };
  const rows = await db.productVariant.findMany({ where, select: VARIANT_RESOLVE_SELECT });
  return rows.map(toResolved);
}

/** Variants a group reaches: inclusions minus exclusions (the exclusion wins). */
async function resolveGroup(db: Db, targets: TargetInput[]): Promise<Map<string, ResolvedVariant>> {
  const idsOf = (excluded: boolean, type: TargetInput["type"]) =>
    targets.filter((t) => t.excluded === excluded && t.type === type).map((t) => t.targetId);
  const types: TargetInput["type"][] = ["PRODUCT", "VARIANT", "BRAND", "CATEGORY", "MODEL_CODE"];
  const [included, excluded] = await Promise.all([
    Promise.all(types.map((type) => variantsFor(db, type, idsOf(false, type)))),
    Promise.all(types.map((type) => variantsFor(db, type, idsOf(true, type)))),
  ]);
  const out = new Map(included.flat().map((v) => [v.variantId, v]));
  for (const v of excluded.flat()) out.delete(v.variantId);
  return out;
}

/** Every referenced id must exist (not a deleted product). Spanish errors. */
async function assertTargetsExist(db: Db, groups: { targets: TargetInput[] }[]): Promise<void> {
  const ids = (type: TargetInput["type"]) => [
    ...new Set(
      groups.flatMap((g) => g.targets.filter((t) => t.type === type).map((t) => t.targetId)),
    ),
  ];
  const [products, variants, brands, categories] = await Promise.all([
    db.product.findMany({
      where: { id: { in: ids("PRODUCT") }, deletedAt: null },
      select: { id: true },
    }),
    db.productVariant.findMany({
      where: { id: { in: ids("VARIANT") }, product: { deletedAt: null } },
      select: { id: true },
    }),
    db.brand.findMany({ where: { id: { in: ids("BRAND") } }, select: { id: true } }),
    db.category.findMany({ where: { id: { in: ids("CATEGORY") } }, select: { id: true } }),
  ]);
  const missing = (type: TargetInput["type"], found: { id: string }[], what: string) => {
    const known = new Set(found.map((f) => f.id));
    if (ids(type).some((id) => !known.has(id))) {
      throw ApiError.validation(`${what} elegido ya no existe. Volvé a armar la selección.`);
    }
  };
  missing("PRODUCT", products, "Uno de los productos");
  missing("VARIANT", variants, "Una de las variantes");
  missing("BRAND", brands, "Una de las marcas");
  missing("CATEGORY", categories, "Una de las categorías");
}

// ─── Conflicts ────────────────────────────────────────────────────────

async function findConflicts(
  db: Db,
  input: {
    promotionId: string | null;
    startsAt: Date;
    endsAt: Date | null;
    groups: Map<string, ResolvedVariant>[];
  },
): Promise<PromotionConflictDto[]> {
  const conflicts: PromotionConflictDto[] = [];
  const seenInGroup = new Map<string, ResolvedVariant>();
  const dup = new Set<string>();
  for (const group of input.groups) {
    for (const [id, variant] of group) {
      if (seenInGroup.has(id)) dup.add(id);
      seenInGroup.set(id, variant);
    }
  }
  for (const id of dup) {
    const v = seenInGroup.get(id)!;
    conflicts.push({
      variantId: id,
      sku: v.sku,
      productName: v.productName,
      otherPromotionId: null,
      otherPromotionName: "Otro grupo de esta misma promoción",
    });
  }
  if (seenInGroup.size === 0) return conflicts;

  const others = await db.promotion.findMany({
    where: {
      status: "ACTIVE",
      ...(input.promotionId ? { id: { not: input.promotionId } } : {}),
      // Overlapping validity: each starts before the other ends.
      ...(input.endsAt ? { startsAt: { lt: input.endsAt } } : {}),
      OR: [{ endsAt: null }, { endsAt: { gt: input.startsAt } }],
    },
    select: {
      id: true,
      name: true,
      groups: { select: { targets: { select: { type: true, targetId: true, excluded: true } } } },
    },
  });
  for (const other of others) {
    for (const group of other.groups) {
      const reached = await resolveGroup(db, group.targets);
      for (const id of seenInGroup.keys()) {
        if (!reached.has(id) || conflicts.length >= MAX_CONFLICTS) continue;
        if (conflicts.some((c) => c.variantId === id && c.otherPromotionId === other.id)) continue;
        const v = seenInGroup.get(id)!;
        conflicts.push({
          variantId: id,
          sku: v.sku,
          productName: v.productName,
          otherPromotionId: other.id,
          otherPromotionName: other.name,
        });
      }
    }
  }
  return conflicts.slice(0, MAX_CONFLICTS);
}

// ─── DTO ──────────────────────────────────────────────────────────────

const PROMOTION_SELECT = {
  id: true,
  name: true,
  publicLabel: true,
  description: true,
  kind: true,
  status: true,
  startsAt: true,
  endsAt: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  groups: {
    orderBy: { position: "asc" },
    select: {
      id: true,
      percentOff: true,
      amountOff: true,
      targets: {
        orderBy: [{ type: "asc" }, { targetId: "asc" }],
        select: { type: true, targetId: true, excluded: true },
      },
    },
  },
} satisfies Prisma.PromotionSelect;
type PromotionRow = Prisma.PromotionGetPayload<{ select: typeof PROMOTION_SELECT }>;

export function phaseOf(
  row: { status: PromotionStatus; startsAt: Date; endsAt: Date | null },
  now: Date,
): PromotionPhase {
  if (row.status !== "ACTIVE") return row.status;
  if (row.startsAt > now) return "SCHEDULED";
  if (row.endsAt && row.endsAt <= now) return "ENDED";
  return "RUNNING";
}

async function labelsFor(db: Db, rows: PromotionRow[]): Promise<Map<string, string>> {
  const ids = (type: string) => [
    ...new Set(
      rows.flatMap((r) =>
        r.groups.flatMap((g) => g.targets.filter((t) => t.type === type).map((t) => t.targetId)),
      ),
    ),
  ];
  const [products, variants, brands, categories] = await Promise.all([
    db.product.findMany({
      where: { id: { in: ids("PRODUCT") } },
      select: { id: true, name: true },
    }),
    db.productVariant.findMany({
      where: { id: { in: ids("VARIANT") } },
      select: { id: true, sku: true, product: { select: { name: true } } },
    }),
    db.brand.findMany({ where: { id: { in: ids("BRAND") } }, select: { id: true, name: true } }),
    db.category.findMany({
      where: { id: { in: ids("CATEGORY") } },
      select: { id: true, name: true },
    }),
  ]);
  const labels = new Map<string, string>();
  products.forEach((p) => labels.set(`PRODUCT:${p.id}`, p.name));
  variants.forEach((v) => labels.set(`VARIANT:${v.id}`, `${v.product.name} — ${v.sku}`));
  brands.forEach((b) => labels.set(`BRAND:${b.id}`, b.name));
  categories.forEach((c) => labels.set(`CATEGORY:${c.id}`, c.name));
  return labels;
}

async function usedInOrders(db: Db, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await db.$queryRaw<{ promotion_id: string; n: number }[]>`
    SELECT promotion_id, count(DISTINCT order_id)::int AS n FROM order_promotions
    WHERE promotion_id = ANY(${ids}::uuid[]) GROUP BY promotion_id`;
  return new Map(rows.map((r) => [r.promotion_id, r.n]));
}

async function toDtos(
  db: Db,
  rows: PromotionRow[],
  now: Date,
  withGroups: boolean,
): Promise<(AdminPromotionSummaryDto | AdminPromotionDto)[]> {
  const [labels, used] = await Promise.all([
    withGroups ? labelsFor(db, rows) : Promise.resolve(new Map<string, string>()),
    usedInOrders(
      db,
      rows.map((r) => r.id),
    ),
  ]);
  return Promise.all(
    rows.map(async (row) => {
      const reached = await Promise.all(row.groups.map((g) => resolveGroup(db, g.targets)));
      const all = new Map(reached.flatMap((m) => [...m]));
      const summary: AdminPromotionSummaryDto = {
        id: row.id,
        name: row.name,
        kind: row.kind,
        status: row.status,
        phase: phaseOf(row, now),
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt?.toISOString() ?? null,
        variantCount: all.size,
        productCount: new Set([...all.values()].map((v) => v.productId)).size,
        values: row.groups.flatMap((g) => {
          const value = g.percentOff ?? g.amountOff;
          return value ? [value.toNumber()] : [];
        }),
        usedInOrders: used.get(row.id) ?? 0,
        updatedAt: row.updatedAt.toISOString(),
      };
      if (!withGroups) return summary;
      return {
        ...summary,
        publicLabel: row.publicLabel,
        description: row.description,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
        groups: row.groups.map((g, index) => ({
          id: g.id,
          percentOff: g.percentOff?.toNumber() ?? null,
          amountOff: g.amountOff?.toNumber() ?? null,
          targets: g.targets.map((t): PromotionTargetDto => ({
            type: t.type,
            targetId: t.targetId,
            excluded: t.excluded,
            label:
              t.type === "MODEL_CODE"
                ? t.targetId
                : (labels.get(`${t.type}:${t.targetId}`) ?? t.targetId),
          })),
          variantCount: reached[index]!.size,
          productCount: new Set([...reached[index]!.values()].map((v) => v.productId)).size,
        })),
      } satisfies AdminPromotionDto;
    }),
  );
}

async function loadDetail(db: Db, id: string, now = new Date()): Promise<AdminPromotionDto> {
  const row = await db.promotion.findUnique({ where: { id }, select: PROMOTION_SELECT });
  if (!row) throw ApiError.notFound("No encontramos esa promoción.");
  return (await toDtos(db, [row], now, true))[0] as AdminPromotionDto;
}

export const getPromotion = (id: string) => loadDetail(prisma, id);

// ─── Audit ────────────────────────────────────────────────────────────

type Audit = "CREATED" | "UPDATED" | "ACTIVATED" | "PAUSED" | "ARCHIVED" | "DUPLICATED";

async function audit(
  db: Db,
  promotionId: string,
  actorUserId: string | null,
  action: Audit,
  summary: Record<string, unknown>,
): Promise<void> {
  await db.promotionAuditEvent.create({
    data: { promotionId, actorUserId, action, summary: summary as Prisma.InputJsonObject },
  });
}

const change = (from: unknown, to: unknown) => ({ from, to });

export async function listAudit(id: string): Promise<PromotionAuditEventDto[]> {
  const exists = await prisma.promotion.findUnique({ where: { id }, select: { id: true } });
  if (!exists) throw ApiError.notFound("No encontramos esa promoción.");
  const events = await prisma.promotionAuditEvent.findMany({
    where: { promotionId: id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
    select: {
      id: true,
      action: true,
      summary: true,
      createdAt: true,
      actor: { select: { email: true } },
    },
  });
  return events.map((e) => ({
    id: e.id,
    action: e.action,
    actorEmail: e.actor?.email ?? null,
    summary: (e.summary ?? {}) as Record<string, unknown>,
    createdAt: e.createdAt.toISOString(),
  }));
}

// ─── List ─────────────────────────────────────────────────────────────

function phaseWhere(phase: PromotionPhase, now: Date): Prisma.PromotionWhereInput {
  switch (phase) {
    case "DRAFT":
    case "PAUSED":
    case "ARCHIVED":
      return { status: phase };
    case "SCHEDULED":
      return { status: "ACTIVE", startsAt: { gt: now } };
    case "RUNNING":
      return {
        status: "ACTIVE",
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      };
    case "ENDED":
      return { status: "ACTIVE", endsAt: { lte: now } };
  }
}

export async function listPromotions(query: PromotionListQuery, now = new Date()) {
  const and: Prisma.PromotionWhereInput[] = [];
  if (query.q) and.push({ name: { contains: query.q, mode: "insensitive" } });
  if (query.status) and.push({ status: query.status });
  if (query.kind) and.push({ kind: query.kind });
  if (query.phase) and.push(phaseWhere(query.phase, now));
  // Validity overlapping the day range (Argentina time).
  if (query.from) {
    and.push({
      OR: [{ endsAt: null }, { endsAt: { gte: new Date(`${query.from}T00:00:00${AR_OFFSET}`) } }],
    });
  }
  if (query.to) {
    const end = new Date(`${query.to}T00:00:00${AR_OFFSET}`);
    end.setUTCDate(end.getUTCDate() + 1);
    and.push({ startsAt: { lt: end } });
  }
  const where: Prisma.PromotionWhereInput = and.length ? { AND: and } : {};
  const [total, rows] = await Promise.all([
    prisma.promotion.count({ where }),
    prisma.promotion.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: PROMOTION_SELECT,
    }),
  ]);
  return {
    data: (await toDtos(prisma, rows, now, false)) as AdminPromotionSummaryDto[],
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

// ─── Create / update ──────────────────────────────────────────────────

async function validateScope(db: Db, body: SavePromotionBody | PreviewBody) {
  await assertTargetsExist(db, body.groups);
  const resolved = await Promise.all(body.groups.map((g) => resolveGroup(db, g.targets)));
  resolved.forEach((reach, index) => {
    if (reach.size === 0) {
      throw ApiError.validation(
        `El grupo ${index + 1} no alcanza ninguna variante. Elegí al menos un producto.`,
      );
    }
  });
  return resolved;
}

function groupData(group: SavePromotionBody["groups"][number], position: number) {
  return {
    position,
    percentOff: group.percentOff ?? null,
    amountOff: group.amountOff ?? null,
    targets: {
      create: group.targets.map((t) => ({
        type: t.type,
        targetId: t.type === "MODEL_CODE" ? normalizeSkuText(t.targetId) : t.targetId,
        excluded: t.excluded,
      })),
    },
  };
}

function assertModelCodes(body: SavePromotionBody): void {
  for (const group of body.groups) {
    for (const t of group.targets) {
      if (t.type === "MODEL_CODE" && normalizeSkuText(t.targetId).length < 3) {
        throw ApiError.validation("El código de modelo tiene que tener al menos 3 caracteres.");
      }
    }
  }
}

function counts(resolved: Map<string, ResolvedVariant>[]) {
  const all = new Map(resolved.flatMap((m) => [...m]));
  return {
    variantCount: all.size,
    productCount: new Set([...all.values()].map((v) => v.productId)).size,
    groupCount: resolved.length,
  };
}

export async function createPromotion(
  body: SavePromotionBody,
  actorUserId: string,
): Promise<AdminPromotionDto> {
  assertModelCodes(body);
  const id = await prisma.$transaction(async (tx) => {
    const resolved = await validateScope(tx, body);
    const created = await tx.promotion.create({
      data: {
        name: body.name,
        publicLabel: body.publicLabel || null,
        description: body.description || null,
        kind: body.kind,
        status: "DRAFT",
        startsAt: new Date(body.startsAt),
        endsAt: body.endsAt ? new Date(body.endsAt) : null,
        createdById: actorUserId,
        updatedById: actorUserId,
        groups: { create: body.groups.map((g, i) => groupData(g, i)) },
      },
      select: { id: true },
    });
    await audit(tx, created.id, actorUserId, "CREATED", {
      name: body.name,
      kind: body.kind,
      status: "DRAFT",
      startsAt: body.startsAt,
      endsAt: body.endsAt ?? null,
      ...counts(resolved),
    });
    return created.id;
  });
  return loadDetail(prisma, id);
}

export async function updatePromotion(
  id: string,
  body: SavePromotionBody,
  actorUserId: string,
): Promise<AdminPromotionDto> {
  if (body.expectedVersion === undefined) {
    throw ApiError.validation("Falta la versión de la promoción que estás editando.");
  }
  assertModelCodes(body);
  const expectedVersion = body.expectedVersion;
  await prisma.$transaction(async (tx) => {
    const before = await tx.promotion.findUnique({ where: { id }, select: PROMOTION_SELECT });
    if (!before) throw ApiError.notFound("No encontramos esa promoción.");
    if (before.status === "ARCHIVED") {
      throw new ApiError(
        409,
        "PROMOTION_ARCHIVED",
        "Una promoción archivada ya no se puede editar. Duplicala para armar otra.",
      );
    }
    if (before.version !== expectedVersion) throw versionConflict("La promoción");
    const resolved = await validateScope(tx, body);
    if (before.status === "ACTIVE") {
      // Editing a live promotion must not create overlaps either.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ACTIVATION_LOCK_KEY})`;
      const conflicts = await findConflicts(tx, {
        promotionId: id,
        startsAt: new Date(body.startsAt),
        endsAt: body.endsAt ? new Date(body.endsAt) : null,
        groups: resolved,
      });
      if (conflicts.length > 0) throw conflictsError(conflicts);
    }
    // Condition on the version: updateMany needs no lock a checkout would wait for.
    const { count } = await tx.promotion.updateMany({
      where: { id, version: expectedVersion, status: { not: "ARCHIVED" } },
      data: {
        name: body.name,
        publicLabel: body.publicLabel || null,
        description: body.description || null,
        kind: body.kind,
        startsAt: new Date(body.startsAt),
        endsAt: body.endsAt ? new Date(body.endsAt) : null,
        version: { increment: 1 },
        updatedById: actorUserId,
      },
    });
    if (count !== 1) throw versionConflict("La promoción");
    await tx.promotionGroup.deleteMany({ where: { promotionId: id } });
    for (const [index, group] of body.groups.entries()) {
      await tx.promotionGroup.create({ data: { promotionId: id, ...groupData(group, index) } });
    }
    const beforeReach = await Promise.all(before.groups.map((g) => resolveGroup(tx, g.targets)));
    const prev = counts(beforeReach);
    const next = counts(resolved);
    const summary: Record<string, unknown> = {};
    if (before.name !== body.name) summary.name = change(before.name, body.name);
    if (before.kind !== body.kind) summary.kind = change(before.kind, body.kind);
    if (before.startsAt.toISOString() !== new Date(body.startsAt).toISOString()) {
      summary.startsAt = change(
        before.startsAt.toISOString(),
        new Date(body.startsAt).toISOString(),
      );
    }
    const newEnds = body.endsAt ? new Date(body.endsAt).toISOString() : null;
    if ((before.endsAt?.toISOString() ?? null) !== newEnds) {
      summary.endsAt = change(before.endsAt?.toISOString() ?? null, newEnds);
    }
    if (prev.variantCount !== next.variantCount)
      summary.variantCount = change(prev.variantCount, next.variantCount);
    if (prev.productCount !== next.productCount)
      summary.productCount = change(prev.productCount, next.productCount);
    if (prev.groupCount !== next.groupCount)
      summary.groupCount = change(prev.groupCount, next.groupCount);
    const oldValues = before.groups.map((g) => (g.percentOff ?? g.amountOff)?.toNumber() ?? null);
    const newValues = body.groups.map((g) => g.percentOff ?? g.amountOff ?? null);
    if (JSON.stringify(oldValues) !== JSON.stringify(newValues)) {
      summary[body.kind === "FIXED_AMOUNT" ? "amountOff" : "percentOff"] = change(
        oldValues,
        newValues,
      );
    }
    await audit(tx, id, actorUserId, "UPDATED", summary);
  });
  return loadDetail(prisma, id);
}

// ─── State changes ────────────────────────────────────────────────────

function conflictsError(conflicts: PromotionConflictDto[]): ApiError {
  return new ApiError(
    409,
    "PROMOTION_CONFLICTS",
    "Algunos productos ya están en otra promoción vigente en esas fechas. Quitalos o cambiá las fechas.",
    { conflicts },
  );
}

export async function activatePromotion(
  id: string,
  actorUserId: string,
  now = new Date(),
): Promise<AdminPromotionDto> {
  await prisma.$transaction(async (tx) => {
    // Two activations at once must not both pass the overlap check.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ACTIVATION_LOCK_KEY})`;
    const row = await tx.promotion.findUnique({ where: { id }, select: PROMOTION_SELECT });
    if (!row) throw ApiError.notFound("No encontramos esa promoción.");
    if (row.status === "ACTIVE") {
      throw new ApiError(409, "PROMOTION_ALREADY_ACTIVE", "Esta promoción ya está activa.");
    }
    if (row.status === "ARCHIVED") {
      throw new ApiError(
        409,
        "PROMOTION_ARCHIVED",
        "Una promoción archivada no se puede activar. Duplicala para armar otra.",
      );
    }
    if (row.endsAt && row.endsAt <= now) {
      throw ApiError.validation(
        "La vigencia de esta promoción ya terminó. Cambiá las fechas para activarla.",
      );
    }
    const resolved = await Promise.all(row.groups.map((g) => resolveGroup(tx, g.targets)));
    if (resolved.some((reach) => reach.size === 0)) {
      throw ApiError.validation(
        "Esta promoción tiene un grupo sin productos. Editala antes de activarla.",
      );
    }
    const conflicts = await findConflicts(tx, {
      promotionId: id,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      groups: resolved,
    });
    if (conflicts.length > 0) throw conflictsError(conflicts);
    const { count } = await tx.promotion.updateMany({
      where: { id, version: row.version, status: { in: ["DRAFT", "PAUSED"] } },
      data: { status: "ACTIVE", version: { increment: 1 }, updatedById: actorUserId },
    });
    if (count !== 1) throw versionConflict("La promoción");
    await audit(tx, id, actorUserId, "ACTIVATED", {
      status: change(row.status, "ACTIVE"),
      ...counts(resolved),
    });
  });
  return loadDetail(prisma, id);
}

async function transition(
  id: string,
  actorUserId: string,
  to: "PAUSED" | "ARCHIVED",
  from: PromotionStatus[],
  refusal: string,
): Promise<AdminPromotionDto> {
  await prisma.$transaction(async (tx) => {
    const row = await tx.promotion.findUnique({ where: { id }, select: { status: true } });
    if (!row) throw ApiError.notFound("No encontramos esa promoción.");
    const { count } = await tx.promotion.updateMany({
      where: { id, status: { in: from } },
      data: { status: to, version: { increment: 1 }, updatedById: actorUserId },
    });
    if (count !== 1) throw new ApiError(409, "PROMOTION_STATE_CONFLICT", refusal);
    await audit(tx, id, actorUserId, to === "PAUSED" ? "PAUSED" : "ARCHIVED", {
      status: change(row.status, to),
    });
  });
  return loadDetail(prisma, id);
}

export const pausePromotion = (id: string, actorUserId: string) =>
  transition(id, actorUserId, "PAUSED", ["ACTIVE"], "Solo se puede pausar una promoción activa.");

export const archivePromotion = (id: string, actorUserId: string) =>
  transition(
    id,
    actorUserId,
    "ARCHIVED",
    ["DRAFT", "ACTIVE", "PAUSED"],
    "Esta promoción ya está archivada.",
  );

export async function duplicatePromotion(
  id: string,
  actorUserId: string,
): Promise<AdminPromotionDto> {
  const copyId = await prisma.$transaction(async (tx) => {
    const source = await tx.promotion.findUnique({ where: { id }, select: PROMOTION_SELECT });
    if (!source) throw ApiError.notFound("No encontramos esa promoción.");
    const name = `${source.name.slice(0, 120 - " (copia)".length)} (copia)`;
    const created = await tx.promotion.create({
      data: {
        name,
        publicLabel: source.publicLabel,
        description: source.description,
        kind: source.kind,
        status: "DRAFT",
        startsAt: source.startsAt,
        endsAt: source.endsAt,
        createdById: actorUserId,
        updatedById: actorUserId,
        groups: {
          create: source.groups.map((g, index) => ({
            position: index,
            percentOff: g.percentOff,
            amountOff: g.amountOff,
            targets: { create: g.targets },
          })),
        },
      },
      select: { id: true },
    });
    await audit(tx, created.id, actorUserId, "DUPLICATED", { name, sourceId: id });
    return created.id;
  });
  return loadDetail(prisma, copyId);
}

// ─── Preview ──────────────────────────────────────────────────────────

export async function previewPromotion(body: PreviewBody): Promise<PromotionPreviewDto> {
  const resolved = await prisma.$transaction(async (tx) => {
    await assertTargetsExist(tx, body.groups);
    return Promise.all(body.groups.map((g) => resolveGroup(tx, g.targets)));
  });
  const conflicts = await findConflicts(prisma, {
    promotionId: body.promotionId ?? null,
    startsAt: new Date(body.startsAt),
    endsAt: body.endsAt ? new Date(body.endsAt) : null,
    groups: resolved,
  });
  const chosen = new Map<string, { variant: ResolvedVariant; group: number }>();
  resolved.forEach((reach, group) => {
    for (const [vid, variant] of reach) if (!chosen.has(vid)) chosen.set(vid, { variant, group });
  });
  const ordered = [...chosen.values()].sort(
    (a, b) =>
      a.variant.productName.localeCompare(b.variant.productName, "es") ||
      a.variant.sku.localeCompare(b.variant.sku, "es"),
  );
  const page = ordered.slice(0, PREVIEW_MAX_ROWS);
  const photos = await prisma.productImage.findMany({
    where: { variantId: { in: page.map((p) => p.variant.variantId) }, isPrimary: true },
    select: { variantId: true, cloudinaryPublicId: true },
  });
  const photoOf = new Map(photos.map((p) => [p.variantId, p.cloudinaryPublicId]));
  const rows: PromotionPreviewRowDto[] = page.map(({ variant, group }) => {
    const input = body.groups[group]!;
    const regular = variant.priceCents;
    let discount = 0n;
    if (body.kind === "PERCENTAGE" && input.percentOff != null) {
      discount = (regular * BigInt(Math.round(input.percentOff * 100))) / 10000n;
    } else if (body.kind === "FIXED_AMOUNT" && input.amountOff != null) {
      const off = BigInt(Math.round(input.amountOff * 100));
      discount = off < regular ? off : regular;
    }
    const conditional = body.kind === "TWO_FOR_ONE";
    return {
      variantId: variant.variantId,
      productName: variant.productName,
      sku: variant.sku,
      color: variant.color,
      photoPublicId: photoOf.get(variant.variantId) ?? null,
      regularPrice: centsToNumber(regular),
      newPrice: conditional ? null : centsToNumber(regular - discount),
      discountPercent: conditional ? null : discountPercentOf(regular, discount),
    };
  });
  return {
    productCount: new Set(ordered.map((o) => o.variant.productId)).size,
    variantCount: ordered.length,
    rows,
    truncated: ordered.length > rows.length,
    conflicts,
  };
}

// ─── Catalog selector ─────────────────────────────────────────────────

/** Distinct raw spellings of a variant text column, grouped by facet key. */
async function spellingsByKey(column: "color" | "material"): Promise<Map<string, string[]>> {
  const rows = await prisma.$queryRaw<{ value: string | null }[]>(
    column === "color"
      ? Prisma.sql`SELECT DISTINCT v.color AS value FROM product_variants v
          JOIN products p ON p.id = v.product_id WHERE p.deleted_at IS NULL`
      : Prisma.sql`SELECT DISTINCT v.material AS value FROM product_variants v
          JOIN products p ON p.id = v.product_id WHERE p.deleted_at IS NULL`,
  );
  const map = new Map<string, string[]>();
  for (const { value } of rows) {
    if (value === null) continue;
    const key = facetKey(value);
    map.set(key, [...(map.get(key) ?? []), value]);
  }
  return map;
}

/** Facet keys → a where on the variant column. A key nobody has matches
 * NOTHING (it is never dropped: the result must be empty, not everything). */
async function facetClause(
  column: "color" | "material",
  keys: string[],
): Promise<Prisma.ProductVariantWhereInput> {
  const known = await spellingsByKey(column);
  const exact = keys.flatMap((key) => known.get(key) ?? []);
  const or: Prisma.ProductVariantWhereInput[] = [{ [column]: { in: exact } }];
  if (keys.includes(FACET_NONE)) or.push({ [column]: null });
  return { OR: or };
}

/** Everything that depends on the database for the facet filters, resolved
 * before the where is built (keys → exact stored spellings). */
async function resolveFacetFilters(
  filters: CatalogFilters,
): Promise<Prisma.ProductVariantWhereInput[]> {
  const clauses: Prisma.ProductVariantWhereInput[] = [];
  if (filters.colors?.length) clauses.push(await facetClause("color", filters.colors));
  if (filters.materials?.length) clauses.push(await facetClause("material", filters.materials));
  return clauses;
}

function catalogWhere(
  filters: CatalogFilters,
  modelCodeIds: string[] | null,
  facetClauses: Prisma.ProductVariantWhereInput[] = [],
): Prisma.ProductVariantWhereInput {
  const and: Prisma.ProductVariantWhereInput[] = [
    { product: { deletedAt: null } },
    ...facetClauses,
  ];
  if (filters.brandIds?.length) and.push({ product: { brandId: { in: filters.brandIds } } });
  if (filters.categoryIds?.length)
    and.push({ product: { categoryId: { in: filters.categoryIds } } });
  if (filters.q) and.push({ product: { name: { contains: filters.q, mode: "insensitive" } } });
  if (filters.sku) and.push({ sku: { contains: filters.sku, mode: "insensitive" } });
  if (modelCodeIds) and.push({ id: { in: modelCodeIds } });
  if (filters.brandId) and.push({ product: { brandId: filters.brandId } });
  if (filters.categoryId) and.push({ product: { categoryId: filters.categoryId } });
  if (filters.color) and.push({ color: { contains: filters.color, mode: "insensitive" } });
  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
    const range = {
      ...(filters.minPrice !== undefined ? { gte: filters.minPrice } : {}),
      ...(filters.maxPrice !== undefined ? { lte: filters.maxPrice } : {}),
    };
    and.push({
      OR: [
        { priceOverride: range },
        { AND: [{ priceOverride: null }, { product: { basePrice: range } }] },
      ],
    });
  }
  if (filters.availability === "IN_STOCK") and.push({ stock: { gt: 0 } });
  if (filters.availability === "OUT_OF_STOCK") and.push({ stock: { lte: 0 } });
  return { AND: and };
}

async function modelCodeIdsFor(filters: CatalogFilters): Promise<string[] | null> {
  if (!filters.modelCode) return null;
  const found = await variantsByModelCodes(prisma, [filters.modelCode]);
  return found.map((v) => v.variantId);
}

const CATALOG_ORDER: Prisma.ProductVariantOrderByWithRelationInput[] = [
  { product: { name: "asc" } },
  { sku: "asc" },
  { id: "asc" },
];

const CATALOG_ROW_SELECT = {
  id: true,
  sku: true,
  color: true,
  stock: true,
  priceOverride: true,
  images: { orderBy: IMAGE_ORDER, select: { cloudinaryPublicId: true } },
  product: {
    select: {
      id: true,
      name: true,
      slug: true,
      basePrice: true,
      brandId: true,
      categoryId: true,
      brand: { select: { name: true } },
      category: { select: { name: true } },
    },
  },
} satisfies Prisma.ProductVariantSelect;

async function toCatalogRows(
  rows: Prisma.ProductVariantGetPayload<{ select: typeof CATALOG_ROW_SELECT }>[],
  now: Date,
): Promise<PromotionCatalogRowDto[]> {
  // Active and scheduled promotions only (never drafts, paused or ended).
  const [groups, names] = await Promise.all([
    loadActiveGroups(prisma, now, { includeScheduled: true }),
    prisma.promotion.findMany({
      where: { status: "ACTIVE", OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
      select: { id: true, name: true },
    }),
  ]);
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  return rows.map((row) => {
    const line: PricingLine = {
      key: row.id,
      variantId: row.id,
      productId: row.product.id,
      brandId: row.product.brandId,
      categoryId: row.product.categoryId,
      modelCode: suggestedModelCode(row.sku),
      baseUnitCents: 0n,
      extraUnitCents: 0n,
      quantity: 1,
    };
    const reaching = new Map<string, string>();
    for (const group of groups) {
      if (groupMatches(group, line))
        reaching.set(group.promotionId, nameOf.get(group.promotionId) ?? group.promotionName);
    }
    return {
      variantId: row.id,
      productId: row.product.id,
      productName: row.product.name,
      productSlug: row.product.slug,
      brandName: row.product.brand.name,
      categoryName: row.product.category.name,
      modelCode: suggestedModelCode(row.sku),
      sku: row.sku,
      color: row.color,
      regularPrice: (row.priceOverride ?? row.product.basePrice).toNumber(),
      stock: row.stock,
      inStock: row.stock > 0,
      photoPublicIds: row.images.map((i) => i.cloudinaryPublicId),
      promotions: [...reaching].map(([pid, name]) => ({ id: pid, name })),
    };
  });
}

/** The ONE where of the wizard: catalog and catalog/ids both use it. */
async function filtersWhere(filters: CatalogFilters): Promise<Prisma.ProductVariantWhereInput> {
  const [modelCodeIds, facetClauses] = await Promise.all([
    modelCodeIdsFor(filters),
    resolveFacetFilters(filters),
  ]);
  return catalogWhere(filters, modelCodeIds, facetClauses);
}

// RF-22: groups of colors/materials of the wizard population (the same base
// as catalogWhere: variants of products not deleted, no user filters).
interface FacetRow {
  color: string | null;
  material: string | null;
  product_id: string;
  color_tones: string[];
  variants: bigint;
}

interface FacetAcc {
  variants: number;
  products: Set<string>;
  spellings: Map<string, number>;
  tones: Set<string>;
  singleTone: boolean;
}

function newAcc(): FacetAcc {
  return {
    variants: 0,
    products: new Set(),
    spellings: new Map(),
    tones: new Set(),
    singleTone: true,
  };
}

function finishFacets(groups: Map<string, FacetAcc>, withTone: boolean): PromotionFacetDto[] {
  return [...groups]
    .map(([key, acc]): PromotionFacetDto => {
      const ranked = [...acc.spellings].sort(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "es"),
      );
      const tone =
        withTone && acc.singleTone && acc.tones.size === 1
          ? ([...acc.tones][0] as ColorTone)
          : null;
      return {
        key,
        label: key === FACET_NONE ? "Sin cargar" : (ranked[0]?.[0] ?? key),
        variants: acc.variants,
        products: acc.products.size,
        spellings: ranked.map(([spelling]) => spelling),
        tone,
      };
    })
    .sort((a, b) =>
      a.key === FACET_NONE ? 1 : b.key === FACET_NONE ? -1 : a.label.localeCompare(b.label, "es"),
    );
}

export async function catalogFacets(): Promise<PromotionCatalogFacetsDto> {
  // One aggregated query over raw spellings; all the normalization is JS.
  const rows = await prisma.$queryRaw<FacetRow[]>`
    SELECT v.color, v.material, v.product_id, v.color_tones, COUNT(*) AS variants
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    WHERE p.deleted_at IS NULL
    GROUP BY v.color, v.material, v.product_id, v.color_tones`;
  const colors = new Map<string, FacetAcc>();
  const materials = new Map<string, FacetAcc>();
  const add = (
    groups: Map<string, FacetAcc>,
    raw: string | null,
    row: FacetRow,
    tones: string[] | null,
  ) => {
    const key = facetKey(raw);
    const acc = groups.get(key) ?? newAcc();
    const count = Number(row.variants);
    acc.variants += count;
    acc.products.add(row.product_id);
    if (raw !== null && key !== FACET_NONE) {
      const spelling = raw.trim().replace(/\s+/g, " ");
      acc.spellings.set(spelling, (acc.spellings.get(spelling) ?? 0) + count);
    }
    if (tones) {
      if (tones.length === 1) acc.tones.add(tones[0]!);
      else acc.singleTone = false;
    }
    groups.set(key, acc);
  };
  for (const row of rows) {
    const tones =
      facetKey(row.color) === FACET_NONE
        ? null
        : effectiveTones({ color: row.color, colorTones: row.color_tones });
    add(colors, row.color, row, tones);
    add(materials, row.material, row, null);
  }
  return { colors: finishFacets(colors, true), materials: finishFacets(materials, false) };
}

export async function catalogPage(
  query: CatalogQuery,
  now = new Date(),
): Promise<PromotionCatalogPageDto> {
  const where = await filtersWhere(query);
  const [total, products, rows] = await Promise.all([
    prisma.productVariant.count({ where }),
    prisma.productVariant.groupBy({ by: ["productId"], where }),
    prisma.productVariant.findMany({
      where,
      orderBy: CATALOG_ORDER,
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: CATALOG_ROW_SELECT,
    }),
  ]);
  return {
    rows: await toCatalogRows(rows, now),
    page: query.page,
    pageSize: query.pageSize,
    total,
    totalProducts: products.length,
  };
}

export async function catalogIds(filters: CatalogFilters): Promise<PromotionCatalogIdsDto> {
  const where = await filtersWhere(filters);
  const rows = await prisma.productVariant.findMany({
    where,
    orderBy: CATALOG_ORDER,
    take: PROMOTION_SELECT_ALL_LIMIT + 1,
    select: { id: true, productId: true },
  });
  const truncated = rows.length > PROMOTION_SELECT_ALL_LIMIT;
  const kept = truncated ? rows.slice(0, PROMOTION_SELECT_ALL_LIMIT) : rows;
  return {
    variantIds: kept.map((r) => r.id),
    productCount: new Set(kept.map((r) => r.productId)).size,
    truncated,
  };
}

export async function catalogByIds(
  variantIds: string[],
  now = new Date(),
): Promise<{ rows: PromotionCatalogRowDto[] }> {
  const rows = await prisma.productVariant.findMany({
    where: { id: { in: variantIds }, product: { deletedAt: null } },
    orderBy: CATALOG_ORDER,
    select: CATALOG_ROW_SELECT,
  });
  return { rows: await toCatalogRows(rows, now) };
}
