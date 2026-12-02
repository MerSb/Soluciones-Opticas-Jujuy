import type { Prisma } from "@prisma/client";
import type { CartCheckLineDto, CartItemProblem } from "@soluciones-opticas/shared";
import { ApiError } from "../lib/api-error.js";
import { prisma } from "../lib/prisma.js";
import { COMPLETE_PRODUCT_WHERE } from "../lib/product-completeness.js";
import { PUBLIC_KIND_WHERE } from "../lib/product-kind.js";

// RF-13 — what is wrong with a cart line, said precisely (docs/CHECKOUT_CARRITO.md).
//
// The cart lives in the browser (localStorage) and keeps ids: they can
// outlive the rows they point to (a variant deleted by the admin, a product
// unpublished, a local database recreated with new ids). Before this, all
// of that reached the buyer as «La variante elegida no corresponde a este
// producto», which also hid the one case that really is an integrity
// problem: a variant that exists but belongs to another product.
//
// Read-only. Used twice:
//   - POST /api/checkout/cart-check, so the cart and the checkout can point
//     at the affected line before an order is attempted;
//   - order creation, before the line resolvers (which keep their own
//     product↔variant check, untouched) and before any reservation.

export interface CartCheckItem {
  productSlug: string;
  variantId: string;
  quantity: number;
}

type Db = Prisma.TransactionClient;

async function identityProblem(
  db: Db,
  item: CartCheckItem,
): Promise<{ problem: CartItemProblem | null; stock: number }> {
  const [product, variant] = await Promise.all([
    db.product.findFirst({
      where: {
        slug: item.productSlug,
        deletedAt: null,
        ...COMPLETE_PRODUCT_WHERE,
        ...PUBLIC_KIND_WHERE,
      },
      select: { id: true },
    }),
    db.productVariant.findUnique({
      where: { id: item.variantId },
      select: { productId: true, stock: true },
    }),
  ]);
  if (!product) return { problem: "PRODUCT_UNAVAILABLE", stock: 0 };
  if (!variant) return { problem: "VARIANT_UNAVAILABLE", stock: 0 };
  if (variant.productId !== product.id) {
    // Never a normal cart state: the web only stores pairs the catalog
    // gave it. Logged with ids only (no buyer data) so it can be traced.
    console.warn("[checkout:integrity] variant does not belong to the product", {
      productSlug: item.productSlug,
      productId: product.id,
      variantId: item.variantId,
      variantProductId: variant.productId,
    });
    return { problem: "VARIANT_PRODUCT_MISMATCH", stock: 0 };
  }
  return { problem: null, stock: variant.stock };
}

/** Every line with its problem, or null. Stock is compared against all the
 * units of a variant in the cart (two lines may share it). */
export async function checkCartItems(
  items: CartCheckItem[],
  db: Db = prisma,
): Promise<CartCheckLineDto[]> {
  const identities = await Promise.all(items.map((item) => identityProblem(db, item)));
  const wanted = new Map<string, number>();
  items.forEach((item, index) => {
    if (identities[index]!.problem === null) {
      wanted.set(item.variantId, (wanted.get(item.variantId) ?? 0) + item.quantity);
    }
  });
  return items.map((item, index) => {
    const { problem, stock } = identities[index]!;
    return {
      productSlug: item.productSlug,
      variantId: item.variantId,
      problem: problem ?? ((wanted.get(item.variantId) ?? 0) > stock ? "INSUFFICIENT_STOCK" : null),
    };
  });
}

const UNAVAILABLE_COPY: Record<"PRODUCT_UNAVAILABLE" | "VARIANT_UNAVAILABLE", string> = {
  PRODUCT_UNAVAILABLE:
    "Uno de los productos de tu carrito ya no está disponible. Revisá tu carrito para continuar con la compra.",
  VARIANT_UNAVAILABLE:
    "La variante que seleccionaste ya no está disponible. Revisá este producto en tu carrito para continuar con la compra.",
};

/** Order creation: refuses the first line that cannot be sold, naming it.
 * Stock is not checked here — the atomic reservation does it. */
export async function assertCartItemsSellable(db: Db, items: CartCheckItem[]): Promise<void> {
  for (const item of items) {
    const { problem } = await identityProblem(db, item);
    if (problem === null) continue;
    const details = { productSlug: item.productSlug, variantId: item.variantId, reason: problem };
    if (problem === "VARIANT_PRODUCT_MISMATCH") {
      throw new ApiError(
        422,
        "VARIANT_PRODUCT_MISMATCH",
        "Uno de los productos del carrito tiene datos que no coinciden con el catálogo. Quitalo y volvé a agregarlo desde el catálogo.",
        details,
      );
    }
    if (problem === "PRODUCT_UNAVAILABLE" || problem === "VARIANT_UNAVAILABLE") {
      throw new ApiError(409, "CART_ITEM_UNAVAILABLE", UNAVAILABLE_COPY[problem], details);
    }
  }
}
