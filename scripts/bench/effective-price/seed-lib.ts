// Deterministic synthetic catalog + promotions for the benchmark.
import type { Prisma, PrismaClient, PromotionStatus, PromotionTargetType } from "@prisma/client";
import { rng } from "./common.js";
import { suggestedModelCode } from "../../../apps/api/src/lib/model-code.js";

export const SEED = 20261128;
const N_FRAMES = 1120;
const N_ACCESSORIES = 80;

const COLORS = [
  ["Negro", "NEGRO"],
  ["Rojo", "ROJO"],
  ["Azul", "AZUL"],
  ["Carey", "CAREY"],
  ["Verde", "VERDE"],
  ["Rosa", "ROSA"],
  ["Transparente", "TRANSPARENTE"],
] as const;
const ADJ = [
  "Aurora",
  "Brisa",
  "Cobalto",
  "Delta",
  "Eclipse",
  "Fenix",
  "Galaxia",
  "Horizonte",
  "Isla",
  "Jade",
  "Kiwi",
  "Luna",
  "Marea",
  "Nube",
  "Olivo",
  "Perla",
  "Quarzo",
  "Rubi",
  "Sierra",
  "Tigre",
  "Umbral",
  "Vega",
  "Wari",
  "Yunga",
  "Zafiro",
  "Andes",
  "Bosque",
  "Dune",
  "Esmeralda",
  "Fresno",
  "Granito",
  "Hielo",
  "Iris",
  "Jaguar",
  "Koala",
  "Lago",
  "Mistral",
  "Nilo",
  "Opalo",
  "Puna",
];
const PREFIX = ["TJ", "H", "", "Tr", "MB", "XP", "RJ", "BL", "KT"];
const PLAIN_WORDS = [
  "parisrosayoro",
  "murphy-aviador",
  "gatito-retro",
  "sol-verano",
  "classic-mate",
  "FE",
];
const EDGE_SKUS = [
  "AB123 c1 c2",
  "Ñ1234-c1",
  "áé5678 c2",
  "AC1",
  "TC2",
  "x1-col  .5",
  "H3152 col 602",
  "H 3533 c3",
  "ab-12.c4",
  "ZZ 77 / c 12",
  "Q9_C7",
  "ÁRBOL99 col3",
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");

export async function wipe(db: PrismaClient) {
  await db.promotion.deleteMany();
  await db.product.deleteMany(); // cascades variants + images
  await db.brand.deleteMany();
  await db.category.deleteMany();
}

export async function seedCatalog(db: PrismaClient) {
  const r = rng(SEED);
  await wipe(db);

  const brands = Array.from({ length: 20 }, (_, i) => ({
    id: r.uuid(),
    name: `Marca ${String(i).padStart(2, "0")}`,
    slug: `marca-${String(i).padStart(2, "0")}`,
  }));
  const catNames = ["Armazones de sol", "Armazones de receta", "Infantil", "Accesorios"];
  const cats = catNames.map((name) => ({ id: r.uuid(), name, slug: slug(name) }));
  await db.brand.createMany({ data: brands });
  await db.category.createMany({ data: cats });

  // Pool of model codes shared across products (~2.6 products per code).
  const codes = Array.from({ length: 320 }, () => {
    const pre = r.pick(PREFIX);
    return `${pre}${r.int(1000, 99999)}`;
  });
  const codeCounter = new Map<string, number>();
  const usedSku = new Set<string>();
  let plainSerial = 0;
  let edgeIdx = 0;
  const colorSuffix = (code: string) => {
    let n = (codeCounter.get(code) ?? 0) + 1;
    codeCounter.set(code, n);
    n = ((n * 37) % 998) + 1;
    return [
      `${code} c${n}`,
      `${code}-COL${n}`,
      `${code}-C${n}`,
      `${code}C${n}`,
      `${code} col ${n}`,
    ][n % 5]!;
  };

  const products: Prisma.ProductCreateManyInput[] = [];
  const variants: Prisma.ProductVariantCreateManyInput[] = [];
  const images: Prisma.ProductImageCreateManyInput[] = [];
  const t0 = Date.parse("2026-01-01T00:00:00Z");
  let imgN = 0;
  const total = N_FRAMES + N_ACCESSORIES;
  for (let i = 0; i < total; i++) {
    const accessory = i >= N_FRAMES;
    const id = r.uuid();
    const adj = r.pick(ADJ);
    const name = accessory
      ? `Estuche ${r.chance(0.6) ? "modelo " : ""}${adj} ${r.int(1, 20)}`
      : r.chance(0.7)
        ? `Modelo ${adj} ${r.int(1, 30)}`
        : `Armazon ${adj} ${r.int(1, 30)}`;
    const k = Math.floor(r.next() * r.next() * 93); // skewed to cheaper, many ties
    products.push({
      id,
      name,
      slug: `${slug(name)}-${i}`,
      brandId: brands[r.int(0, 19)]!.id,
      categoryId: accessory ? cats[3]!.id : cats[r.int(0, 2)]!.id,
      basePrice: 20000 + 2500 * k,
      shape:
        !accessory && r.chance(0.7)
          ? r.pick(["redondo", "cuadrado", "ojo de gato", "aviador"])
          : null,
      kind: accessory ? "ACCESSORY" : "FRAME",
      accessoryRole: accessory ? r.pick(["CASE", "CLEANER", "CORD", "OTHER"]) : null,
      soldIndividually: true,
      createdAt: new Date(t0 + i * 60000),
    });
    const u = r.next();
    const nVar = u < 0.3 ? 2 : u < 0.65 ? 3 : u < 0.85 ? 4 : 5;
    const patterned = !accessory && r.chance(0.75);
    const code = r.pick(codes);
    const allOut = r.chance(0.05);
    const basePrice = 20000 + 2500 * k;
    for (let j = 0; j < nVar; j++) {
      let sku: string;
      if (patterned) sku = colorSuffix(code);
      else if (edgeIdx < EDGE_SKUS.length && !accessory) sku = EDGE_SKUS[edgeIdx++]!;
      else sku = `${r.pick(PLAIN_WORDS)}-${++plainSerial}`;
      while (usedSku.has(sku)) sku = `${sku}x${++plainSerial}`;
      usedSku.add(sku);
      const vid = r.uuid();
      const [colorName, tone] = COLORS[r.int(0, COLORS.length - 1)]!;
      const roll = r.next();
      let colorTones: string[] = [tone];
      let color: string = colorName;
      if (roll < 0.1) {
        const other = COLORS[r.int(0, COLORS.length - 2)]![1];
        colorTones = other === tone ? [tone] : [tone, other];
      } else if (roll < 0.15) colorTones = []; // not classified: legacy path
      if (colorTones.length > 1) color = `${colorName} y ${colorTones[1]!.toLowerCase()}`;
      const override = r.chance(0.25)
        ? Math.max(5000, Math.round((basePrice * (0.6 + r.next() * 0.9)) / 500) * 500)
        : null;
      variants.push({
        id: vid,
        productId: id,
        sku,
        color,
        colorTones,
        stock: allOut || r.chance(0.2) ? 0 : r.int(1, 10),
        priceOverride: override === basePrice ? null : override,
      });
      images.push({
        variantId: vid,
        cloudinaryPublicId: `bench/img-${imgN++}`,
        alt: `${name} ${color}`,
        isPrimary: true,
        sortOrder: 0,
      });
    }
  }
  for (let i = 0; i < products.length; i += 500)
    await db.product.createMany({ data: products.slice(i, i + 500) });
  for (let i = 0; i < variants.length; i += 1000)
    await db.productVariant.createMany({ data: variants.slice(i, i + 1000) });
  for (let i = 0; i < images.length; i += 1000)
    await db.productImage.createMany({ data: images.slice(i, i + 1000) });
  return { products: products.length, variants: variants.length };
}

/** Recreates the 11 promotions; mode "off" leaves all of them PAUSED. */
export async function setPromos(db: PrismaClient, mode: "on" | "off") {
  const r = rng(SEED + 1);
  await db.promotion.deleteMany();
  const brands = await db.brand.findMany({ orderBy: { slug: "asc" }, select: { id: true } });
  const cats = await db.category.findMany({
    orderBy: { slug: "asc" },
    select: { id: true, slug: true },
  });
  const catBySlug = (s: string) => cats.find((c) => c.slug === s)!.id;
  const prods = await db.product.findMany({
    where: { kind: "FRAME" },
    orderBy: { slug: "asc" },
    select: { id: true, brandId: true },
  });
  const vars = await db.productVariant.findMany({
    orderBy: { sku: "asc" },
    select: { id: true, sku: true, product: { select: { brandId: true, kind: true } } },
  });
  const sample = <T>(arr: T[], n: number) => {
    const a = [...arr];
    const out: T[] = [];
    while (out.length < n && a.length) out.push(a.splice(r.int(0, a.length - 1), 1)[0]!);
    return out;
  };
  const b = (i: number) => brands[i]!.id;
  const day = 86400000;
  const now = Date.now();
  const active = mode === "on" ? "ACTIVE" : "PAUSED";
  const inForce = { startsAt: new Date(now - day), endsAt: new Date(now + 30 * day) };

  const exclProduct = prods.find((p) => p.brandId === b(0))!;
  const exclVariant = vars.find((v) => v.product.brandId === b(1))!;
  // Model codes shared by 2+ variants, written with other spellings.
  const byCode = new Map<string, number>();
  for (const v of vars) {
    const c = suggestedModelCode(v.sku);
    if (c) byCode.set(c, (byCode.get(c) ?? 0) + 1);
  }
  const shared = [...byCode.entries()]
    .filter(([, n]) => n >= 2)
    .map(([c]) => c)
    .sort();
  const modelCodes = sample(shared, 5).map((c, i) =>
    i % 2 === 0
      ? c.replace(/^([A-Z]*)(\d)/, "$1 $2").toLowerCase()
      : c.replace(/^([A-Z]*)(\d)/, "$1-$2"),
  );

  const mk = (
    name: string,
    kind: "PERCENTAGE" | "FIXED_AMOUNT" | "TWO_FOR_ONE",
    status: PromotionStatus,
    window: { startsAt: Date; endsAt: Date | null },
    groups: {
      percentOff?: number;
      amountOff?: number;
      targets: { type: PromotionTargetType; targetId: string; excluded?: boolean }[];
    }[],
  ) =>
    db.promotion.create({
      data: {
        name,
        kind,
        status,
        ...window,
        groups: {
          create: groups.map((g, position) => ({
            position,
            percentOff: g.percentOff,
            amountOff: g.amountOff,
            targets: { create: g.targets },
          })),
        },
      },
    });

  await mk(
    "P1 15% marcas 0-2 (excl. producto y variante)",
    "PERCENTAGE",
    active,
    { ...inForce, endsAt: null },
    [
      {
        percentOff: 15,
        targets: [
          { type: "BRAND", targetId: b(0) },
          { type: "BRAND", targetId: b(1) },
          { type: "BRAND", targetId: b(2) },
          { type: "PRODUCT", targetId: exclProduct.id, excluded: true },
          { type: "VARIANT", targetId: exclVariant.id, excluded: true },
        ],
      },
    ],
  );
  await mk("P2 25% categoria (excl. marca 1)", "PERCENTAGE", active, inForce, [
    {
      percentOff: 25,
      targets: [
        { type: "CATEGORY", targetId: catBySlug("armazones-de-sol") },
        { type: "BRAND", targetId: b(1), excluded: true },
      ],
    },
  ]);
  await mk("P3 10% 50 productos", "PERCENTAGE", active, inForce, [
    {
      percentOff: 10,
      targets: sample(prods, 50).map((p) => ({ type: "PRODUCT", targetId: p.id })),
    },
  ]);
  await mk("P4 30% 80 variantes", "PERCENTAGE", active, inForce, [
    { percentOff: 30, targets: sample(vars, 80).map((v) => ({ type: "VARIANT", targetId: v.id })) },
  ]);
  await mk("P5 20% 5 modelos", "PERCENTAGE", active, inForce, [
    { percentOff: 20, targets: modelCodes.map((c) => ({ type: "MODEL_CODE", targetId: c })) },
  ]);
  await mk("P6 $5000 marcas 4-5", "FIXED_AMOUNT", active, inForce, [
    {
      amountOff: 5000,
      targets: [
        { type: "BRAND", targetId: b(4) },
        { type: "BRAND", targetId: b(5) },
      ],
    },
  ]);
  await mk("P7 2x1 categoria", "TWO_FOR_ONE", active, inForce, [
    { targets: [{ type: "CATEGORY", targetId: catBySlug("infantil") }] },
  ]);
  await mk(
    "P8 programada 50% marca 6",
    "PERCENTAGE",
    mode === "on" ? "ACTIVE" : "PAUSED",
    { startsAt: new Date(now + 2 * day), endsAt: new Date(now + 9 * day) },
    [{ percentOff: 50, targets: [{ type: "BRAND", targetId: b(6) }] }],
  );
  await mk(
    "P9 vencida 40% marca 7",
    "PERCENTAGE",
    mode === "on" ? "ACTIVE" : "PAUSED",
    { startsAt: new Date(now - 10 * day), endsAt: new Date(now - day) },
    [{ percentOff: 40, targets: [{ type: "BRAND", targetId: b(7) }] }],
  );
  await mk("P10 pausada 60% marca 8", "PERCENTAGE", "PAUSED", inForce, [
    { percentOff: 60, targets: [{ type: "BRAND", targetId: b(8) }] },
  ]);
  await mk("P11 dos grupos 5% / 35%", "PERCENTAGE", active, inForce, [
    { percentOff: 5, targets: [{ type: "BRAND", targetId: b(9) }] },
    {
      percentOff: 35,
      targets: [
        { type: "BRAND", targetId: b(10) },
        { type: "CATEGORY", targetId: catBySlug("armazones-de-receta") },
      ],
    },
  ]);
  return { modelCodes };
}
