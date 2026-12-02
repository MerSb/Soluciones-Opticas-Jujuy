import { Prisma } from "@prisma/client";
import type { AdminSkuSearchResult, SimilarProductDto } from "@soluciones-opticas/shared";
import type {
  AccessoryRole,
  AdminImageDto,
  AdminProductDetail,
  AdminProductListItem,
  AdminVariantDto,
  RemoveOneUnitResponse,
  Paginated,
  ProductKind,
  StylePreference,
  UploadSignatureDto,
} from "@soluciones-opticas/shared";
import { prisma } from "../lib/prisma.js";
import { canonicalShape } from "../lib/frame-shapes.js";
import { ApiError } from "../lib/api-error.js";
import { generateUniqueSlug } from "../lib/slug.js";
import { MAX_IMAGE_BYTES } from "../lib/image-validation.js";
import { IMAGE_ORDER } from "../lib/image-order.js";
import { isOwnedPublicId } from "../lib/image-ownership.js";
import { computeIsComplete } from "../lib/product-completeness.js";
import * as imageProvider from "./image-provider.service.js";
import {
  committedUnits,
  inventoryForVariants,
  lockStockAtVersion,
  removeOneUnit,
} from "./inventory.service.js";
import type {
  AdminProductsListQuery,
  CreateImageBody,
  CreateProductBody,
  CreateVariantBody,
  CreateVariantsBatchBody,
  SkuSearchQuery,
  UpdateImageBody,
  UpdateProductBody,
  UpdateVariantBody,
} from "../schemas/admin-products.schema.js";
import type { SetProductLensTypesBody } from "../schemas/admin-lens.schema.js";

// -------- shared select shapes / DTO mapping --------

const IMAGE_SELECT = {
  id: true,
  variantId: true,
  cloudinaryPublicId: true,
  alt: true,
  sortOrder: true,
  isPrimary: true,
  createdAt: true,
} as const;

const VARIANT_SELECT = {
  id: true,
  productId: true,
  color: true,
  material: true,
  label: true,
  colorTones: true,
  sku: true,
  stock: true,
  stockVersion: true,
  priceOverride: true,
  createdAt: true,
  updatedAt: true,
  images: { orderBy: IMAGE_ORDER, select: IMAGE_SELECT },
} as const;

const PRODUCT_DETAIL_SELECT = {
  id: true,
  name: true,
  slug: true,
  kind: true,
  accessoryRole: true,
  soldIndividually: true,
  shape: true,
  styles: true,
  basePrice: true,
  lensWidth: true,
  bridgeWidth: true,
  templeLength: true,
  lensHeight: true,
  frameWidth: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  brand: { select: { id: true, name: true, slug: true } },
  category: { select: { id: true, name: true, slug: true } },
  variants: { select: VARIANT_SELECT },
  lensTypes: {
    orderBy: { lensType: { name: "asc" as const } },
    select: { lensType: { select: { id: true, name: true, slug: true, deletedAt: true } } },
  },
} as const;

const PRODUCT_LIST_SELECT = {
  id: true,
  name: true,
  slug: true,
  kind: true,
  accessoryRole: true,
  soldIndividually: true,
  shape: true,
  styles: true,
  basePrice: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  brand: { select: { id: true, name: true, slug: true } },
  category: { select: { id: true, name: true, slug: true } },
  _count: { select: { variants: true } },
  // Real Catalog Readiness: a second, independently-filtered look at
  // the same `variants` relation — `_count` above counts *all*
  // variants (the existing "Variantes" column), this one fetches at
  // most one variant that itself has an image, just to know whether
  // any exist (`take: 1`, cheap, still batched by Prisma — no N+1).
  // Both can coexist because `_count.select` and a top-level relation
  // select are different selection targets, not the same key.
  variants: { where: { images: { some: {} } }, select: { id: true }, take: 1 },
} as const;

type ProductDetailRow = Prisma.ProductGetPayload<{ select: typeof PRODUCT_DETAIL_SELECT }>;
type ProductListRow = Prisma.ProductGetPayload<{ select: typeof PRODUCT_LIST_SELECT }>;
type VariantRow = Prisma.ProductVariantGetPayload<{ select: typeof VARIANT_SELECT }>;
type ImageRow = Prisma.ProductImageGetPayload<{ select: typeof IMAGE_SELECT }>;

function toImageDto(row: ImageRow): AdminImageDto {
  return {
    id: row.id,
    variantId: row.variantId,
    cloudinaryPublicId: row.cloudinaryPublicId,
    alt: row.alt,
    sortOrder: row.sortOrder,
    isPrimary: row.isPrimary,
    createdAt: row.createdAt.toISOString(),
  };
}

