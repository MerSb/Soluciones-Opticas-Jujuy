import { Prisma, type OrderStatus } from "@prisma/client";
import type { StockConflictDetails, VariantInventoryDto } from "@soluciones-opticas/shared";
import { prisma } from "../lib/prisma.js";
import { ApiError } from "../lib/api-error.js";

// Inventory (docs/INVENTARIO.md). ProductVariant.stock is the ONE stored
// figure: the units available to sell now. Everything else is computed:
//
//   reserved             = units of PENDING_PAYMENT orders that still hold
//                          their reservation
//   soldAwaitingDelivery = units of paid orders (PAID / PAID_NEEDS_REVIEW)
//                          that still hold them (not released, not delivered)
//   physical             = available + reserved + soldAwaitingDelivery
//
// An order "holds" units while stockReleasedAt IS NULL (order.service.ts
// keeps that invariant) and it was not delivered (fulfilledAt IS NULL).
// Nothing here ever writes stock except the two admin operations at the
// bottom, both single conditional statements on the variant row.

type Db = Prisma.TransactionClient | typeof prisma;

/** Statuses whose orders may hold units (when not released/delivered). */
export const HOLDING_STATUSES: readonly OrderStatus[] = [
  "PENDING_PAYMENT",
  "PAID",
  "PAID_NEEDS_REVIEW",
];

/** Orders that hold units of their variants right now. */
export const HOLDING_ORDER_WHERE = {
  status: { in: [...HOLDING_STATUSES] },
  stockReleasedAt: null,
  fulfilledAt: null,
} satisfies Prisma.OrderWhereInput;

const MAX_ORDERS_LISTED = 20;

export async function inventoryForVariants(
  variants: { id: string; stock: number }[],
  db: Db = prisma,
): Promise<Map<string, VariantInventoryDto>> {
  const result = new Map<string, VariantInventoryDto>();
  for (const variant of variants) {
    result.set(variant.id, {
      available: variant.stock,
      reserved: 0,
      soldAwaitingDelivery: 0,
      physical: variant.stock,
      orders: [],
    });
  }
  if (variants.length === 0) return result;

  const items = await db.orderItem.findMany({
    where: { variantId: { in: variants.map((v) => v.id) }, order: HOLDING_ORDER_WHERE },
    select: {
      variantId: true,
      quantity: true,
      order: {
        select: { orderNumber: true, status: true, stockReservedUntil: true, createdAt: true },
      },
    },
    orderBy: { order: { createdAt: "desc" } },
  });

  for (const item of items) {
    const entry = item.variantId ? result.get(item.variantId) : undefined;
    if (!entry) continue;
    if (item.order.status === "PENDING_PAYMENT") entry.reserved += item.quantity;
    else entry.soldAwaitingDelivery += item.quantity;
    entry.physical += item.quantity;
    const listed = entry.orders.find((o) => o.orderNumber === item.order.orderNumber);
    if (listed) listed.quantity += item.quantity;
    else if (entry.orders.length < MAX_ORDERS_LISTED) {
      entry.orders.push({
        orderNumber: item.order.orderNumber,
        status: item.order.status,
        quantity: item.quantity,
        reservedUntil:
          item.order.status === "PENDING_PAYMENT"
            ? (item.order.stockReservedUntil?.toISOString() ?? null)
            : null,
      });
    }
  }
  return result;
}

/** Units of this variant held by orders (reserved + sold not delivered). */
export async function committedUnits(variantId: string, db: Db = prisma): Promise<number> {
  const { _sum } = await db.orderItem.aggregate({
    where: { variantId, order: HOLDING_ORDER_WHERE },
    _sum: { quantity: true },
  });
  return _sum.quantity ?? 0;
}

// ---------------------------------------------------------------------------
// Admin writes

export function stockVersionConflict(current: StockConflictDetails): ApiError {
  return new ApiError(
    409,
    "STOCK_VERSION_CONFLICT",
    `El stock cambió mientras tenías la ficha abierta: ahora hay ${current.currentStock} disponible(s). Revisá el número antes de guardar de nuevo.`,
    current,
  );
}

