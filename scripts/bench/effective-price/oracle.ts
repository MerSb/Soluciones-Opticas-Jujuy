// The oracle: listingPriceFor over every publishable product (what the card shows).
import { Prisma } from "@prisma/client";
import { prisma } from "../../../apps/api/src/lib/prisma.js";
import {
  listingPriceFor,
  loadActiveGroups,
} from "../../../apps/api/src/services/pricing.service.js";

export interface OracleProduct {
  id: string;
  name: string;
  slug: string;
  kind: string;
  brandSlug: string;
  categorySlug: string;
  cents: number;
}

export async function oracle(): Promise<Map<string, OracleProduct>> {
  const [products, groups] = await Promise.all([
    prisma.product.findMany({
      where: { deletedAt: null, variants: { some: { images: { some: {} } } } },
      select: {
        id: true,
        name: true,
        slug: true,
        kind: true,
        brandId: true,
        categoryId: true,
        basePrice: true,
        soldIndividually: true,
        brand: { select: { slug: true } },
        category: { select: { slug: true } },
        variants: { select: { id: true, sku: true, stock: true, priceOverride: true } },
      },
    }),
    loadActiveGroups(),
  ]);
  const out = new Map<string, OracleProduct>();
  for (const p of products) {
    if (p.kind === "ACCESSORY" && !p.soldIndividually) continue;
    const price = listingPriceFor(
      groups,
      {
        id: p.id,
        brandId: p.brandId,
        categoryId: p.categoryId,
        basePrice: p.basePrice as Prisma.Decimal,
      },
      p.variants,
    );
    out.set(p.id, {
      id: p.id,
      name: p.name,
      slug: p.slug,
      kind: p.kind,
      brandSlug: p.brand.slug,
      categorySlug: p.category.slug,
      cents: Math.round(price.price * 100),
    });
  }
  return out;
}

const cmpC = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Expected id order of a price sort with brand / kind / price-range filters (no q/colors). */
export function expectedOrder(
  all: Map<string, OracleProduct>,
  f: {
    sort: "price_asc" | "price_desc";
    brand?: string;
    kind?: string;
    minPrice?: number;
    maxPrice?: number;
  },
): OracleProduct[] {
  const dir = f.sort === "price_desc" ? -1 : 1;
  return [...all.values()]
    .filter((p) => p.kind === (f.kind ?? "FRAME"))
    .filter((p) => !f.brand || p.brandSlug === f.brand)
    .filter(
      (p) =>
        (f.minPrice === undefined || p.cents / 100 >= f.minPrice) &&
        (f.maxPrice === undefined || p.cents / 100 <= f.maxPrice),
    )
    .sort((a, b) => dir * (a.cents - b.cents) || cmpC(a.name, b.name) || cmpC(a.id, b.id));
}