function toVariantDto(row: VariantRow): AdminVariantDto {
  return {
    id: row.id,
    productId: row.productId,
    color: row.color,
    material: row.material,
    label: row.label,
    colorTones: row.colorTones as AdminVariantDto["colorTones"],
    sku: row.sku,
    stock: row.stock,
    stockVersion: row.stockVersion,
    priceOverride: row.priceOverride?.toNumber() ?? null,
    images: row.images.map(toImageDto),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toProductDetailDto(row: ProductDetailRow): AdminProductDetail {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    brand: row.brand,
    category: row.category,
    kind: row.kind,
    accessoryRole: row.accessoryRole,
    soldIndividually: row.soldIndividually,
    shape: row.shape,
    styles: row.styles as StylePreference[],
    basePrice: row.basePrice.toNumber(),
    frameMeasurements: {
      lensWidth: row.lensWidth,
      bridgeWidth: row.bridgeWidth,
      templeLength: row.templeLength,
      lensHeight: row.lensHeight,
      frameWidth: row.frameWidth,
    },
    variants: row.variants.map(toVariantDto),
    isComplete: computeIsComplete(row.variants),
    lensTypes: row.lensTypes.map(({ lensType }) => ({
      ...lensType,
      deletedAt: lensType.deletedAt?.toISOString() ?? null,
    })),
    deletedAt: row.deletedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toProductListItemDto(row: ProductListRow): AdminProductListItem {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    brand: row.brand,
    category: row.category,
    kind: row.kind,
    accessoryRole: row.accessoryRole,
    soldIndividually: row.soldIndividually,
    shape: row.shape,
    styles: row.styles as StylePreference[],
    basePrice: row.basePrice.toNumber(),
    variantCount: row._count.variants,
    // `row.variants` here is the filtered take-1 lookup added to
    // PRODUCT_LIST_SELECT above (variants with at least one image) —
    // non-empty means complete. Not computeIsComplete(row.variants):
    // that helper expects each variant's own `images` array to check
    // its length, but this list query only fetches variant `id`s (the
    // filtering already happened in the `where`), so a plain
    // length check is the correct match for this shape.
    isComplete: row.variants.length > 0,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// -------- products --------

export async function listAdminProducts(
  query: AdminProductsListQuery,
): Promise<Paginated<AdminProductListItem>> {
  const { page, limit, q, includeDeleted, kind } = query;
  const offset = (page - 1) * limit;

  const where: Prisma.ProductWhereInput = {
    ...(includeDeleted ? {} : { deletedAt: null }),
    ...(q ? { name: { contains: q, mode: "insensitive" } } : {}),
    ...(kind ? { kind } : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: offset,
      take: limit,
      select: PRODUCT_LIST_SELECT,
    }),
    prisma.product.count({ where }),
  ]);

  return {
    data: rows.map(toProductListItemDto),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

// Unlike the public catalog, admin can fetch a soft-deleted product
// directly (e.g. to review it before restoring) — no `deletedAt: null`
// filter here.
export async function getAdminProduct(id: string): Promise<AdminProductDetail> {
  const row = await prisma.product.findUnique({ where: { id }, select: PRODUCT_DETAIL_SELECT });
  if (!row) throw ApiError.notFound(`No product found with id "${id}".`);
  const detail = toProductDetailDto(row);
  const inventory = await inventoryForVariants(row.variants);
  return {
    ...detail,
    variants: detail.variants.map((variant) => ({
      ...variant,
      inventory: inventory.get(variant.id),
    })),
  };
}

/** One variant with its inventory split — the answer of stock operations. */
export async function getAdminVariant(
  productId: string,
  variantId: string,
): Promise<AdminVariantDto> {
  const row = await requireVariantOfProduct(productId, variantId);
  const inventory = await inventoryForVariants([row]);
  return { ...toVariantDto(row), inventory: inventory.get(row.id) };
}

// Lens compatibility (ADR-0023) — replaces the product's full set of
// compatible lens types. Explicit admin decision only: never inferred
// from category. A type can be newly attached only while active; one
// already attached may stay even if soft-deleted since (the public
// side hides it anyway), so re-saving never fails on the admin's
// unrelated edits.
export async function setProductLensTypes(
  id: string,
  body: SetProductLensTypesBody,
): Promise<AdminProductDetail> {
  const product = await prisma.product.findUnique({
    where: { id },
    select: { id: true, kind: true },
  });
  if (!product) throw ApiError.notFound(`No product found with id "${id}".`);

  const lensTypeIds = [...new Set(body.lensTypeIds)];
  if (product.kind === "ACCESSORY" && lensTypeIds.length > 0) {
    throw ApiError.validation("Los accesorios no se combinan con cristales.");
  }
  const found = await prisma.lensType.findMany({
    where: { id: { in: lensTypeIds } },
    select: {
      id: true,
      deletedAt: true,
      products: { where: { productId: id }, select: { productId: true } },
    },
  });
  const attachable = found.filter((type) => type.deletedAt === null || type.products.length > 0);
  if (attachable.length !== lensTypeIds.length) {
    throw ApiError.validation("Alguno de los cristales elegidos no existe o fue eliminado.");
  }

  await prisma.$transaction([
    prisma.productLensType.deleteMany({
      where: { productId: id, lensTypeId: { notIn: lensTypeIds } },
    }),
    prisma.productLensType.createMany({
      data: lensTypeIds.map((lensTypeId) => ({ productId: id, lensTypeId })),
      skipDuplicates: true,
    }),
  ]);
  return getAdminProduct(id);
}

async function assertActiveBrandAndCategory(brandId: string, categoryId: string): Promise<void> {
  const [brand, category] = await Promise.all([
    prisma.brand.findUnique({ where: { id: brandId }, select: { deletedAt: true } }),
    prisma.category.findUnique({ where: { id: categoryId }, select: { deletedAt: true } }),
  ]);
  if (!brand || brand.deletedAt) {
    throw ApiError.validation(`Brand "${brandId}" no existe o fue eliminada.`);
  }
  if (!category || category.deletedAt) {
    throw ApiError.validation(`Category "${categoryId}" no existe o fue eliminada.`);
  }
}

// ADR-0028 rules per kind, with the field in `details.fieldErrors` (same
// shape as a Zod flatten) so the admin form can mark it. The database
// CHECKs enforce the same invariants; these give the Spanish message.
const FRAME_ONLY_FIELDS = [
  "shape",
  "lensWidth",
  "bridgeWidth",
  "templeLength",
  "lensHeight",
  "frameWidth",
] as const;

function kindError(field: string, message: string): ApiError {
  return ApiError.validation(message, { formErrors: [], fieldErrors: { [field]: [message] } });
}

function assertKindRules(
  kind: ProductKind,
  body: Partial<Pick<CreateProductBody, (typeof FRAME_ONLY_FIELDS)[number] | "styles">> & {
    accessoryRole?: AccessoryRole;
    soldIndividually?: boolean;
  },
): void {
  if (kind === "FRAME") {
    if (body.accessoryRole !== undefined) {
      throw kindError("accessoryRole", "Solo los accesorios tienen tipo de accesorio.");
    }
    if (body.soldIndividually === false) {
      throw kindError("soldIndividually", "Los anteojos siempre se venden individualmente.");
    }
    return;
  }
  const optical =
    FRAME_ONLY_FIELDS.find((field) => body[field] !== undefined && body[field] !== null) ??
    (body.styles && body.styles.length > 0 ? "styles" : undefined);
  if (optical) {
    throw kindError(optical, "Los accesorios no llevan forma, estilos ni medidas de armazón.");
  }
}

export async function createProduct(body: CreateProductBody): Promise<AdminProductDetail> {
  const kind = body.kind;
  assertKindRules(kind, body);
  if (kind === "ACCESSORY" && !body.accessoryRole) {
    throw kindError("accessoryRole", "Elegí el tipo de accesorio.");
  }
  await assertActiveBrandAndCategory(body.brandId, body.categoryId);

  const slug = await generateUniqueSlug(
    body.name,
    async (candidate) => (await prisma.product.count({ where: { slug: candidate } })) > 0,
  );

  const row = await prisma.product.create({
    data: {
      name: body.name,
      slug,
      brandId: body.brandId,
      categoryId: body.categoryId,
      kind,
      accessoryRole: kind === "ACCESSORY" ? body.accessoryRole : null,
      soldIndividually: kind === "ACCESSORY" ? (body.soldIndividually ?? true) : true,
      shape: resolveShapeInput(body.shape ?? null, null),
      styles: body.styles ?? [],
      basePrice: body.basePrice,
      lensWidth: body.lensWidth ?? null,
      bridgeWidth: body.bridgeWidth ?? null,
      templeLength: body.templeLength ?? null,
      lensHeight: body.lensHeight ?? null,
      frameWidth: body.frameWidth ?? null,
    },
    select: PRODUCT_DETAIL_SELECT,
  });
  return toProductDetailDto(row);
}

export async function updateProduct(
  id: string,
  body: UpdateProductBody,
): Promise<AdminProductDetail> {
  await getAdminProduct(id);
  const current = await prisma.product.findUniqueOrThrow({
    where: { id },
    select: { brandId: true, categoryId: true, kind: true, shape: true },
  });
  if (body.kind !== undefined && body.kind !== current.kind) {
    throw kindError("kind", "El tipo de producto no se puede cambiar. Creá un producto nuevo.");
  }
  assertKindRules(current.kind, body);

  if (body.brandId !== undefined || body.categoryId !== undefined) {
    await assertActiveBrandAndCategory(
      body.brandId ?? current.brandId,
      body.categoryId ?? current.categoryId,
    );
  }

  const row = await prisma.product.update({
    where: { id },
    data: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.brandId !== undefined ? { brandId: body.brandId } : {}),
      ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
      ...(body.accessoryRole !== undefined ? { accessoryRole: body.accessoryRole } : {}),
      ...(body.soldIndividually !== undefined ? { soldIndividually: body.soldIndividually } : {}),
      ...(body.shape !== undefined ? { shape: resolveShapeInput(body.shape, current.shape) } : {}),
      ...(body.styles !== undefined ? { styles: body.styles } : {}),
      ...(body.basePrice !== undefined ? { basePrice: body.basePrice } : {}),
      ...(body.lensWidth !== undefined ? { lensWidth: body.lensWidth } : {}),
      ...(body.bridgeWidth !== undefined ? { bridgeWidth: body.bridgeWidth } : {}),
      ...(body.templeLength !== undefined ? { templeLength: body.templeLength } : {}),
      ...(body.lensHeight !== undefined ? { lensHeight: body.lensHeight } : {}),
      ...(body.frameWidth !== undefined ? { frameWidth: body.frameWidth } : {}),
    },
    select: PRODUCT_DETAIL_SELECT,
  });
  return toProductDetailDto(row);
}

export async function softDeleteProduct(id: string): Promise<AdminProductDetail> {
  await getAdminProduct(id);
  const row = await prisma.product.update({
    where: { id },
    data: { deletedAt: new Date() },
    select: PRODUCT_DETAIL_SELECT,
  });
  return toProductDetailDto(row);
}

export async function restoreProduct(id: string): Promise<AdminProductDetail> {
  await getAdminProduct(id);
  const row = await prisma.product.update({
    where: { id },
    data: { deletedAt: null },
    select: PRODUCT_DETAIL_SELECT,
  });
  return toProductDetailDto(row);
}

// -------- variants --------
//
// Explicit, resource-oriented CRUD (create one / update one / delete
// one) rather than a nested "send the whole variants array, diff it
// server-side" PATCH — the safer of the two shapes discussed for this
// phase: there is no risk of an admin's incomplete array silently
// wiping variants they simply didn't include in a request, and every
// operation is independently testable and authorizable.

async function requireVariantOfProduct(productId: string, variantId: string): Promise<VariantRow> {
  const variant = await prisma.productVariant.findUnique({
    where: { id: variantId },
    select: VARIANT_SELECT,
  });
  if (!variant || variant.productId !== productId) {
    throw ApiError.notFound(`No variant found with id "${variantId}" on product "${productId}".`);
  }
  return variant;
}

// ADR-0028: a presentation label belongs to accessory variants only;
// clearing it (null) is always allowed.
async function assertLabelAllowed(productId: string, label: string | null | undefined) {
  if (label === undefined || label === null) return;
  const product = await prisma.product.findUniqueOrThrow({
    where: { id: productId },
    select: { kind: true },
  });
  if (product.kind !== "ACCESSORY") {
    throw kindError(
      "label",
      "Solo los colores o presentaciones de accesorios llevan presentación.",
    );
  }
}

// An accessory can't have the same color (and presentation) twice:
// "Negro" and " negro " or "Marrón"/"marron" are the same variant.
// Frames keep their existing rules.
export function variantKey(color: string | null, label: string | null): string {
  const norm = (value: string | null) =>
    (value ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
  return `${norm(color)}|${norm(label)}`;
}

function duplicateColorError(color: string | null, label: string | null): ApiError {
  const name = [color, label].filter(Boolean).join(" · ") || "sin color";
  return ApiError.conflict(`El color «${name}» ya está cargado en este accesorio.`);
}

async function assertNoDuplicateAccessoryVariant(
  productId: string,
  color: string | null,
  label: string | null,
  exceptVariantId?: string,
) {
  const product = await prisma.product.findUniqueOrThrow({
    where: { id: productId },
    select: { kind: true, variants: { select: { id: true, color: true, label: true } } },
  });
  if (product.kind !== "ACCESSORY") return;
  const key = variantKey(color, label);
  const clash = product.variants.some(
    (variant) => variant.id !== exceptVariantId && variantKey(variant.color, variant.label) === key,
  );
  if (clash) throw duplicateColorError(color, label);
}

/** Several variants at once, all or nothing. An accessory never repeats a
 * color; a frame may — the same color in another material or lens tint is
 * another piece, told apart by its own SKU (as with a single new variant). */
export async function createVariantsBatch(
  productId: string,
  body: CreateVariantsBatchBody,
): Promise<AdminVariantDto[]> {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { kind: true, deletedAt: true, variants: { select: { color: true, label: true } } },
  });
  if (!product) throw ApiError.notFound("El producto no existe.");
  const seen = new Set(
    product.kind === "ACCESSORY"
      ? product.variants.map((variant) => variantKey(variant.color, variant.label))
      : [],
  );
  const skus = new Set<string>();
  for (const row of body.variants) {
    if (product.kind === "ACCESSORY") {
      const key = variantKey(row.color, row.label ?? null);
      if (seen.has(key)) throw duplicateColorError(row.color, row.label ?? null);
      seen.add(key);
    }
    if (skus.has(row.sku.toLowerCase())) {
      throw ApiError.conflict(`El SKU "${row.sku}" está repetido en la lista.`);
    }
    skus.add(row.sku.toLowerCase());
  }
  let currentSku: string | undefined;
  try {
    return await prisma.$transaction(async (tx) => {
      const created: AdminVariantDto[] = [];
      for (const row of body.variants) {
        currentSku = row.sku;
        const variant = await tx.productVariant.create({
          data: {
            productId,
            color: row.color,
            material: row.material ?? null,
            label: row.label ?? null,
            colorTones: row.colorTones ?? [],
            sku: row.sku,
            stock: row.stock,
            priceOverride: row.priceOverride ?? null,
          },
          select: VARIANT_SELECT,
        });
        created.push(toVariantDto(variant));
      }
      return created;
    });
  } catch (error) {
    throw toSkuConflictOrRethrow(error, currentSku);
  }
}

export async function createVariant(
  productId: string,
  body: CreateVariantBody,
): Promise<AdminVariantDto> {
  await getAdminProduct(productId);
  await assertLabelAllowed(productId, body.label);
  await assertNoDuplicateAccessoryVariant(productId, body.color ?? null, body.label ?? null);
  try {
    const row = await prisma.productVariant.create({
      data: {
        productId,
        color: body.color ?? null,
        material: body.material ?? null,
        label: body.label ?? null,
        colorTones: body.colorTones ?? [],
        sku: body.sku,
        stock: body.stock,
        priceOverride: body.priceOverride ?? null,
      },
      select: VARIANT_SELECT,
    });
    return toVariantDto(row);
  } catch (error) {
    throw toSkuConflictOrRethrow(error, body.sku);
  }
}

export async function updateVariant(
  productId: string,
  variantId: string,
  body: UpdateVariantBody,
  actorUserId?: string | null,
): Promise<AdminVariantDto> {
  const current = await requireVariantOfProduct(productId, variantId);
  await assertLabelAllowed(productId, body.label);
  if (body.color !== undefined || body.label !== undefined) {
    await assertNoDuplicateAccessoryVariant(
      productId,
      body.color !== undefined ? body.color : current.color,
      body.label !== undefined ? body.label : current.label,
      variantId,
    );
  }
  try {
    // A new stock is saved only over the version the admin saw
    // (docs/INVENTARIO.md): the row is locked and its version checked in
    // the same transaction as the write — never a silent overwrite of a
    // figure an order, an expiry or another admin changed meanwhile.
    await prisma.$transaction(async (tx) => {
      let stockBefore: number | null = null;
      let sku = current.sku;
      if (body.stock !== undefined) {
        const locked = await lockStockAtVersion(tx, variantId, body.expectedStockVersion!);
        stockBefore = locked.stock;
        sku = locked.sku;
      }
      await tx.productVariant.update({
        where: { id: variantId },
        data: {
          ...(body.color !== undefined ? { color: body.color } : {}),
          ...(body.material !== undefined ? { material: body.material } : {}),
          ...(body.label !== undefined ? { label: body.label } : {}),
          ...(body.colorTones !== undefined ? { colorTones: body.colorTones } : {}),
          ...(body.sku !== undefined ? { sku: body.sku } : {}),
          ...(body.stock !== undefined ? { stock: body.stock } : {}),
          ...(body.priceOverride !== undefined ? { priceOverride: body.priceOverride } : {}),
        },
        select: { id: true },
      });
      if (body.stock !== undefined && stockBefore !== null && stockBefore !== body.stock) {
        await tx.stockMovement.create({
          data: {
            variantId,
            variantSku: body.sku ?? sku,
            kind: "MANUAL_SET",
            delta: body.stock - stockBefore,
            stockBefore,
            stockAfter: body.stock,
            actorUserId: actorUserId ?? null,
          },
        });
      }
    });
  } catch (error) {
    throw toSkuConflictOrRethrow(error, body.sku);
  }
  return getAdminVariant(productId, variantId);
}

function toSkuConflictOrRethrow(error: unknown, sku: string | undefined): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return ApiError.conflict(`El SKU "${sku}" ya está en uso.`);
  }
  return error;
}