/** Locks the variant row and checks the version the admin saw. Returns the
 * current stock for the audit trail. Must run inside a transaction. */
export async function lockStockAtVersion(
  tx: Prisma.TransactionClient,
  variantId: string,
  expectedStockVersion: number,
): Promise<{ stock: number; sku: string }> {
  const rows = await tx.$queryRaw<{ stock: number; stock_version: number; sku: string }[]>`
    SELECT stock, stock_version, sku FROM product_variants WHERE id = ${variantId}::uuid FOR UPDATE`;
  const row = rows[0];
  if (!row) throw ApiError.notFound("La variante ya no existe.");
  if (row.stock_version !== expectedStockVersion) {
    throw stockVersionConflict({ currentStock: row.stock, currentStockVersion: row.stock_version });
  }
  return { stock: row.stock, sku: row.sku };
}

export interface RemovalResult {
  variantId: string;
  stockBefore: number;
  stockAfter: number;
  createdAt: Date;
  replayed: boolean;
}

/** «Dar de baja 1 unidad»: available − 1, atomically, never below 0 and
 * never touching units held by orders (they are not in `stock`). The
 * operation key makes it idempotent: the decrement and the movement row
 * (UNIQUE operation_key) commit together or not at all, so a repeated or
 * concurrent request with the same key finds the stored movement and
 * moves nothing. */
export async function removeOneUnit(input: {
  variantId: string;
  operationKey: string;
  actorUserId: string | null;
  note?: string | null;
}): Promise<RemovalResult> {
  const replay = await findRemoval(input.operationKey, input.variantId);
  if (replay) return replay;

  try {
    return await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ stock: number; sku: string }[]>`
        UPDATE product_variants SET stock = stock - 1, updated_at = now()
        WHERE id = ${input.variantId}::uuid AND stock >= 1
        RETURNING stock, sku`;
      const row = rows[0];
      if (!row) {
        const exists = await tx.productVariant.findUnique({
          where: { id: input.variantId },
          select: { id: true },
        });
        if (!exists) throw ApiError.notFound("La variante ya no existe.");
        throw new ApiError(
          409,
          "NO_AVAILABLE_STOCK",
          "No quedan unidades disponibles para dar de baja. Las unidades reservadas o vendidas en pedidos online no se pueden dar de baja desde acá.",
        );
      }
      const movement = await tx.stockMovement.create({
        data: {
          variantId: input.variantId,
          variantSku: row.sku,
          kind: "MANUAL_REMOVAL",
          delta: -1,
          stockBefore: row.stock + 1,
          stockAfter: row.stock,
          operationKey: input.operationKey,
          actorUserId: input.actorUserId,
          note: input.note?.trim() || null,
        },
        select: { createdAt: true },
      });
      console.info(
        `[inventory] ${JSON.stringify({ op: "MANUAL_REMOVAL", variantId: input.variantId, stockAfter: row.stock })}`,
      );
      return {
        variantId: input.variantId,
        stockBefore: row.stock + 1,
        stockAfter: row.stock,
        createdAt: movement.createdAt,
        replayed: false,
      };
    });
  } catch (error) {
    // Same key committed concurrently: this transaction rolled back (its
    // decrement included) — answer with the one that won.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await findRemoval(input.operationKey, input.variantId);
      if (winner) return winner;
    }
    throw error;
  }
}

async function findRemoval(operationKey: string, variantId: string): Promise<RemovalResult | null> {
  const stored = await prisma.stockMovement.findUnique({
    where: { operationKey },
    select: { variantId: true, kind: true, stockBefore: true, stockAfter: true, createdAt: true },
  });
  if (!stored) return null;
  if (stored.kind !== "MANUAL_REMOVAL" || stored.variantId !== variantId) {
    throw new ApiError(
      409,
      "IDEMPOTENCY_KEY_REUSED",
      "Esa operación ya se usó para otra cosa. Recargá la página e intentá de nuevo.",
    );
  }
  return {
    variantId,
    stockBefore: stored.stockBefore,
    stockAfter: stored.stockAfter,
    createdAt: stored.createdAt,
    replayed: true,
  };
}
