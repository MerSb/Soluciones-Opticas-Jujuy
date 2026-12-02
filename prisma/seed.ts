// Local development seed ONLY. Never run against staging or production —
// see docs/DATABASE_DESIGN.md "Seed policy". All data below is fictional,
// invented for this repository; no real brand, product, or contact data.
//
// Intended usage: a freshly migrated/reset database (`npm run db:reset:local`,
// which runs `prisma migrate reset` and auto-invokes this script). Top-level
// entities (brands, categories, branches, products) are upserted by their
// unique slug, so re-running against an already-seeded database is safe.
// Nested variants/images are only created the first time a product is
// created — re-running does not attempt to reconcile them.

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const [andina, lumen, cielo] = await Promise.all([
    prisma.brand.upsert({
      where: { slug: "andina-eyewear" },
      update: {},
      create: {
        name: "Andina Eyewear",
        slug: "andina-eyewear",
        description: "Marca de desarrollo — datos ficticios para pruebas locales.",
      },
    }),
    prisma.brand.upsert({
      where: { slug: "lumen-optica" },
      update: {},
      create: {
        name: "Lumen Óptica",
        slug: "lumen-optica",
        description: "Marca de desarrollo — datos ficticios para pruebas locales.",
      },
    }),
    prisma.brand.upsert({
      where: { slug: "cielo-frames" },
      update: {},
      create: {
        name: "Cielo Frames",
        slug: "cielo-frames",
        description: "Marca de desarrollo — datos ficticios para pruebas locales.",
      },
    }),
  ]);

  const [sunglasses, prescription, sport] = await Promise.all([
    prisma.category.upsert({
      where: { slug: "anteojos-de-sol" },
      update: {},
      create: { name: "Anteojos de Sol", slug: "anteojos-de-sol" },
    }),
    prisma.category.upsert({
      where: { slug: "anteojos-recetados" },
      update: {},
      create: { name: "Anteojos Recetados", slug: "anteojos-recetados" },
    }),
    prisma.category.upsert({
      where: { slug: "deportivos" },
      update: {},
      create: { name: "Deportivos", slug: "deportivos" },
    }),
  ]);

  // Real catalog category, not a React-only marketing collection (§16
  // of the Premium Visual Experience step) — Category already has no
  // fixed enum of allowed types, so this needed a seed-data row, not a
  // schema change (reported before implementing, per that step's own
  // instruction). Deliberately assigned to zero products here: no real
  // promotion has been confirmed, and attaching this dev-seed's
  // fictional products to it would fabricate a "for sale" claim nobody
  // approved. The Home promotions section and the /products?category=
  // promociones nav item both already handle an empty result correctly
  // — this row exists so that URL resolves to a real category today,
  // ready for real promotional products whenever they exist.
  await prisma.category.upsert({
    where: { slug: "promociones" },
    update: {},
    create: { name: "Promociones", slug: "promociones" },
  });

  await Promise.all([
    // RF-03: one pickup point, the same record the real store has
    // (name and address as published by the store's branches; checked
    // read-only on 2026-11-27). No fictitious second branch.
    prisma.branch.upsert({
      where: { id: "00000000-0000-0000-0000-000000000001" },
      update: {},
      create: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "Soluciones Ópticas",
        address: "Alvear 732, San Salvador de Jujuy, Jujuy",
      },
    }),
  ]);

  // Multiple variants (color) for one product — the case the brief asks
  // to exercise explicitly.
  await prisma.product.upsert({
    where: { slug: "andina-aviador" },
    update: {},
    create: {
      name: "Andina Aviador",
      slug: "andina-aviador",
      brandId: andina.id,
      categoryId: sunglasses.id,
      shape: "aviator",
      basePrice: 45000,
      lensWidth: 58,
      bridgeWidth: 14,
      templeLength: 140,
      lensHeight: 50,
      frameWidth: 138,
      variants: {
        create: [
          {
            color: "Negro",
            material: "Metal",
            sku: "AND-AVI-NEG",
            stock: 12,
            images: {
              create: [
                {
                  cloudinaryPublicId: "soluciones-opticas/dev-seed/andina-aviador-negro-1",
                  alt: "Andina Aviador color negro, vista frontal",
                  sortOrder: 0,
                  isPrimary: true,
                },
              ],
            },
          },
          {
            color: "Carey",
            material: "Metal",
            sku: "AND-AVI-CAR",
            stock: 7,
            images: {
              create: [
                {
                  cloudinaryPublicId: "soluciones-opticas/dev-seed/andina-aviador-carey-1",
                  alt: "Andina Aviador color carey, vista frontal",
                  sortOrder: 0,
                  isPrimary: true,
                },
              ],
            },
          },
          {
            color: "Dorado",
            material: "Metal",
            sku: "AND-AVI-DOR",
            stock: 0,
            images: {
              create: [
                {
                  cloudinaryPublicId: "soluciones-opticas/dev-seed/andina-aviador-dorado-1",
                  alt: "Andina Aviador color dorado, vista frontal",
                  sortOrder: 0,
                  isPrimary: true,
                },
              ],
            },
          },
        ],
      },
    },
  });

  // Single, color-agnostic variant — exercises the case where the client's
  // inventory is not (yet) tracked per color. See §16.1 in ARCHITECTURE.md.
  await prisma.product.upsert({
    where: { slug: "lumen-clasico" },
    update: {},
    create: {
      name: "Lumen Clásico",
      slug: "lumen-clasico",
      brandId: lumen.id,
      categoryId: prescription.id,
      shape: "rectangular",
      basePrice: 38000,
      lensWidth: 52,
      bridgeWidth: 18,
      templeLength: 145,
      lensHeight: 34,
      frameWidth: 132,
      variants: {
        create: [
          {
            color: null,
            material: "Acetato",
            sku: "LUM-CLA-001",
            stock: 20,
            images: {
              create: [
                {
                  cloudinaryPublicId: "soluciones-opticas/dev-seed/lumen-clasico-1",
                  alt: "Lumen Clásico, vista frontal",
                  sortOrder: 0,
                  isPrimary: true,
                },
              ],
            },
          },
        ],
      },
    },
  });

  await prisma.product.upsert({
    where: { slug: "cielo-runner" },
    update: {},
    create: {
      name: "Cielo Runner",
      slug: "cielo-runner",
      brandId: cielo.id,
      categoryId: sport.id,
      shape: "wrap",
      basePrice: 52000,
      lensWidth: 60,
      bridgeWidth: 16,
      templeLength: 130,
      lensHeight: 42,
      frameWidth: 140,
      variants: {
        create: [
          {
            color: "Negro",
            material: "TR90",
            sku: "CIE-RUN-NEG",
            stock: 15,
            images: {
              create: [
                {
                  cloudinaryPublicId: "soluciones-opticas/dev-seed/cielo-runner-negro-1",
                  alt: "Cielo Runner color negro, vista frontal",
                  sortOrder: 0,
                  isPrimary: true,
                },
              ],
            },
          },
          {
            color: "Azul",
            material: "TR90",
            sku: "CIE-RUN-AZU",
            stock: 9,
            images: {
              create: [
                {
                  cloudinaryPublicId: "soluciones-opticas/dev-seed/cielo-runner-azul-1",
                  alt: "Cielo Runner color azul, vista frontal",
                  sortOrder: 0,
                  isPrimary: true,
                },
              ],
            },
          },
        ],
      },
    },
  });

  // No frame measurements yet — exercises the "cuando esté disponible"
  // (nullable) case from the proposal.
  await prisma.product.upsert({
    where: { slug: "andina-redondo" },
    update: {},
    create: {
      name: "Andina Redondo",
      slug: "andina-redondo",
      brandId: andina.id,
      categoryId: prescription.id,
      shape: "round",
      basePrice: 41000,
      variants: {
        create: [
          {
            color: "Habano",
            material: "Acetato",
            sku: "AND-RED-HAB",
            stock: 5,
            images: {
              create: [
                {
                  cloudinaryPublicId: "soluciones-opticas/dev-seed/andina-redondo-habano-1",
                  alt: "Andina Redondo color habano, vista frontal",
                  sortOrder: 0,
                  isPrimary: true,
                },
              ],
            },
          },
        ],
      },
    },
  });

  // ── RF-14/16 demo catalog: varied prices, SKUs of the "SO1234 c1" shape ──
  // (model code + color), several photos per variant for the viewer, low and
  // zero stock. Fictional, like everything here.
  const seedPhotos = (slug: string, color: string, count: number, label: string) =>
    Array.from({ length: count }, (_, index) => ({
      cloudinaryPublicId: `soluciones-opticas/dev-seed/${slug}-${color}-${index + 1}`,
      alt: `${label}, color ${color}, vista ${index + 1}`,
      sortOrder: index,
      isPrimary: index === 0,
    }));
  const demoProducts: {
    name: string;
    slug: string;
    brandId: string;
    categoryId: string;
    shape: string;
    basePrice: number;
    variants: { color: string; sku: string; stock: number; photos: number }[];
  }[] = [
    {
      name: "Orión Acetato",
      slug: "orion-acetato",
      brandId: andina.id,
      categoryId: prescription.id,
      shape: "rectangular",
      basePrice: 90000,
      variants: [
        { color: "Negro", sku: "SO1001 c1", stock: 8, photos: 3 },
        { color: "Azul", sku: "SO1001 c2", stock: 4, photos: 2 },
      ],
    },
    {
      name: "Vega Metal",
      slug: "vega-metal",
      brandId: lumen.id,
      categoryId: prescription.id,
      shape: "round",
      basePrice: 80000,
      variants: [
        { color: "Plateado", sku: "SO2002 c1", stock: 6, photos: 2 },
        { color: "Dorado", sku: "SO2002 c2", stock: 1, photos: 1 },
      ],
    },
    {
      name: "Nova Clásico",
      slug: "nova-clasico",
      brandId: cielo.id,
      categoryId: prescription.id,
      shape: "square",
      basePrice: 100000,
      variants: [
        { color: "Carey", sku: "SO3003 c1", stock: 5, photos: 3 },
        { color: "Negro", sku: "SO3003 c2", stock: 2, photos: 1 },
      ],
    },
    {
      name: "Lyra Redondo",
      slug: "lyra-redondo",
      brandId: andina.id,
      categoryId: prescription.id,
      shape: "round",
      basePrice: 65000,
      variants: [{ color: "Habano", sku: "SO4004 c1", stock: 9, photos: 2 }],
    },
    {
      name: "Atlas Deportivo",
      slug: "atlas-deportivo",
      brandId: cielo.id,
      categoryId: prescription.id,
      shape: "wraparound",
      basePrice: 120000,
      variants: [
        { color: "Rojo", sku: "SO5005 c1", stock: 3, photos: 2 },
        { color: "Gris", sku: "SO5005 c2", stock: 7, photos: 1 },
      ],
    },
    {
      name: "Sirio Sol",
      slug: "sirio-sol",
      brandId: lumen.id,
      categoryId: prescription.id,
      shape: "square",
      basePrice: 55000,
      variants: [{ color: "Verde", sku: "SO6006 c1", stock: 0, photos: 1 }],
    },
    {
      name: "Alba Fino",
      slug: "alba-fino",
      brandId: lumen.id,
      categoryId: prescription.id,
      shape: "oval",
      basePrice: 72000,
      variants: [
        { color: "Rosa", sku: "SO7007 c1", stock: 10, photos: 2 },
        { color: "Celeste", sku: "SO7007 c2", stock: 2, photos: 1 },
      ],
    },
    {
      name: "Luna Gatito",
      slug: "luna-gatito",
      brandId: lumen.id,
      categoryId: prescription.id,
      shape: "cat-eye",
      basePrice: 85000,
      variants: [{ color: "Violeta", sku: "SO8008 c1", stock: 4, photos: 2 }],
    },
  ];
  for (const product of demoProducts) {
    await prisma.product.upsert({
      where: { slug: product.slug },
      update: {},
      create: {
        name: product.name,
        slug: product.slug,
        brandId: product.brandId,
        categoryId: product.categoryId,
        shape: product.shape,
        basePrice: product.basePrice,
        lensWidth: 52,
        bridgeWidth: 17,
        templeLength: 140,
        lensHeight: 42,
        frameWidth: 135,
        variants: {
          create: product.variants.map((variant) => ({
            color: variant.color,
            material: "Acetato",
            sku: variant.sku,
            stock: variant.stock,
            images: {
              create: seedPhotos(
                product.slug,
                variant.color.toLowerCase(),
                variant.photos,
                product.name,
              ),
            },
          })),
        },
      },
    });
  }

  // ── Commercial conditions and promotions (DEMO — all fictional) ─────────
  // Transfer 20 %, 3 installments "sin interés" NOT verified (the API shows
  // them as a demonstration only when COMMERCIAL_CONDITIONS_DEMO=on).
  await prisma.commercialSettings.updateMany({
    where: { id: 1, version: 1 },
    data: {
      enabledPresets: [10, 15, 20, 30],
      customPercent1: 12.5,
      customPercent2: 35,
      transferEnabled: true,
      transferPercentOff: 20,
      installmentsEnabled: true,
      installmentsMax: 3,
      installmentsInterestFree: true,
      installmentsVerifiedAt: null,
      installmentsAppliesToDiscounted: false,
      installmentsNote: "Demostración: tarjetas seleccionadas; no participan tarjetas provinciales",
    },
  });

  const alreadyHasDemoPromotions = await prisma.promotion.count({
    where: { name: { startsWith: "DEMO — " } },
  });
  if (alreadyHasDemoPromotions === 0) {
    const bySlug = async (slug: string) =>
      prisma.product.findUniqueOrThrow({
        where: { slug },
        select: { id: true, variants: { select: { id: true, sku: true } } },
      });
    const [nova, lyra, atlas, alba, orion, vega, luna, sirio] = await Promise.all(
      [
        "nova-clasico",
        "lyra-redondo",
        "atlas-deportivo",
        "alba-fino",
        "orion-acetato",
        "vega-metal",
        "luna-gatito",
        "sirio-sol",
      ].map(bySlug),
    );
    const day = 86_400_000;
    const now = Date.now();
    const product = (id: string) => ({ type: "PRODUCT" as const, targetId: id });
    const make = (
      name: string,
      kind: "PERCENTAGE" | "TWO_FOR_ONE",
      startsAt: Date,
      endsAt: Date | null,
      groups: {
        percentOff?: number;
        targets: { type: "PRODUCT" | "VARIANT"; targetId: string }[];
      }[],
    ) =>
      prisma.promotion.create({
        data: {
          name,
          publicLabel: null,
          description: "Promoción de demostración con datos ficticios.",
          kind,
          status: "ACTIVE",
          startsAt,
          endsAt,
          groups: {
            create: groups.map((group, position) => ({
              position,
              percentOff: group.percentOff ?? null,
              targets: { create: group.targets },
            })),
          },
        },
      });
    await make(
      "DEMO — 10 % y 20 % (misma campaña)",
      "PERCENTAGE",
      new Date(now - day),
      new Date(now + 60 * day),
      [
        { percentOff: 10, targets: [product(nova.id), product(lyra.id)] },
        { percentOff: 20, targets: [product(atlas.id), product(alba.id)] },
      ],
    );
    await make(
      "DEMO — 2x1 en armazones elegidos",
      "TWO_FOR_ONE",
      new Date(now - day),
      new Date(now + 60 * day),
      [{ targets: [product(orion.id), product(vega.id)] }],
    );
    await make(
      "DEMO — Programada (próximamente)",
      "PERCENTAGE",
      new Date(now + 10 * day),
      new Date(now + 40 * day),
      [{ percentOff: 15, targets: [product(luna.id)] }],
    );
    await make("DEMO — Vencida", "PERCENTAGE", new Date(now - 30 * day), new Date(now - 5 * day), [
      { percentOff: 25, targets: [product(sirio.id)] },
    ]);
  }

  console.log("Seed complete: 3 brands, 4 categories, 1 branch, 12 products, 4 demo promotions.");
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