// Hard delete, deliberately — ProductVariant has no deletedAt column
// (unlike Brand/Category/Product), and nothing outside its own images
// (which cascade) references a variant by id: no cart, no order, no
// per-variant favorite exists in this schema. Removing a variant here
// is a real, permanent removal, not a soft hide. See
// docs/adr/0021-admin-catalog-management.md "Variant/image deletion".
//
// Real Catalog Readiness §11/§12: deleting a variant used to leave its
// images' Cloudinary assets orphaned forever — the DB cascade removed
// the ProductImage *rows*, but nothing ever told the provider. Fixed by
// deleting every remote asset first, one at a time (not Promise.all —
// see below), and only deleting the variant from DB once all of them
// are confirmed gone.
//
// There is no real distributed transaction between Cloudinary and
// Postgres, and this doesn't invent one. The chosen semantics, in the
// same spirit as deleteImage's own single-asset ordering:
//   - every image's remote asset is attempted in sequence; the first
//     failure stops the loop immediately and rethrows (502, from
//     deleteRemoteAsset) — the variant (and every image, including
//     ones already deleted remotely in this same call) stays
//     completely untouched in DB.
//   - this IS safe to retry even after a partial failure: an image
//     already removed from Cloudinary makes deleteRemoteAsset's next
//     call against it a no-op ("not found" is treated as success — see
//     lib/cloudinary.ts's destroyRemoteAsset), so a second attempt
//     picks up exactly where the first one stopped.
//   - the one narrow, openly-documented gap (not hidden): between a
//     partial success and the caller's retry, a DB row can briefly
//     reference an image that's already gone from Cloudinary. This is
//     the exact same class of gap deleteImage already accepts for its
//     own DB-delete-after-remote-success step — logged loudly if it's
//     ever the *last* step that fails, never silently swallowed.
//
// A file is only destroyed when it belongs to this variant and no image of
// another variant points to it (canDestroyRemote); otherwise it is kept and
// logged, and the variant is still deleted.
export async function deleteVariant(productId: string, variantId: string): Promise<void> {
  const variant = await requireVariantOfProduct(productId, variantId);
  // Units held by orders (reserved or sold, not delivered) could never be
  // given back or handed over once the row is gone: refused before any
  // photo is touched.
  if ((await committedUnits(variantId)) > 0) {
    throw new ApiError(
      409,
      "VARIANT_HAS_ORDERS",
      "Esta variante tiene unidades reservadas o vendidas en pedidos online sin entregar. Resolvé esos pedidos antes de eliminarla.",
    );
  }
  const ownImageIds = variant.images.map((image) => image.id);

  for (const publicId of new Set(variant.images.map((image) => image.cloudinaryPublicId))) {
    if (await canDestroyRemote(publicId, productId, variantId, ownImageIds, "deleteVariant")) {
      await imageProvider.deleteRemoteAsset(publicId);
    }
  }

  try {
    await prisma.productVariant.delete({ where: { id: variantId } });
  } catch (error) {
    console.error(
      "CRITICAL: Cloudinary assets deleted but the variant row survived — orphaned reference(s)",
      { variantId, imageIds: variant.images.map((image) => image.id), error },
    );
    throw error;
  }
}

