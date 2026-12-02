import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { COMPLETE_PRODUCT_WHERE } from "../lib/product-completeness.js";
import { catalogKindWhere } from "../lib/product-kind.js";
import { normalizeSkuText } from "../lib/model-code.js";
import { variantDisplayPricing, type PricingGroup } from "../lib/pricing/engine.js";
import type { ProductKind } from "@soluciones-opticas/shared";
import type { ProductCardPromotionDto } from "@soluciones-opticas/shared";
import {
  centsToNumber,
  displayLine,
  groupLabel,
  loadActiveGroups,
  type DisplayProduct,
  type DisplayVariant,
  type ListingPrice,
} from "./pricing.service.js";

// RF-19 — public promotions section. The category with this slug lists the
// UNION (deduplicated by product) of (a) the products associated with it
// (history, preserved as is) and (b) the products with at least one variant
// reached by a promotion that is publicly applicable right now
// (docs/PROMOCIONES.md, "Sección pública de promociones"). Computed on every
// request from the promotions in force: no cache, so activating, pausing,
// editing or the passing of `endsAt` show up on the next request.

export const PROMOTIONS_CATEGORY_SLUG = "promociones";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Products with a promoted variant: ids to add to the category's own. */
export async function loadPromotedProductIds(
  kind: ProductKind,
  groups?: PricingGroup[],
): Promise<string[]> {
  const active = groups ?? (await loadActiveGroups());
  if (active.length === 0) return [];

  const productIds = new Set<string>();
  const variantIds = new Set<string>();
  const brandIds = new Set<string>();
  const categoryIds = new Set<string>();
  const modelCodes = new Set<string>();
  for (const group of active) {
    for (const target of group.targets) {
      if (target.excluded) continue;
      switch (target.type) {
        case "PRODUCT":
          productIds.add(target.targetId);
          break;
        case "VARIANT":
          variantIds.add(target.targetId);
          break;
        case "BRAND":
          brandIds.add(target.targetId);
          break;
        case "CATEGORY":
          categoryIds.add(target.targetId);
          break;
        case "MODEL_CODE": {
          const code = normalizeSkuText(target.targetId);
          if (code) modelCodes.add(code);
          break;
        }
      }
    }
  }

  // Candidates: one query, a superset narrowed in SQL (the ids of each target
  // type, and the model codes by their normalized SKU); the engine's own
  // rules decide below. Ids that are not uuids can never match a row.
  const uuids = (ids: Set<string>) => [...ids].filter((id) => UUID.test(id));
  const codePatterns = [...modelCodes].map((code) => `%${code}%`);
  // Only the conditions that exist (the SKU normalization is the costly one).
  // `IN (SELECT unnest(...))`, not `= ANY($1::uuid[])`: under the generic plan
  // Postgres reuses after 5 runs, that cast ran once per row (180 ms vs 5 ms).
  const reach: Prisma.Sql[] = [];
  const ofType = (column: string, ids: Set<string>) => {
    const list = uuids(ids);
    if (list.length > 0)
      reach.push(Prisma.sql`${Prisma.raw(column)} IN (SELECT unnest(${list}::uuid[]))`);
  };
  ofType("p.id", productIds);
  ofType("v.id", variantIds);
  ofType("p.brand_id", brandIds);
  ofType("p.category_id", categoryIds);
  if (codePatterns.length > 0) {
    reach.push(Prisma.sql`regexp_replace(upper(translate(lower(v.sku),
      'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc')), '[^A-Z0-9]', '', 'g')
      LIKE ANY(${codePatterns}::text[])`);
  }
  if (reach.length === 0) return [];
  const kindSql =
    kind === "ACCESSORY"
      ? Prisma.sql`p.kind = 'ACCESSORY' AND p.sold_individually = true`
      : Prisma.sql`p.kind = 'FRAME'`;
  const candidates = await prisma.$queryRaw<
    {
      id: string;
      sku: string;
      priceOverride: string | null;
      productId: string;
      brandId: string;
      categoryId: string;
      basePrice: string;
    }[]
  >`
    SELECT v.id, v.sku, v.price_override::text AS "priceOverride", p.id AS "productId",
           p.brand_id AS "brandId", p.category_id AS "categoryId", p.base_price::text AS "basePrice"
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    WHERE p.deleted_at IS NULL AND ${kindSql}
      AND EXISTS (SELECT 1 FROM product_variants cv JOIN product_images ci ON ci.variant_id = cv.id
                  WHERE cv.product_id = p.id)
      AND (${Prisma.join(reach, " OR ")})
  `;

  const promoted = new Set<string>();
  for (const variant of candidates) {
    if (promoted.has(variant.productId)) continue;
    const display = variantDisplayPricing({
      line: displayLine(
        {
          id: variant.productId,
          brandId: variant.brandId,
          categoryId: variant.categoryId,
          basePrice: new Prisma.Decimal(variant.basePrice),
        },
        {
          id: variant.id,
          sku: variant.sku,
          priceOverride: variant.priceOverride ? new Prisma.Decimal(variant.priceOverride) : null,
        },
      ),
      groups: active,
      transferPercentBp: null,
      installments: null,
    });
    // A real reduction, or a 2x1 the variant takes part in. Transfer never.
    if (display.promotion) promoted.add(variant.productId);
  }
  return [...promoted];
}

