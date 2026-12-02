import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { IMAGE_ORDER } from "../lib/image-order.js";
import { computeInStock } from "../lib/product-availability.js";
import { COMPLETE_PRODUCT_WHERE } from "../lib/product-completeness.js";
import { FRAME_WHERE, PUBLIC_KIND_WHERE, catalogKindWhere } from "../lib/product-kind.js";
import { listingPrice } from "../lib/listing-price.js";
import { suggestedModelCode } from "../lib/model-code.js";
import {
  listingPriceFor,
  loadActiveGroups,
  loadPricingContext,
  variantPricingDto,
} from "./pricing.service.js";
import {
  PROMOTIONS_CATEGORY_SLUG,
  loadPromotedProductIds,
  promotedListingFor,
} from "./promoted-products.service.js";
import { normalizeShape } from "./recommendation/normalize.js";
import {
  OFFICIAL_FRAME_SHAPES,
  canonicalShape,
  extractShapePhrases,
  shapeKeys,
} from "../lib/frame-shapes.js";
import { PRODUCT_LENS_TYPES_ARGS, toPublicLensTypeDto } from "./lens-configuration.service.js";
import type { PublicColorOptionDto, PublicShapeOptionDto } from "@soluciones-opticas/shared";
import type { ProductSort, ProductsListQuery } from "../schemas/products.schema.js";
import type {
  BrandRef,
  CategoryRef,
  Paginated,
  ProductDetail,
  ProductImageDto,
  ProductKind,
  ProductListItem,
  StylePreference,
} from "@soluciones-opticas/shared";
import { COLOR_TONES, colorSwatches, effectiveTones, legacyToneMap } from "../lib/color-tones.js";

interface CoreProductRow {
  id: string;
  name: string;
  slug: string;
  kind: ProductKind;
  shape: string | null;
  styles: string[];
  basePrice: number;
  lensWidth: number | null;
  bridgeWidth: number | null;
  templeLength: number | null;
  lensHeight: number | null;
  frameWidth: number | null;
  brand: BrandRef;
  category: CategoryRef;
}

interface RawSearchRow {
  id: string;
  name: string;
  slug: string;
  kind: ProductKind;
  shape: string | null;
  styles: string[];
  basePrice: number;
  lensWidth: number | null;
  bridgeWidth: number | null;
  templeLength: number | null;
  lensHeight: number | null;
  frameWidth: number | null;
  brandName: string;
  brandSlug: string;
  categoryName: string;
  categorySlug: string;
}

