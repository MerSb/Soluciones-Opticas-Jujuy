// Pure pricing engine (ADR-0037, docs/PROMOCIONES.md §2–§6). No database, no
// services: money in integer cents (bigint), percentages in basis points
// (1250 = 12.50 %). Same input → same output, whatever the input order.

export type PricingTarget = {
  type: "PRODUCT" | "VARIANT" | "BRAND" | "CATEGORY" | "MODEL_CODE";
  targetId: string;
  excluded: boolean;
};

export interface PricingGroup {
  promotionId: string;
  promotionName: string;
  publicLabel: string | null;
  kind: "PERCENTAGE" | "FIXED_AMOUNT" | "TWO_FOR_ONE";
  groupId: string;
  percentBp: number | null;
  amountOffCents: bigint | null;
  startsAt: Date;
  endsAt: Date | null;
  targets: PricingTarget[];
}

export interface PricingLine {
  key: string;
  variantId: string;
  productId: string;
  brandId: string;
  categoryId: string;
  modelCode: string | null;
  /** Frame price: the base of every discount. */
  baseUnitCents: bigint;
  /** Lens price: never discounted. */
  extraUnitCents: bigint;
  quantity: number;
}

export type Benefit =
  | {
      source: "PROMOTION";
      promotionId: string;
      groupId: string;
      kind: "PERCENTAGE" | "FIXED_AMOUNT" | "TWO_FOR_ONE";
      name: string;
      label: string | null;
      percentBp: number | null;
      amountOffCents: bigint | null;
    }
  | { source: "BANK_TRANSFER"; percentBp: number };

export interface PricedLine {
  key: string;
  regularUnitCents: bigint;
  regularLineCents: bigint;
  discountCents: bigint;
  lineCents: bigint;
  bonifiedQuantity: number;
  benefit: Benefit | null;
}

export interface Application {
  benefit: Benefit;
  discountCents: bigint;
  lineKeys: string[];
}

export const PRICING_RULES_ID =
  "promo-v1:per-unit-non-stackable;2x1-cheapest-half;floor-cents;transfer-alternative";

const BP = 10000n;

