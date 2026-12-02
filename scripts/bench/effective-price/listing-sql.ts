// Search/color SQL conditions copied verbatim from
// apps/api/src/services/products.service.ts (not exported there), so every
// alternative filters exactly like the real search path.
import { Prisma } from "@prisma/client";
import { prisma } from "../../../apps/api/src/lib/prisma.js";
import { extractShapePhrases, shapeKeys } from "../../../apps/api/src/lib/frame-shapes.js";
import { legacyToneMap } from "../../../apps/api/src/lib/color-tones.js";

const ACCENTED = "áàäâãéèëêíìïîóòöôõúùüûñç";
const UNACCENTED = "aaaaaeeeeiiiiooooouuuunc";

export function normalizedSql(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`translate(lower(${column}), ${ACCENTED}, ${UNACCENTED})`;
}

function normalizeSearchText(value: string): string {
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
export function searchMatchCondition(q: string): Prisma.Sql {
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

export type LegacyMap = Record<string, string[]>;

function variantTones(legacy: LegacyMap): Prisma.Sql {
  return Prisma.sql`(CASE WHEN cardinality(coalesce(v.color_tones, '{}')) > 0 THEN v.color_tones
    ELSE ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(legacy)}::jsonb -> v.color)) END)`;
}

function plainTones(legacy: LegacyMap): Prisma.Sql {
  const tones = variantTones(legacy);
  return Prisma.sql`(CASE WHEN cardinality(array_remove(${tones}, 'TRANSPARENTE')) > 0
    THEN array_remove(${tones}, 'TRANSPARENTE') ELSE ${tones} END)`;
}

export function colorMatchCondition(tones: string[], legacy: LegacyMap): Prisma.Sql {
  return Prisma.sql`EXISTS (SELECT 1 FROM product_variants v
    WHERE v.product_id = p.id AND ${variantTones(legacy)} && ${tones}::text[])`;
}

export function colorGroup(tones: string[], legacy: LegacyMap): Prisma.Sql {
  const plain = plainTones(legacy);
  return Prisma.sql`(CASE WHEN EXISTS (SELECT 1 FROM product_variants v
    WHERE v.product_id = p.id AND cardinality(${plain}) = 1
      AND ${plain} && ${tones}::text[]) THEN 0 ELSE 1 END)`;
}

/** The explicit legacy tones of every distinct text of an unclassified variant. */
export async function loadLegacyMap(): Promise<LegacyMap> {
  const rows = await prisma.$queryRaw<{ color: string }[]>`
    SELECT DISTINCT color FROM product_variants
    WHERE color IS NOT NULL AND cardinality(coalesce(color_tones, '{}')) = 0
  `;
  return legacyToneMap(rows.map((row) => row.color));
}

// ── Filters of the listing (everything except price and paging) ──
// `shape` is not supported by the alternatives (not part of the benchmark).
export interface ListingFilters {
  q?: string;
  brand?: string;
  category?: string;
  material?: string;
  color?: string;
  colors?: string[];
  kind: "FRAME" | "ACCESSORY";
}

export const LISTING_FROM = Prisma.sql`products p
    JOIN brands b ON b.id = p.brand_id
    JOIN categories c ON c.id = p.category_id`;

export async function buildListingWhere(f: ListingFilters): Promise<{
  where: Prisma.Sql;
  tones: string[];
  legacy: LegacyMap;
}> {
  const conditions: Prisma.Sql[] = [
    Prisma.sql`p.deleted_at IS NULL`,
    Prisma.sql`EXISTS (
      SELECT 1 FROM product_variants v
      JOIN product_images pi ON pi.variant_id = v.id
      WHERE v.product_id = p.id
    )`,
    ...(f.q ? [searchMatchCondition(f.q)] : []),
    f.kind === "ACCESSORY"
      ? Prisma.sql`p.kind = 'ACCESSORY' AND p.sold_individually = true`
      : Prisma.sql`p.kind = 'FRAME'`,
  ];
  if (f.brand) conditions.push(Prisma.sql`b.slug = ${f.brand}`);
  if (f.category) conditions.push(Prisma.sql`c.slug = ${f.category}`);
  if (f.color) {
    conditions.push(
      Prisma.sql`EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.color = ${f.color})`,
    );
  }
  if (f.material) {
    conditions.push(
      Prisma.sql`EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.material = ${f.material})`,
    );
  }
  const tones = f.colors ?? [];
  const legacy = tones.length > 0 ? await loadLegacyMap() : {};
  if (tones.length > 0) conditions.push(colorMatchCondition(tones, legacy));
  return { where: Prisma.join(conditions, " AND "), tones, legacy };
}