/** Card of the promotions section: the price and badge of a variant that is
 * really promoted — never of one without the benefit. Preference: variants
 * with a real discount over 2x1 ones, in stock over out of stock, then the
 * lowest final price. null when no variant is promoted (a product that is
 * there only by its historical association): the plain card applies. */
export function promotedListingFor(
  groups: PricingGroup[],
  product: DisplayProduct,
  variants: (DisplayVariant & { stock: number })[],
): (ListingPrice & { promotion: ProductCardPromotionDto }) | null {
  const entries = variants.map((variant) => ({
    ...variantDisplayPricing({
      line: displayLine(product, variant),
      groups,
      transferPercentBp: null,
      installments: null,
    }),
    inStock: variant.stock > 0,
  }));
  const promoted = entries.filter((entry) => entry.promotion);
  if (promoted.length === 0) return null;
  const discounted = promoted.filter((entry) => entry.promotion && !entry.promotion.conditional);
  const kindPool = discounted.length > 0 ? discounted : promoted;
  const pool = kindPool.some((entry) => entry.inStock)
    ? kindPool.filter((entry) => entry.inStock)
    : kindPool;
  const best = pool.reduce((a, b) =>
    b.finalCents < a.finalCents ||
    (b.finalCents === a.finalCents && b.regularCents < a.regularCents)
      ? b
      : a,
  );
  const reduced = best.finalCents < best.regularCents;
  const group = best.promotion!.group;
  return {
    price: centsToNumber(best.finalCents),
    priceFrom: new Set(pool.map((entry) => entry.finalCents)).size > 1,
    compareAtPrice: reduced ? centsToNumber(best.regularCents) : null,
    discountPercent: reduced ? best.discountPercent : null,
    promotion: {
      kind: group.kind,
      label: groupLabel(group),
      conditional: best.promotion!.conditional,
      endsAt: group.endsAt?.toISOString() ?? null,
      selectedVariantsOnly: promoted.length < entries.length,
    },
  };
}

/** Products listed under the promotions category (the union, as the listing). */
export async function countPromotionsProducts(): Promise<number> {
  const ids = await loadPromotedProductIds("FRAME");
  return prisma.product.count({
    where: {
      deletedAt: null,
      ...catalogKindWhere("FRAME"),
      AND: [
        COMPLETE_PRODUCT_WHERE,
        { OR: [{ category: { slug: PROMOTIONS_CATEGORY_SLUG } }, { id: { in: ids } }] },
      ],
    },
  });
}