export async function listProducts(query: ProductsListQuery): Promise<Paginated<ProductListItem>> {
  const { page, limit, q } = query;
  const offset = (page - 1) * limit;

  // RF-19: the promotions category is the union of its own products and the
  // ones with a promotion in force now; the same groups price the cards.
  const promoGroups = query.category === PROMOTIONS_CATEGORY_SLUG ? await loadActiveGroups() : null;
  const promotedIds = promoGroups ? await loadPromotedProductIds(query.kind, promoGroups) : null;

  // A palette filter ranks plain matches first: only the SQL path can.
  const { rows, total } =
    q || query.colors?.length
      ? await searchProducts(query, q, limit, offset, promotedIds)
      : await filterProducts(query, limit, offset, promotedIds);

  const data = await attachListingExtras(rows, promoGroups);

  return {
    data,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export async function getProductBySlug(slug: string): Promise<ProductDetail | null> {
  // An incomplete product (no variant, or a variant with no image) must
  // 404 exactly like a nonexistent one — never reveal that it exists as
  // some kind of draft (Real Catalog Readiness).
  // ADR-0028: a frame, or an accessory sold on its own.
  const product = await prisma.product.findUnique({
    where: { slug, deletedAt: null, ...COMPLETE_PRODUCT_WHERE, ...PUBLIC_KIND_WHERE },
    select: {
      id: true,
      brandId: true,
      categoryId: true,
      name: true,
      slug: true,
      kind: true,
      accessoryRole: true,
      shape: true,
      styles: true,
      basePrice: true,
      lensWidth: true,
      bridgeWidth: true,
      templeLength: true,
      lensHeight: true,
      frameWidth: true,
      brand: { select: { name: true, slug: true } },
      category: { select: { name: true, slug: true } },
      variants: {
        select: {
          id: true,
          color: true,
          colorTones: true,
          material: true,
          label: true,
          sku: true,
          stock: true,
          priceOverride: true,
          images: {
            orderBy: IMAGE_ORDER,
            select: { cloudinaryPublicId: true, alt: true, isPrimary: true },
          },
        },
      },
      // ADR-0023: explicitly compatible lens types only — empty for every
      // product without lens configuration. Never part of completeness.
      lensTypes: PRODUCT_LENS_TYPES_ARGS,
    },
  });

  if (!product) return null;

  const pricingContext = await loadPricingContext();

  return {
    name: product.name,
    slug: product.slug,
    kind: product.kind,
    accessoryRole: product.accessoryRole,
    brand: product.brand,
    category: product.category,
    shape: product.shape,
    styles: product.styles as StylePreference[],
    price: product.basePrice.toNumber(),
    frameMeasurements: {
      lensWidth: product.lensWidth,
      bridgeWidth: product.bridgeWidth,
      templeLength: product.templeLength,
      lensHeight: product.lensHeight,
      frameWidth: product.frameWidth,
    },
    variants: product.variants.map((variant) => ({
      id: variant.id,
      color: variant.color,
      material: variant.material,
      label: variant.label,
      // Stored tones, or the explicit legacy ones of its text (display only).
      colorTones: effectiveTones(variant),
      sku: variant.sku,
      // Effective price: the variant's override when set, else the
      // product's base price. Not the raw priceOverride column — a
      // frontend needs "what does this cost", not "is there an override".
      price: (variant.priceOverride ?? product.basePrice).toNumber(),
      // Exact stock counts are inventory data, not public catalog data —
      // "Do not expose fields that are not needed publicly" (brief §6).
      // A product page needs to know availability, not the count.
      inStock: variant.stock > 0,
      // RF-16: prices (regular, promotional, transfer, installments) are the
      // API's; maxQuantity is the most a buyer may pick, never the stock.
      pricing: variantPricingDto(pricingContext, product, variant),
      maxQuantity: Math.min(variant.stock, 10),
      modelCode: suggestedModelCode(variant.sku),
      images: variant.images.map((image) => ({
        publicId: image.cloudinaryPublicId,
        alt: image.alt,
        isPrimary: image.isPrimary,
      })),
    })),
    // Accessories never carry lens types (refused by the admin API).
    lensTypes:
      product.kind === "FRAME"
        ? product.lensTypes.map(({ lensType }) => toPublicLensTypeDto(lensType))
        : [],
  };
}

// -------- no-search path: plain Prisma query builder --------

async function filterProducts(
  query: ProductsListQuery,
  limit: number,
  offset: number,
  promotedIds: string[] | null,
): Promise<{ rows: CoreProductRow[]; total: number }> {
  const hasVariantFilter = Boolean(query.color || query.material);

  // COMPLETE_PRODUCT_WHERE and the color/material filter both constrain
  // `variants`, but they're independent conditions — a color match and
  // the "some variant has an image" check don't need to be the same
  // variant. Combined via `AND` (each entry its own `some` subquery)
  // rather than merged into one `variants: { some: {...} } }` object,
  // which would wrongly require a single variant to satisfy both at
  // once and would silently drop one of the two conditions anyway (an
  // object spread collision, since both would set the same `variants`
  // key).
  const shapeValues = query.shape ? await storedShapeValues(query.shape) : null;
  const where: Prisma.ProductWhereInput = {
    deletedAt: null,
    ...(query.brand ? { brand: { slug: query.brand } } : {}),
    ...(query.category && !promotedIds ? { category: { slug: query.category } } : {}),
    ...(shapeValues ? { shape: { in: shapeValues } } : {}),
    AND: [
      COMPLETE_PRODUCT_WHERE,
      catalogKindWhere(query.kind),
      ...(promotedIds
        ? [{ OR: [{ category: { slug: query.category } }, { id: { in: promotedIds } }] }]
        : []),
      // `some` compiles to a WHERE EXISTS subquery — a product with N
      // matching variants is still returned once, never duplicated.
      ...(hasVariantFilter
        ? [
            {
              variants: {
                some: {
                  ...(query.color ? { color: query.color } : {}),
                  ...(query.material ? { material: query.material } : {}),
                },
              },
            },
          ]
        : []),
    ],
    ...(query.minPrice !== undefined || query.maxPrice !== undefined
      ? {
          basePrice: {
            ...(query.minPrice !== undefined ? { gte: query.minPrice } : {}),
            ...(query.maxPrice !== undefined ? { lte: query.maxPrice } : {}),
          },
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: toPrismaOrderBy(query.sort),
      skip: offset,
      take: limit,
      select: {
        id: true,
        name: true,
        slug: true,
        kind: true,
        shape: true,
        styles: true,
        basePrice: true,
        lensWidth: true,
        bridgeWidth: true,
        templeLength: true,
        lensHeight: true,
        frameWidth: true,
        brand: { select: { name: true, slug: true } },
        category: { select: { name: true, slug: true } },
      },
    }),
    prisma.product.count({ where }),
  ]);

  return {
    rows: rows.map((row) => ({ ...row, basePrice: row.basePrice.toNumber() })),
    total,
  };
}

// Every order ends in a total tie-break (…, id) so that paging never
// repeats or skips a product when many share the same price/name/date.
function toPrismaOrderBy(sort: ProductSort | undefined): Prisma.ProductOrderByWithRelationInput[] {
  switch (sort) {
    case "price_asc":
      return [{ basePrice: "asc" }, { name: "asc" }, { id: "asc" }];
    case "price_desc":
      return [{ basePrice: "desc" }, { name: "asc" }, { id: "asc" }];
    case "name_asc":
      return [{ name: "asc" }, { id: "asc" }];
    case "newest":
    case "relevance": // unreachable here — relevance requires q, which routes to searchProducts
    case undefined:
    default:
      return [{ createdAt: "desc" }, { id: "asc" }];
  }
}

// -------- search path: raw SQL --------
//
// Matching rule (fix for "TREBOL" being found in the admin but not in the
// shop): `p.name % q` alone compares the trigram set of the WHOLE name
// against the query, so a long name that contains the exact word scored
// ~0.18 — under pg_trgm's 0.3 threshold — and was dropped. A product now
// matches when EVERY word of the query appears (case- and
// accent-insensitive) in its name, brand, or one of its variants' SKU or
// color — or is a close fuzzy match of a word in the name (typo
// tolerance, `<%` = word_similarity, threshold 0.6). Only the
// completeness/kind conditions decide visibility — unpublished products
// stay out exactly as before.

// Lowercase + strip the Spanish accents, in SQL. translate() needs no
// extension (unaccent would require a new one in every environment).
const ACCENTED = "áàäâãéèëêíìïîóòöôõúùüûñç";
const UNACCENTED = "aaaaaeeeeiiiiooooouuuunc";

function normalizedSql(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`translate(lower(${column}), ${ACCENTED}, ${UNACCENTED})`;
}

export function normalizeSearchText(value: string): string {
  return value.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function searchTokens(q: string): string[] {
  return normalizeSearchText(q).split(" ").filter(Boolean).slice(0, 8);
}

function textMatchCondition(token: string): Prisma.Sql {
  const pattern = `%${escapeLike(token)}%`;
  // Typo tolerance only for real words — a 1–2 letter token has no
  // meaningful trigrams.
  const fuzzy =
    token.length >= 3 && !token.includes(" ")
      ? Prisma.sql`OR ${token} <% ${normalizedSql(Prisma.sql`p.name`)}`
      : Prisma.empty;
  return Prisma.sql`(
    ${normalizedSql(Prisma.sql`p.name`)} LIKE ${pattern}
    OR ${normalizedSql(Prisma.sql`b.name`)} LIKE ${pattern}
    OR EXISTS (
      SELECT 1 FROM product_variants sv
      WHERE sv.product_id = p.id
        AND (${normalizedSql(Prisma.sql`sv.sku`)} LIKE ${pattern}
             OR ${normalizedSql(Prisma.sql`coalesce(sv.color, '')`)} LIKE ${pattern})
    )
    ${fuzzy}
  )`;
}

// A product's shape, normalized like the dictionary keys (lib/frame-shapes.ts).
const SHAPE_SQL = Prisma.sql`trim(regexp_replace(regexp_replace(
  ${normalizedSql(Prisma.sql`coalesce(p.shape, '')`)}, '[-_]', ' ', 'g'), '\\s+', ' ', 'g'))`;

// Catalog normalization (docs/CATALOGO_NORMALIZACION.md): a synonym of an
// official shape ("gatito", "ojo de gato", "aviator"…) finds products of
// that shape — whatever spelling is stored — and still matches the text
// of names, brands, SKUs and colors like any other word.
function searchMatchCondition(q: string): Prisma.Sql {
  const normalized = normalizeSearchText(q);
  const { matches, rest } = extractShapePhrases(
    normalized.replace(/[-_]/g, " ").replace(/\s+/g, " "),
  );
  const words = matches.length > 0 ? rest.split(" ").filter(Boolean) : searchTokens(q);
  const shapeConditions = matches.map(
    ({ phrase, shape }) =>
      Prisma.sql`(${SHAPE_SQL} IN (${Prisma.join(shapeKeys(shape))}) OR ${textMatchCondition(phrase)})`,
  );
  const tokenConditions = [...shapeConditions, ...words.slice(0, 8).map(textMatchCondition)];
  return tokenConditions.length > 0
    ? Prisma.sql`(${Prisma.join(tokenConditions, " AND ")})`
    : Prisma.sql`FALSE`;
}

// Exact-word hits first, then the typo-tolerant ones.
function searchRelevance(q: string): Prisma.Sql {
  const normalizedQuery = normalizeSearchText(q);
  const pattern = `%${escapeLike(normalizedQuery)}%`;
  return Prisma.sql`(
    CASE WHEN ${normalizedSql(Prisma.sql`p.name`)} LIKE ${pattern} THEN 1 ELSE 0 END
    + word_similarity(${normalizedQuery}, ${normalizedSql(Prisma.sql`p.name`)})
  )`;
}

//
// Prisma's query builder has no equivalent of pg_trgm's `%` (similarity)
// operator or the similarity() function — only `contains`/ILIKE, which
// would find substrings but not typo-tolerant matches. Typo tolerance is
// the entire reason pg_trgm was chosen (see docs/DATABASE_DESIGN.md and
// ADR-0014), so this path uses $queryRaw, built exclusively through
// Prisma.sql/Prisma.join template composition — every interpolated value
// is parameterized by Prisma, never string-concatenated.

// Palette color filter (docs/COLORES.md). A variant matches when any of its
// tones is one of the chosen ones (OR). It is a *plain* match when, once a
// transparente finish next to another tone is set aside, it has a single
// tone and that tone was chosen. A product ranks in the plain group (0)
// if any variant is a plain match, else in the combined group (1); EXISTS
// per product, so a product is listed once however many variants match.
// A variant not classified yet counts with the explicit legacy equivalence
// of its whole stored text (lib/color-tones.ts legacyTones), passed in as a
// bound JSON map; an ambiguous text matches no color and stays pending.
type LegacyMap = Record<string, string[]>;

function variantTones(legacy: LegacyMap): Prisma.Sql {
  return Prisma.sql`(CASE WHEN cardinality(coalesce(v.color_tones, '{}')) > 0 THEN v.color_tones
    ELSE ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(legacy)}::jsonb -> v.color)) END)`;
}

function plainTones(legacy: LegacyMap): Prisma.Sql {
  const tones = variantTones(legacy);
  return Prisma.sql`(CASE WHEN cardinality(array_remove(${tones}, 'TRANSPARENTE')) > 0
    THEN array_remove(${tones}, 'TRANSPARENTE') ELSE ${tones} END)`;
}

function colorMatchCondition(tones: string[], legacy: LegacyMap): Prisma.Sql {
  return Prisma.sql`EXISTS (SELECT 1 FROM product_variants v
    WHERE v.product_id = p.id AND ${variantTones(legacy)} && ${tones}::text[])`;
}

function colorGroup(tones: string[], legacy: LegacyMap): Prisma.Sql {
  const plain = plainTones(legacy);
  return Prisma.sql`(CASE WHEN EXISTS (SELECT 1 FROM product_variants v
    WHERE v.product_id = p.id AND cardinality(${plain}) = 1
      AND ${plain} && ${tones}::text[]) THEN 0 ELSE 1 END)`;
}

/** The explicit legacy tones of every distinct text of an unclassified variant. */
async function loadLegacyMap(): Promise<LegacyMap> {
  const rows = await prisma.$queryRaw<{ color: string }[]>`
    SELECT DISTINCT color FROM product_variants
    WHERE color IS NOT NULL AND cardinality(coalesce(color_tones, '{}')) = 0
  `;
  return legacyToneMap(rows.map((row) => row.color));
}

async function searchProducts(
  query: ProductsListQuery,
  q: string | undefined,
  limit: number,
  offset: number,
  promotedIds: string[] | null,
): Promise<{ rows: CoreProductRow[]; total: number }> {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`p.deleted_at IS NULL`,
    // Same completeness rule as COMPLETE_PRODUCT_WHERE
    // (lib/product-completeness.ts), expressed as SQL since this path
    // never goes through Prisma's query builder — a static condition
    // (no user input), so no parameterization is needed here, but kept
    // as a Prisma.sql fragment for consistent composition with
    // Prisma.join below.
    Prisma.sql`EXISTS (
      SELECT 1 FROM product_variants v
      JOIN product_images pi ON pi.variant_id = v.id
      WHERE v.product_id = p.id
    )`,
    ...(q ? [searchMatchCondition(q)] : []),
    // ADR-0028 — same rule as catalogKindWhere() (lib/product-kind.ts).
    query.kind === "ACCESSORY"
      ? Prisma.sql`p.kind = 'ACCESSORY' AND p.sold_individually = true`
      : Prisma.sql`p.kind = 'FRAME'`,
  ];

  if (query.brand) conditions.push(Prisma.sql`b.slug = ${query.brand}`);
  if (query.category && promotedIds) {
    conditions.push(
      promotedIds.length > 0
        ? Prisma.sql`(c.slug = ${query.category} OR p.id IN (SELECT unnest(${promotedIds}::uuid[])))`
        : Prisma.sql`c.slug = ${query.category}`,
    );
  } else if (query.category) conditions.push(Prisma.sql`c.slug = ${query.category}`);
  if (query.shape) {
    const values = await storedShapeValues(query.shape);
    conditions.push(
      values.length > 0 ? Prisma.sql`p.shape IN (${Prisma.join(values)})` : Prisma.sql`FALSE`,
    );
  }
  if (query.color) {
    conditions.push(
      Prisma.sql`EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.color = ${query.color})`,
    );
  }
  if (query.material) {
    conditions.push(
      Prisma.sql`EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.material = ${query.material})`,
    );
  }
  const tones = query.colors ?? [];
  const legacy = tones.length > 0 ? await loadLegacyMap() : {};
  if (tones.length > 0) conditions.push(colorMatchCondition(tones, legacy));
  if (query.minPrice !== undefined) conditions.push(Prisma.sql`p.base_price >= ${query.minPrice}`);
  if (query.maxPrice !== undefined) conditions.push(Prisma.sql`p.base_price <= ${query.maxPrice}`);

  const whereClause = Prisma.join(conditions, " AND ");
  // Within each color group, the catalog's own order (newest by default
  // without a search, like the Prisma path).
  const sortClause = toRawOrderBy(query.sort ?? (q ? "relevance" : "newest"));
  const orderByClause =
    tones.length > 0 ? Prisma.sql`${colorGroup(tones, legacy)}, ${sortClause}` : sortClause;

  const rows = await prisma.$queryRaw<RawSearchRow[]>`
    SELECT p.id, p.name, p.slug, p.kind, p.shape, p.styles,
           p.base_price::float8 AS "basePrice",
           p.lens_width::float8 AS "lensWidth",
           p.bridge_width::float8 AS "bridgeWidth",
           p.temple_length::float8 AS "templeLength",
           p.lens_height::float8 AS "lensHeight",
           p.frame_width::float8 AS "frameWidth",
           b.name AS "brandName", b.slug AS "brandSlug",
           c.name AS "categoryName", c.slug AS "categorySlug",
           ${q ? searchRelevance(q) : Prisma.sql`0`} AS relevance
    FROM products p
    JOIN brands b ON b.id = p.brand_id
    JOIN categories c ON c.id = p.category_id
    WHERE ${whereClause}
    ORDER BY ${orderByClause}
    LIMIT ${limit} OFFSET ${offset}
  `;

  const countRows = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*)::bigint AS count
    FROM products p
    JOIN brands b ON b.id = p.brand_id
    JOIN categories c ON c.id = p.category_id
    WHERE ${whereClause}
  `;

  return {
    rows: rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      kind: row.kind,
      shape: row.shape,
      styles: row.styles,
      basePrice: row.basePrice,
      lensWidth: row.lensWidth,
      bridgeWidth: row.bridgeWidth,
      templeLength: row.templeLength,
      lensHeight: row.lensHeight,
      frameWidth: row.frameWidth,
      brand: { name: row.brandName, slug: row.brandSlug },
      category: { name: row.categoryName, slug: row.categorySlug },
    })),
    total: Number(countRows[0]?.count ?? 0n),
  };
}

function toRawOrderBy(sort: ProductSort | undefined): Prisma.Sql {
  switch (sort ?? "relevance") {
    case "newest":
      return Prisma.sql`p.created_at DESC, p.id ASC`;
    case "price_asc":
      return Prisma.sql`p.base_price ASC, p.name ASC, p.id ASC`;
    case "price_desc":
      return Prisma.sql`p.base_price DESC, p.name ASC, p.id ASC`;
    case "name_asc":
      return Prisma.sql`p.name ASC, p.id ASC`;
    case "relevance":
    default:
      return Prisma.sql`relevance DESC, p.name ASC, p.id ASC`;
  }
}

// -------- shared: batch-load colors + representative image for a page --------
//
// One extra query per page (bounded by `limit`), not one per product —
// avoids both an N+1 and pulling every image for every product just to
// show a single thumbnail in the listing.

function listingPriceOf(
  groups: Awaited<ReturnType<typeof loadActiveGroups>>,
  row: CoreProductRow,
  variants: {
    id: string;
    sku: string;
    stock: number;
    priceOverride: Prisma.Decimal | null;
    product: { brandId: string; categoryId: string };
  }[],
) {
  const first = variants[0];
  if (!first)
    return { ...listingPrice(row.basePrice, []), compareAtPrice: null, discountPercent: null };
  return listingPriceFor(
    groups,
    {
      id: row.id,
      brandId: first.product.brandId,
      categoryId: first.product.categoryId,
      basePrice: new Prisma.Decimal(row.basePrice),
    },
    variants,
  );
}

// RF-19: a card of the promotions section shows a really promoted variant;
// a product there only by its historical association keeps the plain card.
function promotionsCard(
  groups: Awaited<ReturnType<typeof loadActiveGroups>>,
  row: CoreProductRow,
  variants: Parameters<typeof listingPriceOf>[2],
) {
  const first = variants[0];
  const promoted = first
    ? promotedListingFor(
        groups,
        {
          id: row.id,
          brandId: first.product.brandId,
          categoryId: first.product.categoryId,
          basePrice: new Prisma.Decimal(row.basePrice),
        },
        variants,
      )
    : null;
  return promoted ?? listingPriceOf(groups, row, variants);
}

async function attachListingExtras(
  rows: CoreProductRow[],
  promoGroups: Awaited<ReturnType<typeof loadActiveGroups>> | null = null,
): Promise<ProductListItem[]> {
  if (rows.length === 0) return [];

  const productIds = rows.map((row) => row.id);

  const [variants, groups] = await Promise.all([
    prisma.productVariant.findMany({
      where: { productId: { in: productIds } },
      // Stable presentation order (swatches, representative image, first
      // variant for the price): creation order, then SKU, then id — never
      // the heap order the database happens to return.
      orderBy: [{ createdAt: "asc" }, { sku: "asc" }, { id: "asc" }],
      select: {
        id: true,
        sku: true,
        productId: true,
        product: { select: { brandId: true, categoryId: true } },
        color: true,
        colorTones: true,
        stock: true,
        priceOverride: true,
        images: {
          where: { isPrimary: true },
          take: 1,
          orderBy: IMAGE_ORDER,
          select: { cloudinaryPublicId: true, alt: true },
        },
      },
    }),
    promoGroups ?? loadActiveGroups(),
  ]);

  const colorsByProduct = new Map<string, Set<string>>();
  const imageByProduct = new Map<string, ProductImageDto>();
  const variantsByProduct = new Map<string, { stock: number; priceOverride: number | null }[]>();
  const pricedVariants = new Map<string, (typeof variants)[number][]>();

  for (const variant of variants) {
    pricedVariants.set(variant.productId, [
      ...(pricedVariants.get(variant.productId) ?? []),
      variant,
    ]);
    if (variant.color) {
      const colors = colorsByProduct.get(variant.productId) ?? new Set<string>();
      colors.add(variant.color);
      colorsByProduct.set(variant.productId, colors);
    }
    const primaryImage = variant.images[0];
    if (!imageByProduct.has(variant.productId) && primaryImage) {
      imageByProduct.set(variant.productId, {
        publicId: primaryImage.cloudinaryPublicId,
        alt: primaryImage.alt,
        isPrimary: true,
      });
    }
    const productVariants = variantsByProduct.get(variant.productId) ?? [];
    productVariants.push({
      stock: variant.stock,
      priceOverride: variant.priceOverride?.toNumber() ?? null,
    });
    variantsByProduct.set(variant.productId, productVariants);
  }

  return rows.map((row) => ({
    name: row.name,
    slug: row.slug,
    kind: row.kind,
    brand: row.brand,
    category: row.category,
    shape: row.shape,
    styles: row.styles as StylePreference[],
    ...(promoGroups
      ? promotionsCard(groups, row, pricedVariants.get(row.id) ?? [])
      : listingPriceOf(groups, row, pricedVariants.get(row.id) ?? [])),
    frameMeasurements: {
      lensWidth: row.lensWidth,
      bridgeWidth: row.bridgeWidth,
      templeLength: row.templeLength,
      lensHeight: row.lensHeight,
      frameWidth: row.frameWidth,
    },
    colors: Array.from(colorsByProduct.get(row.id) ?? []).sort(),
    colorSwatches: colorSwatches(variants.filter((variant) => variant.productId === row.id)),
    image: imageByProduct.get(row.id) ?? null,
    inStock: computeInStock(variantsByProduct.get(row.id) ?? []),
  }));
}

// -------- related products (Customer Experience V2) --------
//
// A deterministic weighted score, not sequential exclusive filters
// ("same category, else same brand, ..."): with a catalog this small,
// a strict cascade often returns zero or one result once the first
// tier is exhausted. Scoring every signal at once and ranking by total
// gives a graceful blend even when no single signal is shared by many
// products. No ML, no randomness — same inputs always produce the same
// ranked list.
const RELATED_WEIGHTS = {
  CATEGORY: 40,
  BRAND: 25,
  SHAPE: 15,
  STYLE: 15,
  PRICE: 15,
  IN_STOCK_BONUS: 10,
} as const;

// Price closeness degrades linearly from full credit at an identical
// price to zero once the two prices differ by 50% or more of the
// target's own price — a plain, explainable curve, not a statistical
// model.
const PRICE_FULL_CREDIT_TOLERANCE = 0;
const PRICE_ZERO_CREDIT_RATIO = 0.5;

const MAX_RELATED_PRODUCTS = 4;

interface RelatedCandidateRow {
  id: string;
  name: string;
  slug: string;
  shape: string | null;
  styles: string[];
  basePrice: number;
  brandId: string;
  categoryId: string;
  lensWidth: number | null;
  bridgeWidth: number | null;
  templeLength: number | null;
  lensHeight: number | null;
  frameWidth: number | null;
  brand: BrandRef;
  category: CategoryRef;
  variants: {
    id: string;
    sku: string;
    color: string | null;
    colorTones: string[];
    stock: number;
    priceOverride: number | null;
    images: { cloudinaryPublicId: string; alt: string }[];
  }[];
}

function relatedListingPrice(
  groups: Awaited<ReturnType<typeof loadActiveGroups>>,
  row: RelatedCandidateRow,
) {
  return listingPriceFor(
    groups,
    {
      id: row.id,
      brandId: row.brandId,
      categoryId: row.categoryId,
      basePrice: new Prisma.Decimal(row.basePrice),
    },
    row.variants.map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      stock: variant.stock,
      priceOverride:
        variant.priceOverride === null ? null : new Prisma.Decimal(variant.priceOverride),
    })),
  );
}

function scoreRelatedCandidate(
  candidate: RelatedCandidateRow,
  target: {
    brandId: string;
    categoryId: string;
    shape: string | null;
    styles: string[];
    basePrice: number;
  },
): number {
  let score = 0;

  if (candidate.categoryId === target.categoryId) score += RELATED_WEIGHTS.CATEGORY;
  if (candidate.brandId === target.brandId) score += RELATED_WEIGHTS.BRAND;

  const targetShape = normalizeShape(target.shape);
  const candidateShape = normalizeShape(candidate.shape);
  if (targetShape && candidateShape && targetShape === candidateShape) {
    score += RELATED_WEIGHTS.SHAPE;
  }

  if (target.styles.length > 0 && candidate.styles.some((style) => target.styles.includes(style))) {
    score += RELATED_WEIGHTS.STYLE;
  }

  if (target.basePrice > 0) {
    const relativeDifference = Math.abs(candidate.basePrice - target.basePrice) / target.basePrice;
    const priceCreditRatio = Math.max(
      0,
      1 -
        (relativeDifference - PRICE_FULL_CREDIT_TOLERANCE) /
          (PRICE_ZERO_CREDIT_RATIO - PRICE_FULL_CREDIT_TOLERANCE),
    );
    score += RELATED_WEIGHTS.PRICE * Math.min(1, priceCreditRatio);
  }

  if (computeInStock(candidate.variants)) score += RELATED_WEIGHTS.IN_STOCK_BONUS;

  return score;
}

function relatedCandidateToListItem(
  row: RelatedCandidateRow,
  groups: Awaited<ReturnType<typeof loadActiveGroups>>,
): ProductListItem {
  const colors = Array.from(
    new Set(row.variants.map((v) => v.color).filter((c): c is string => Boolean(c))),
  ).sort();
  const withImage = row.variants.find((v) => v.images[0]);
  const primaryImage = withImage?.images[0];

  return {
    name: row.name,
    slug: row.slug,
    kind: "FRAME", // candidates are frames only (FRAME_WHERE)

    brand: row.brand,
    category: row.category,
    shape: row.shape,
    styles: row.styles as StylePreference[],
    ...relatedListingPrice(groups, row),
    frameMeasurements: {
      lensWidth: row.lensWidth,
      bridgeWidth: row.bridgeWidth,
      templeLength: row.templeLength,
      lensHeight: row.lensHeight,
      frameWidth: row.frameWidth,
    },
    colors,
    colorSwatches: colorSwatches(row.variants),
    image: primaryImage
      ? { publicId: primaryImage.cloudinaryPublicId, alt: primaryImage.alt, isPrimary: true }
      : null,
    inStock: computeInStock(row.variants),
  };
}

// Returns null when the target product itself doesn't exist, is
// soft-deleted, or is incomplete (no variant, or a variant with no
// image) — the controller maps that to a 404, same convention as
// getProductBySlug. An incomplete product's own "related products"
// must never be reachable either — that would leak that the product
// exists.
export async function getRelatedProducts(slug: string): Promise<ProductListItem[] | null> {
  const target = await prisma.product.findUnique({
    where: { slug, deletedAt: null, ...COMPLETE_PRODUCT_WHERE, ...PUBLIC_KIND_WHERE },
    select: {
      id: true,
      kind: true,
      brandId: true,
      categoryId: true,
      shape: true,
      styles: true,
      basePrice: true,
    },
  });
  if (!target) return null;
  // Related products compare frame attributes (shape, styles, price band):
  // frames only, and nothing for an accessory page (ADR-0028).
  if (target.kind !== "FRAME") return [];

  const candidates = await prisma.product.findMany({
    where: { deletedAt: null, id: { not: target.id }, ...COMPLETE_PRODUCT_WHERE, ...FRAME_WHERE },
    select: {
      id: true,
      name: true,
      slug: true,
      shape: true,
      styles: true,
      basePrice: true,
      brandId: true,
      categoryId: true,
      lensWidth: true,
      bridgeWidth: true,
      templeLength: true,
      lensHeight: true,
      frameWidth: true,
      brand: { select: { name: true, slug: true } },
      category: { select: { name: true, slug: true } },
      variants: {
        select: {
          id: true,
          sku: true,
          color: true,
          colorTones: true,
          stock: true,
          priceOverride: true,
          images: {
            where: { isPrimary: true },
            take: 1,
            orderBy: IMAGE_ORDER,
            select: { cloudinaryPublicId: true, alt: true },
          },
        },
      },
    },
  });

  const targetForScoring = {
    brandId: target.brandId,
    categoryId: target.categoryId,
    shape: target.shape,
    styles: target.styles as string[],
    basePrice: target.basePrice.toNumber(),
  };

  const rows: RelatedCandidateRow[] = candidates.map((c) => ({
    ...c,
    basePrice: c.basePrice.toNumber(),
    variants: c.variants.map((variant) => ({
      ...variant,
      priceOverride: variant.priceOverride?.toNumber() ?? null,
    })),
  }));

  const ranked = rows
    .map((row) => ({ row, score: scoreRelatedCandidate(row, targetForScoring) }))
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      // Deterministic tiebreak — never random, never insertion order
      // left to the database, same principle as the recommendation
      // engine's own ranking (ADR-0020).
      return a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0;
    })
    .slice(0, MAX_RELATED_PRODUCTS);

  const groups = await loadActiveGroups();
  return ranked.map(({ row }) => relatedCandidateToListItem(row, groups));
}

// ─── Official shapes (docs/CATALOGO_NORMALIZACION.md) ───────────────────

/** Stored `shape` values that stand for the requested shape: the official
 * name plus any old spelling still in the catalog ("Gatito", "exagonal"…),
 * so filters keep working before and after the normalization. An unknown
 * value is matched as typed, exactly as before. */
async function storedShapeValues(requested: string): Promise<string[]> {
  const shape = canonicalShape(requested);
  if (!shape) return [requested];
  const rows = await prisma.product.findMany({
    where: { shape: { not: null } },
    distinct: ["shape"],
    select: { shape: true },
  });
  return rows.map((row) => row.shape!).filter((value) => canonicalShape(value) === shape);
}

/** Official shapes with at least one public frame, in dictionary order. */
export async function listPublicShapes(): Promise<PublicShapeOptionDto[]> {
  const groups = await prisma.product.groupBy({
    by: ["shape"],
    where: { deletedAt: null, AND: [COMPLETE_PRODUCT_WHERE, FRAME_WHERE] },
    _count: { _all: true },
  });
  const counts = new Map<string, number>();
  for (const group of groups) {
    const shape = canonicalShape(group.shape);
    if (shape) counts.set(shape, (counts.get(shape) ?? 0) + group._count._all);
  }
  return OFFICIAL_FRAME_SHAPES.filter((shape) => counts.has(shape)).map((shape) => ({
    shape,
    count: counts.get(shape)!,
  }));
}

/** Palette tones with at least one public frame, in palette order: what
 * the catalog's color circles offer. A product counts once per tone. */
export async function listPublicColors(): Promise<PublicColorOptionDto[]> {
  const legacy = await loadLegacyMap();
  const rows = await prisma.$queryRaw<{ tone: string; count: bigint }[]>`
    SELECT t.tone, count(DISTINCT p.id) AS count
    FROM products p
    JOIN product_variants v ON v.product_id = p.id
    CROSS JOIN LATERAL unnest(${variantTones(legacy)}) AS t(tone)
    WHERE p.deleted_at IS NULL AND p.kind = 'FRAME'
      AND EXISTS (SELECT 1 FROM product_variants iv
                  JOIN product_images pi ON pi.variant_id = iv.id
                  WHERE iv.product_id = p.id)
    GROUP BY t.tone
  `;
  const counts = new Map(rows.map((row) => [row.tone, Number(row.count)]));
  return COLOR_TONES.filter((tone) => counts.has(tone)).map((tone) => ({
    tone,
    count: counts.get(tone)!,
  }));
}