// -------- images (metadata only — see "Image storage" in the ADR) --------

async function requireImageOfVariant(
  productId: string,
  variantId: string,
  imageId: string,
): Promise<ImageRow> {
  await requireVariantOfProduct(productId, variantId);
  const image = await prisma.productImage.findUnique({
    where: { id: imageId },
    select: IMAGE_SELECT,
  });
  if (!image || image.variantId !== variantId) {
    throw ApiError.notFound(`No image found with id "${imageId}" on variant "${variantId}".`);
  }
  return image;
}

// The one rule before our API removes a file from Cloudinary (deleteImage,
// deleteVariant, a failed create): the file must belong to this exact
// variant (lib/image-ownership.ts) and no image row other than the ones
// being removed may point to it. When either can't be confirmed — a
// foreign or legacy id, a shared file, or the check itself failing — the
// file is kept and the incident logged: a kept file only costs storage, a
// wrong delete loses a commercial photo.
async function canDestroyRemote(
  publicId: string,
  productId: string,
  variantId: string,
  removedImageIds: string[],
  operation: string,
): Promise<boolean> {
  if (!isOwnedPublicId(publicId, productId, variantId)) {
    console.warn("Cloudinary file kept: it does not belong to this variant", {
      operation,
      publicId,
      productId,
      variantId,
    });
    return false;
  }
  try {
    const others = await prisma.productImage.count({
      where: { cloudinaryPublicId: publicId, id: { notIn: removedImageIds } },
    });
    if (others === 0) return true;
    console.warn("Cloudinary file kept: another image still points to it", {
      operation,
      publicId,
      others,
    });
  } catch (error) {
    console.error("Cloudinary file kept: could not check who points to it", {
      operation,
      publicId,
      error,
    });
  }
  return false;
}

function isUniquePublicIdViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

// Only one primary image per variant — when the incoming write sets
// isPrimary: true, every sibling image on the same variant is unset in
// the same transaction, so the invariant never has a moment where two
// images on one variant both read as primary.
async function clearOtherPrimaryImages(
  tx: Prisma.TransactionClient,
  variantId: string,
  exceptImageId?: string,
): Promise<void> {
  await tx.productImage.updateMany({
    where: { variantId, isPrimary: true, ...(exceptImageId ? { id: { not: exceptImageId } } : {}) },
    data: { isPrimary: false },
  });
}

// Every write to one variant's images (create, primary change, reorder,
// delete + promotion) first locks the variant row, so those writes run
// one at a time per variant. Without it, two concurrent "mark primary"
// requests can each clear the other's snapshot and both commit — two
// primaries. A partial unique index would be the database-level
// guarantee, but that is a migration; this lock needs none. Returns
// false when the variant no longer exists (deleted concurrently).
async function lockVariantImages(
  tx: Prisma.TransactionClient,
  variantId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM product_variants WHERE id = ${variantId}::uuid FOR UPDATE`;
  return rows.length > 0;
}

function variantGone(variantId: string): ApiError {
  return ApiError.notFound(`No variant found with id "${variantId}".`);
}

// The variant invariant every image write ends with (callers hold the
// variant lock): a variant with images has exactly one primary, the
// primary is always first, and positions are 0..n-1. Everything else
// keeps its relative order. When no image is primary (the primary was
// deleted, or older data never had one), the first in order is promoted —
// so "delete the primary" promotes the next photo and keeps it first, and
// "mark as primary" (set before calling this) moves that photo to the top.
async function normalizeImageOrder(tx: Prisma.TransactionClient, variantId: string): Promise<void> {
  // IMAGE_ORDER sorts the primary first, so images[0] is the primary when
  // one exists — and the right one to promote when none does.
  const images = await tx.productImage.findMany({
    where: { variantId },
    orderBy: IMAGE_ORDER,
    select: { id: true, sortOrder: true, isPrimary: true },
  });
  if (images.length === 0) return;
  const primaryId = images[0]!.id;
  if (!images[0]!.isPrimary || images.filter((image) => image.isPrimary).length !== 1) {
    await clearOtherPrimaryImages(tx, variantId, primaryId);
    await tx.productImage.update({ where: { id: primaryId }, data: { isPrimary: true } });
  }
  for (const [index, image] of images.entries()) {
    if (image.sortOrder !== index) {
      await tx.productImage.update({ where: { id: image.id }, data: { sortOrder: index } });
    }
  }
}

async function readImage(tx: Prisma.TransactionClient, imageId: string) {
  return tx.productImage.findUniqueOrThrow({ where: { id: imageId }, select: IMAGE_SELECT });
}

export const IMAGE_NOT_UPLOADED = "IMAGE_NOT_UPLOADED";

// Called *after* the browser has already uploaded the file straight to
// Cloudinary (see signImageUpload below) — this only ever persists
// metadata. Rules, in order:
//   1. The public_id must be a file of this very variant
//      (lib/image-ownership.ts): anything else is refused with 400 and
//      nothing is deleted — not even "cleaned up".
//   2. Idempotent: a public_id is saved once (unique index). Sending it
//      again — a retry after a lost answer, or two concurrent requests —
//      answers the saved row (200) instead of creating another.
//   3. `verifyUpload` (a retry of a photo the client isn't sure finished
//      uploading): before saving, Cloudinary must confirm it has the file;
//      if not, 409 IMAGE_NOT_UPLOADED and the client uploads it again.
//   4. §25 orphan prevention: if saving fails, the just-uploaded file is
//      removed best-effort — only through canDestroyRemote, so never a
//      file some saved row points to (e.g. the row a racing request
//      saved).
// A new image goes last (max sortOrder + 1); the variant's first image is
// always primary. An image created as primary goes first (normalizeImageOrder).
export async function createImage(
  productId: string,
  variantId: string,
  body: CreateImageBody,
): Promise<{ image: AdminImageDto; created: boolean }> {
  await requireVariantOfProduct(productId, variantId);
  const publicId = body.cloudinaryPublicId;
  if (!isOwnedPublicId(publicId, productId, variantId)) {
    throw ApiError.validation(
      "La foto no corresponde a esta variante. Volvé a subirla desde el panel.",
      { field: "cloudinaryPublicId" },
    );
  }

  const saved = await savedImageFor(publicId, variantId);
  if (saved) return { image: toImageDto(saved), created: false };
  if (body.verifyUpload && !(await imageProvider.assetExists(publicId))) {
    throw new ApiError(409, IMAGE_NOT_UPLOADED, "La foto no llegó a subirse. Volvé a subirla.");
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      if (!(await lockVariantImages(tx, variantId))) throw variantGone(variantId);
      // Re-read under the lock: a concurrent request may have just saved it.
      const again = await tx.productImage.findUnique({
        where: { cloudinaryPublicId: publicId },
        select: IMAGE_SELECT,
      });
      if (again) return { row: again, created: false };
      const siblings = await tx.productImage.aggregate({
        where: { variantId },
        _max: { sortOrder: true },
        _count: { _all: true },
      });
      const hasPrimary =
        (await tx.productImage.count({ where: { variantId, isPrimary: true } })) > 0;
      const isPrimary = body.isPrimary || !hasPrimary;
      if (isPrimary) {
        await clearOtherPrimaryImages(tx, variantId);
      }
      const sortOrder =
        body.sortOrder ?? (siblings._count._all === 0 ? 0 : (siblings._max.sortOrder ?? 0) + 1);
      const created = await tx.productImage.create({
        data: { variantId, cloudinaryPublicId: publicId, alt: body.alt, sortOrder, isPrimary },
        select: { id: true },
      });
      await normalizeImageOrder(tx, variantId);
      return { row: await readImage(tx, created.id), created: true };
    });
    if (result.row.variantId !== variantId) throw foreignImage();
    return { image: toImageDto(result.row), created: result.created };
  } catch (error) {
    if (isUniquePublicIdViolation(error)) {
      const winner = await savedImageFor(publicId, variantId);
      if (winner) return { image: toImageDto(winner), created: false };
    }
    if (await canDestroyRemote(publicId, productId, variantId, [], "createImage")) {
      await imageProvider.tryCleanupOrphanedAsset(publicId);
    }
    throw error;
  }
}

function foreignImage(): ApiError {
  return ApiError.conflict("Esa foto ya está guardada en otra variante.");
}

// The row already saved under this public_id, if any (one at most: unique).
async function savedImageFor(publicId: string, variantId: string) {
  const row = await prisma.productImage.findUnique({
    where: { cloudinaryPublicId: publicId },
    select: IMAGE_SELECT,
  });
  if (row && row.variantId !== variantId) throw foreignImage();
  return row;
}

export async function signImageUpload(
  productId: string,
  variantId: string,
): Promise<UploadSignatureDto> {
  await requireVariantOfProduct(productId, variantId);
  const signature = imageProvider.generateUploadSignature(productId, variantId);
  return { ...signature, maxFileSizeBytes: MAX_IMAGE_BYTES };
}

export async function updateImage(
  productId: string,
  variantId: string,
  imageId: string,
  body: UpdateImageBody,
): Promise<AdminImageDto> {
  await requireImageOfVariant(productId, variantId, imageId);

  const row = await prisma.$transaction(async (tx) => {
    if (!(await lockVariantImages(tx, variantId))) throw variantGone(variantId);
    // Re-read under the lock: a concurrent request may have changed it.
    const current = await tx.productImage.findFirst({
      where: { id: imageId, variantId },
      select: { isPrimary: true, cloudinaryPublicId: true },
    });
    if (!current) {
      throw ApiError.notFound(`No image found with id "${imageId}" on variant "${variantId}".`);
    }
    // The file of a saved photo never changes: pointing a row at another
    // file would let a later delete destroy that file.
    if (
      body.cloudinaryPublicId !== undefined &&
      body.cloudinaryPublicId !== current.cloudinaryPublicId
    ) {
      throw ApiError.validation(
        "El archivo de una foto no se puede cambiar. Subí una foto nueva y eliminá la anterior.",
        { field: "cloudinaryPublicId" },
      );
    }
    if (body.isPrimary === false && current.isPrimary) {
      throw ApiError.conflict(
        "La imagen principal no se puede desmarcar. Marcá otra imagen como principal.",
      );
    }
    if (body.isPrimary === true) {
      await clearOtherPrimaryImages(tx, variantId, imageId);
    }
    await tx.productImage.update({
      where: { id: imageId },
      data: {
        ...(body.alt !== undefined ? { alt: body.alt } : {}),
        ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        ...(body.isPrimary !== undefined ? { isPrimary: body.isPrimary } : {}),
      },
    });
    // A new primary moves to the first position (the others keep their
    // relative order); an explicit sortOrder can never push the primary
    // out of first place.
    await normalizeImageOrder(tx, variantId);
    return readImage(tx, imageId);
  });
  return toImageDto(row);
}

// Rewrites sortOrder to 0..n-1 following `imageIds`, atomically. The list
// must be exactly the variant's current images: a missing, extra, foreign
// or unknown id means the admin's screen is stale (another upload or
// delete happened), so nothing is written and the caller gets a 409. The
// primary must stay first — to change it, mark another image as primary.
export async function reorderImages(
  productId: string,
  variantId: string,
  imageIds: string[],
): Promise<AdminImageDto[]> {
  await requireVariantOfProduct(productId, variantId);
  if (new Set(imageIds).size !== imageIds.length) {
    throw ApiError.validation("El orden enviado tiene imágenes repetidas.");
  }

  const rows = await prisma.$transaction(async (tx) => {
    if (!(await lockVariantImages(tx, variantId))) throw variantGone(variantId);
    const current = await tx.productImage.findMany({
      where: { variantId },
      select: { id: true, isPrimary: true },
    });
    const currentIds = new Set(current.map((image) => image.id));
    if (current.length !== imageIds.length || imageIds.some((id) => !currentIds.has(id))) {
      throw ApiError.conflict(
        "Las imágenes de esta variante cambiaron. Recargá la página e intentá ordenar de nuevo.",
      );
    }
    const primary = current.find((image) => image.isPrimary);
    if (primary && imageIds[0] !== primary.id) {
      throw ApiError.conflict(
        "La foto principal siempre va primera. Para cambiarla, marcá otra foto como principal.",
      );
    }
    for (const [index, id] of imageIds.entries()) {
      await tx.productImage.update({ where: { id }, data: { sortOrder: index } });
    }
    await normalizeImageOrder(tx, variantId);
    return tx.productImage.findMany({
      where: { variantId },
      orderBy: IMAGE_ORDER,
      select: IMAGE_SELECT,
    });
  });
  return rows.map(toImageDto);
}

// Explicit ordering, per §18/19 of the brief — there is no real
// distributed transaction across our database and an external provider,
// so the two steps are sequenced deliberately rather than left to
// chance:
//   1. identify the DB row (already done by requireImageOfVariant) to
//      get its cloudinaryPublicId.
//   2. remove the remote asset. If this fails, the DB row is left
//      completely untouched and the error propagates as-is (502) — the
//      UI must never claim success while the asset still exists
//      remotely, and a retry is always safe (remote delete is
//      idempotent).
//   3. only once the remote asset is confirmed gone (or was already
//      gone), delete the DB row. If *this* step fails — a narrow,
//      rare window — the asset is genuinely gone from Cloudinary but
//      the DB still references it; that inconsistency is logged loudly
//      as a known, named limitation (no automatic reconciliation exists
//      in V1) rather than silently swallowed, and the error still
//      propagates so the admin knows to retry/investigate rather than
//      seeing a false success.
export async function deleteImage(
  productId: string,
  variantId: string,
  imageId: string,
): Promise<void> {
  const image = await requireImageOfVariant(productId, variantId, imageId);
  // Never remove a file of another variant, or one another row points to.
  if (
    await canDestroyRemote(image.cloudinaryPublicId, productId, variantId, [imageId], "deleteImage")
  ) {
    await imageProvider.deleteRemoteAsset(image.cloudinaryPublicId);
  }
  try {
    // Delete + promotion are one transaction under the variant lock, so a
    // concurrent "mark primary" or a second delete can never leave the
    // variant with zero or two primaries.
    await prisma.$transaction(async (tx) => {
      if (!(await lockVariantImages(tx, variantId))) return; // variant (and image) already gone
      const deleted = await tx.productImage.deleteMany({ where: { id: imageId, variantId } });
      if (deleted.count === 0) return; // deleted concurrently — nothing left to do
      await normalizeImageOrder(tx, variantId);
    });
  } catch (error) {
    console.error(
      "CRITICAL: Cloudinary asset deleted but the DB image row survived — orphaned reference",
      { imageId, cloudinaryPublicId: image.cloudinaryPublicId, error },
    );
    throw error;
  }
}

/** Official shapes only (docs/CATALOGO_NORMALIZACION.md): a synonym is
 * stored as its official name ("gatito" → "Cat-eye"); null means "Sin
 * clasificar / Requiere revisión". A value sent back unchanged is kept
 * as stored, even an old synonym ("Gatito"): editing other fields of an
 * old product never reclassifies it — only the approved normalization or
 * an explicit choice does. */
export function resolveShapeInput(value: string | null, current: string | null): string | null {
  if (value === null || value.trim() === "") return null;
  if (current !== null && value === current) return current;
  const shape = canonicalShape(value);
  if (shape) return shape;
  throw ApiError.validation(
    `«${value}» no es una forma de la lista. Elegí una forma oficial o «Sin clasificar».`,
    { field: "shape" },
  );
}

/** Possible duplicates of a product being loaded: same name once case,
 * accents and spaces are ignored, or the same SKU ignoring case. Only a
 * warning for the admin — legitimate repeats (same model, another color)
 * are common, so nothing is ever blocked here. Deleted ones are included:
 * restoring may be better than loading again. */
export async function findSimilarProducts(query: {
  name?: string;
  sku?: string;
  excludeId?: string;
}): Promise<SimilarProductDto[]> {
  const name = query.name?.trim() ?? "";
  const sku = query.sku?.trim() ?? "";
  if (name.length < 3 && sku.length < 2) return [];
  const normalize = (column: Prisma.Sql) =>
    Prisma.sql`regexp_replace(translate(lower(trim(${column})), 'áàäâéèëêíìïîóòöôúùüûñ', 'aaaaeeeeiiiioooouuuun'), '\\s+', ' ', 'g')`;
  const exclude = query.excludeId ? Prisma.sql`AND p.id <> ${query.excludeId}::uuid` : Prisma.empty;
  const rows = await prisma.$queryRaw<
    {
      id: string;
      name: string;
      brandName: string;
      deletedAt: Date | null;
      reason: string;
      sku: string | null;
    }[]
  >`
    SELECT * FROM (
      SELECT p.id::text AS id, p.name, b.name AS "brandName", p.deleted_at AS "deletedAt",
             'SAME_NAME' AS reason, NULL::text AS sku
      FROM products p JOIN brands b ON b.id = p.brand_id
      WHERE ${name.length >= 3 ? Prisma.sql`${normalize(Prisma.sql`p.name`)} = ${normalize(Prisma.sql`${name}`)}` : Prisma.sql`FALSE`} ${exclude}
      UNION ALL
      SELECT p.id::text, p.name, b.name, p.deleted_at, 'SAME_SKU', v.sku
      FROM product_variants v JOIN products p ON p.id = v.product_id JOIN brands b ON b.id = p.brand_id
      WHERE ${sku.length >= 2 ? Prisma.sql`lower(v.sku) = lower(${sku})` : Prisma.sql`FALSE`} ${exclude}
    ) found
    ORDER BY reason DESC, "deletedAt" NULLS FIRST, name
    LIMIT 10
  `;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    brandName: row.brandName,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    reason: row.reason as SimilarProductDto["reason"],
    sku: row.sku,
  }));
}

/** The digits of a SKU, in order, leading zeros kept: "ABC-00125" → "00125". */
export function skuDigits(text: string): string {
  return text.replace(/\D/g, "");
}

/**
 * Variants found by the digits of their SKU, whatever letters, spaces,
 * dashes or slashes each employee typed around them. Exact digit matches
 * first, then SKUs that contain the digits (closest length first). The
 * stored SKU is only read, never rewritten. Deleted products are included
 * (flagged) so a code is never "lost". The digits travel as a bound
 * parameter; no index needed at the catalog's size (a sequential scan of
 * the variants).
 */
export async function searchVariantsBySkuDigits(
  query: SkuSearchQuery,
): Promise<AdminSkuSearchResult> {
  const { page, limit } = query;
  const digits = skuDigits(query.q);
  if (digits === "") {
    return { data: [], digits, pagination: { page, limit, total: 0, totalPages: 0 } };
  }
  const rows = await prisma.$queryRaw<
    {
      productId: string;
      productName: string;
      brandName: string;
      kind: AdminSkuSearchResult["data"][number]["kind"];
      productDeletedAt: Date | null;
      variantId: string;
      sku: string;
      color: string | null;
      label: string | null;
      exact: boolean;
      total: bigint;
    }[]
  >`
    WITH found AS (
      SELECT v.id, v.sku, v.color, v.label, v.product_id,
             regexp_replace(v.sku, '[^0-9]', '', 'g') AS digits
      FROM product_variants v
    )
    SELECT p.id::text AS "productId", p.name AS "productName", b.name AS "brandName",
           p.kind::text AS kind, p.deleted_at AS "productDeletedAt",
           f.id::text AS "variantId", f.sku, f.color, f.label,
           (f.digits = ${digits}) AS exact,
           count(*) OVER () AS total
    FROM found f
    JOIN products p ON p.id = f.product_id
    JOIN brands b ON b.id = p.brand_id
    WHERE strpos(f.digits, ${digits}) > 0
    ORDER BY exact DESC, length(f.digits), p.deleted_at NULLS FIRST, p.name, f.sku
    LIMIT ${limit} OFFSET ${(page - 1) * limit}
  `;
  const total = rows.length > 0 ? Number(rows[0]!.total) : await countSkuDigitMatches(digits, page);
  return {
    digits,
    data: rows.map((row) => ({
      productId: row.productId,
      productName: row.productName,
      brandName: row.brandName,
      kind: row.kind,
      productDeletedAt: row.productDeletedAt?.toISOString() ?? null,
      variantId: row.variantId,
      sku: row.sku,
      color: row.color,
      label: row.label,
      match: row.exact ? "EXACT" : "PARTIAL",
    })),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

// Only when a page past the end came back empty: the real total still
// belongs in the pagination.
async function countSkuDigitMatches(digits: string, page: number): Promise<number> {
  if (page === 1) return 0;
  const [row] = await prisma.$queryRaw<{ total: bigint }[]>`
    SELECT count(*) AS total FROM product_variants v
    WHERE strpos(regexp_replace(v.sku, '[^0-9]', '', 'g'), ${digits}) > 0
  `;
  return Number(row?.total ?? 0);
}

// «Dar de baja 1 unidad» (docs/INVENTARIO.md) — atomic and idempotent per
// operation key; see inventory.service.ts removeOneUnit().
export async function removeOneUnitFromVariant(
  productId: string,
  variantId: string,
  body: { operationKey: string; note?: string | null },
  actorUserId: string | null,
): Promise<RemoveOneUnitResponse> {
  await requireVariantOfProduct(productId, variantId);
  const result = await removeOneUnit({
    variantId,
    operationKey: body.operationKey,
    actorUserId,
    note: body.note ?? null,
  });
  return {
    variant: await getAdminVariant(productId, variantId),
    movement: {
      stockBefore: result.stockBefore,
      stockAfter: result.stockAfter,
      createdAt: result.createdAt.toISOString(),
    },
    replayed: result.replayed,
  };
}