function normalizeCode(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function targetHits(target: PricingTarget, line: PricingLine): boolean {
  switch (target.type) {
    case "PRODUCT":
      return target.targetId === line.productId;
    case "VARIANT":
      return target.targetId === line.variantId;
    case "BRAND":
      return target.targetId === line.brandId;
    case "CATEGORY":
      return target.targetId === line.categoryId;
    case "MODEL_CODE": {
      if (!line.modelCode) return false;
      const wanted = normalizeCode(target.targetId);
      return wanted !== "" && wanted === normalizeCode(line.modelCode);
    }
  }
}

/** Included by any non-excluded target and hit by no exclusion. No inclusions → reaches nothing. */
export function groupMatches(group: PricingGroup, line: PricingLine): boolean {
  let included = false;
  for (const target of group.targets) {
    if (!targetHits(target, line)) continue;
    if (target.excluded) return false;
    included = true;
  }
  return included;
}

export function discountPercentOf(regularCents: bigint, discountCents: bigint): number | null {
  if (discountCents <= 0n || regularCents <= 0n) return null;
  return Number((discountCents * 100n) / regularCents);
}

function pctUnit(baseUnit: bigint, bp: number): bigint {
  return (baseUnit * BigInt(bp)) / BP;
}

function unitDiscount(group: PricingGroup, baseUnit: bigint): bigint {
  if (group.kind === "PERCENTAGE") return pctUnit(baseUnit, group.percentBp ?? 0);
  if (group.kind === "FIXED_AMOUNT") {
    const off = group.amountOffCents ?? 0n;
    return off < baseUnit ? off : baseUnit;
  }
  return 0n;
}

interface Evaluation {
  total: bigint;
  perLine: Map<string, { discount: bigint; bonified: number }>;
}

function evaluateGroup(group: PricingGroup, lines: PricingLine[]): Evaluation {
  const perLine = new Map<string, { discount: bigint; bonified: number }>();
  let total = 0n;
  if (group.kind === "TWO_FOR_ONE") {
    const units = lines.flatMap((l) =>
      Array.from({ length: l.quantity }, () => ({
        key: l.key,
        variantId: l.variantId,
        base: l.baseUnitCents,
      })),
    );
    units.sort((a, b) => {
      if (a.base !== b.base) return a.base > b.base ? -1 : 1;
      if (a.variantId !== b.variantId) return a.variantId < b.variantId ? -1 : 1;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
    const free = Math.floor(units.length / 2);
    for (const u of units.slice(units.length - free)) {
      const cur = perLine.get(u.key) ?? { discount: 0n, bonified: 0 };
      cur.discount += u.base;
      cur.bonified += 1;
      perLine.set(u.key, cur);
      total += u.base;
    }
    for (const l of lines)
      if (!perLine.has(l.key)) perLine.set(l.key, { discount: 0n, bonified: 0 });
  } else {
    for (const l of lines) {
      const d = unitDiscount(group, l.baseUnitCents) * BigInt(l.quantity);
      perLine.set(l.key, { discount: d, bonified: 0 });
      total += d;
    }
  }
  return { total, perLine };
}

function compareGroups(a: PricingGroup, b: PricingGroup): number {
  const t = a.startsAt.getTime() - b.startsAt.getTime();
  if (t !== 0) return t;
  if (a.promotionId !== b.promotionId) return a.promotionId < b.promotionId ? -1 : 1;
  return a.groupId < b.groupId ? -1 : a.groupId > b.groupId ? 1 : 0;
}

function promotionBenefit(g: PricingGroup): Benefit {
  return {
    source: "PROMOTION",
    promotionId: g.promotionId,
    groupId: g.groupId,
    kind: g.kind,
    name: g.promotionName,
    label: g.publicLabel,
    percentBp: g.percentBp,
    amountOffCents: g.amountOffCents,
  };
}

export function priceCart(input: {
  lines: PricingLine[];
  groups: PricingGroup[];
  paymentMethod: "MERCADOPAGO" | "BANK_TRANSFER";
  transferPercentBp: number | null;
}): {
  lines: PricedLine[];
  applications: Application[];
  regularSubtotalCents: bigint;
  discountTotalCents: bigint;
  itemsSubtotalCents: bigint;
} {
  const { lines, groups } = input;
  const assigned = new Map<
    string,
    { benefit: Benefit; discount: bigint; bonified: number; appIndex: number }
  >();
  const apps: { benefit: Benefit; keys: string[] }[] = [];
  const used = new Set<PricingGroup>();

  for (;;) {
    const free = lines.filter((l) => !assigned.has(l.key));
    if (free.length === 0) break;
    let best: { group: PricingGroup; reached: PricingLine[]; ev: Evaluation } | null = null;
    for (const group of groups) {
      if (used.has(group)) continue;
      const reached = free.filter((l) => groupMatches(group, l));
      if (reached.length === 0) continue;
      const ev = evaluateGroup(group, reached);
      if (ev.total <= 0n) continue;
      if (
        !best ||
        ev.total > best.ev.total ||
        (ev.total === best.ev.total && compareGroups(group, best.group) < 0)
      ) {
        best = { group, reached, ev };
      }
    }
    if (!best) break;
    used.add(best.group);
    const benefit = promotionBenefit(best.group);
    const appIndex = apps.length;
    apps.push({ benefit, keys: best.reached.map((l) => l.key) });
    for (const l of best.reached) {
      const r = best.ev.perLine.get(l.key)!;
      assigned.set(l.key, { benefit, discount: r.discount, bonified: r.bonified, appIndex });
    }
  }

  // Bank transfer: the alternative to a promotion, never in addition.
  const bp = input.transferPercentBp;
  const transferOn = input.paymentMethod === "BANK_TRANSFER" && bp !== null && bp > 0;
  const byKey = new Map(lines.map((l) => [l.key, l]));
  const transferDiscount = (l: PricingLine) =>
    pctUnit(l.baseUnitCents, bp ?? 0) * BigInt(l.quantity);
  if (transferOn) {
    apps.forEach((app, idx) => {
      const promoTotal = app.keys.reduce((s, k) => s + assigned.get(k)!.discount, 0n);
      const transferTotal = app.keys.reduce((s, k) => s + transferDiscount(byKey.get(k)!), 0n);
      if (transferTotal > promoTotal) {
        for (const k of app.keys) if (assigned.get(k)!.appIndex === idx) assigned.delete(k);
      }
    });
  }
  const transferBenefit: Benefit | null = transferOn
    ? { source: "BANK_TRANSFER", percentBp: bp! }
    : null;

  const priced: PricedLine[] = lines.map((l) => {
    const regularUnit = l.baseUnitCents + l.extraUnitCents;
    const regularLine = regularUnit * BigInt(l.quantity);
    let discount = 0n;
    let bonified = 0;
    let benefit: Benefit | null = null;
    const a = assigned.get(l.key);
    if (a) {
      discount = a.discount;
      bonified = a.bonified;
      benefit = a.benefit;
    } else if (transferBenefit) {
      discount = transferDiscount(l);
      benefit = discount > 0n ? transferBenefit : null;
    }
    if (discount > regularLine) discount = regularLine;
    if (discount < 0n) discount = 0n;
    if (discount === 0n) {
      benefit = benefit?.source === "BANK_TRANSFER" ? null : benefit;
    }
    return {
      key: l.key,
      regularUnitCents: regularUnit,
      regularLineCents: regularLine,
      discountCents: discount,
      lineCents: regularLine - discount,
      bonifiedQuantity: bonified,
      benefit,
    };
  });

  // Applications: surviving promotions, then one merged transfer application.
  const applications: Application[] = [];
  const pricedByKey = new Map(priced.map((p) => [p.key, p]));
  apps.forEach((app, idx) => {
    const keys = app.keys.filter((k) => assigned.get(k)?.appIndex === idx);
    if (keys.length === 0) return;
    const discountCents = keys.reduce((s, k) => s + pricedByKey.get(k)!.discountCents, 0n);
    applications.push({ benefit: app.benefit, discountCents, lineKeys: keys });
  });
  if (transferBenefit) {
    const keys = priced.filter((p) => p.benefit?.source === "BANK_TRANSFER").map((p) => p.key);
    if (keys.length > 0) {
      applications.push({
        benefit: transferBenefit,
        discountCents: keys.reduce((s, k) => s + pricedByKey.get(k)!.discountCents, 0n),
        lineKeys: keys,
      });
    }
  }

  const regularSubtotalCents = priced.reduce((s, p) => s + p.regularLineCents, 0n);
  const discountTotalCents = priced.reduce((s, p) => s + p.discountCents, 0n);
  return {
    lines: priced,
    applications,
    regularSubtotalCents,
    discountTotalCents,
    itemsSubtotalCents: regularSubtotalCents - discountTotalCents,
  };
}

/** Prices shown on a variant (quantity 1). Only unconditional promotions reduce finalCents. */
export function variantDisplayPricing(input: {
  line: PricingLine;
  groups: PricingGroup[];
  transferPercentBp: number | null;
  installments: { count: number; interestFree: boolean; appliesToDiscounted: boolean } | null;
}): {
  regularCents: bigint;
  finalCents: bigint;
  discountPercent: number | null;
  promotion: { group: PricingGroup; conditional: boolean } | null;
  transferCents: bigint | null;
  installments: { count: number; amountCents: bigint; interestFree: boolean } | null;
} {
  const { line } = input;
  const regularCents = line.baseUnitCents + line.extraUnitCents;
  let best: { group: PricingGroup; d: bigint } | null = null;
  let conditional: PricingGroup | null = null;
  for (const group of input.groups) {
    if (!groupMatches(group, line)) continue;
    if (group.kind === "TWO_FOR_ONE") {
      if (!conditional || compareGroups(group, conditional) < 0) conditional = group;
      continue;
    }
    const d = unitDiscount(group, line.baseUnitCents);
    if (d <= 0n) continue;
    if (!best || d > best.d || (d === best.d && compareGroups(group, best.group) < 0)) {
      best = { group, d };
    }
  }
  const promoDiscount = best ? best.d : 0n;
  const finalCents = regularCents - promoDiscount;
  const promotion = best
    ? { group: best.group, conditional: false }
    : conditional
      ? { group: conditional, conditional: true }
      : null;

  let transferCents: bigint | null = null;
  const bp = input.transferPercentBp;
  if (bp !== null && bp > 0) {
    const t = pctUnit(line.baseUnitCents, bp);
    const cents = regularCents - (t > promoDiscount ? t : promoDiscount);
    if (cents < finalCents) transferCents = cents;
  }

  let installments: { count: number; amountCents: bigint; interestFree: boolean } | null = null;
  const cfg = input.installments;
  if (cfg && cfg.count > 0 && !(promoDiscount > 0n && !cfg.appliesToDiscounted)) {
    const n = BigInt(cfg.count);
    installments = {
      count: cfg.count,
      amountCents: (finalCents + n - 1n) / n,
      interestFree: cfg.interestFree,
    };
  }

  return {
    regularCents,
    finalCents,
    discountPercent: discountPercentOf(regularCents, promoDiscount),
    promotion,
    transferCents,
    installments,
  };
}

/** Mercado Pago items for a line: Σ quantity × unitCents = lineCents. */
export function mercadoPagoItemSplit(
  lineCents: bigint,
  quantity: number,
): { quantity: number; unitCents: bigint }[] {
  if (lineCents <= 0n || quantity <= 0) return [];
  const q = BigInt(quantity);
  if (lineCents % q === 0n) return [{ quantity, unitCents: lineCents / q }];
  const floor = lineCents / q;
  const items: { quantity: number; unitCents: bigint }[] = [];
  if (floor > 0n && quantity > 1) items.push({ quantity: quantity - 1, unitCents: floor });
  items.push({ quantity: 1, unitCents: lineCents - floor * (q - 1n) });
  return items;
}
