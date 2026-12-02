import { prisma } from "../lib/prisma.js";
import { PROMOTIONS_CATEGORY_SLUG, countPromotionsProducts } from "./promoted-products.service.js";
import type { CategorySummary } from "@soluciones-opticas/shared";

export async function listCategories(): Promise<CategorySummary[]> {
  const categories = await prisma.category.findMany({
    where: { deletedAt: null },
    orderBy: { name: "asc" },
    select: {
      name: true,
      slug: true,
      // Frames only: accessories live in their own section (ADR-0028).
      _count: { select: { products: { where: { deletedAt: null, kind: "FRAME" } } } },
    },
  });

  // RF-19: "promociones" counts what its listing shows (own products + the
  // ones with a promotion in force now), computed per request.
  const promotionsCount = categories.some((category) => category.slug === PROMOTIONS_CATEGORY_SLUG)
    ? await countPromotionsProducts()
    : 0;

  return categories.map((category) => ({
    name: category.name,
    slug: category.slug,
    productCount:
      category.slug === PROMOTIONS_CATEGORY_SLUG ? promotionsCount : category._count.products,
  }));
}
