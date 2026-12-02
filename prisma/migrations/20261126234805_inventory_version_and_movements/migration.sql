-- Inventory safety (docs/INVENTARIO.md). Additive only: one column with a
-- constant default (metadata-only on PostgreSQL >= 11, no table rewrite, every
-- existing variant starts at version 0 with its stock untouched), one new
-- table, one trigger. Prisma proposed DROP INDEX "products_name_trgm_idx"
-- (unmanaged pg_trgm index): removed by hand, as always (ADR-0014).

-- CreateEnum
CREATE TYPE "StockMovementKind" AS ENUM ('MANUAL_SET', 'MANUAL_REMOVAL', 'ORDER_RETURN');

-- AlterTable
ALTER TABLE "product_variants" ADD COLUMN     "stock_version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "fulfilled_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "stock_movements" (
    "id" UUID NOT NULL,
    "variant_id" UUID,
    "variant_sku" TEXT NOT NULL,
    "kind" "StockMovementKind" NOT NULL,
    "delta" INTEGER NOT NULL,
    "stock_before" INTEGER NOT NULL,
    "stock_after" INTEGER NOT NULL,
    "operation_key" TEXT,
    "actor_user_id" UUID,
    "order_id" UUID,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stock_movements_operation_key_key" ON "stock_movements"("operation_key");

-- CreateIndex
CREATE INDEX "stock_movements_variant_id_created_at_idx" ON "stock_movements"("variant_id", "created_at");

-- CreateIndex
CREATE INDEX "stock_movements_order_id_idx" ON "stock_movements"("order_id");

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Hand-written (ADR-0014): Prisma has no CHECK or trigger syntax.
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_stock_version_nonneg" CHECK ("stock_version" >= 0);
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_math" CHECK ("stock_after" = "stock_before" + "delta" AND "stock_before" >= 0 AND "stock_after" >= 0);
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_removal_is_one" CHECK ("kind" <> 'MANUAL_REMOVAL' OR "delta" = -1);
ALTER TABLE "orders" ADD CONSTRAINT "orders_fulfilled_only_paid" CHECK ("fulfilled_at" IS NULL OR "status" IN ('PAID', 'PAID_NEEDS_REVIEW', 'CANCELLED'));
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_return_positive" CHECK ("kind" <> 'ORDER_RETURN' OR ("delta" > 0 AND "order_id" IS NOT NULL));

-- stock_version moves with stock, whoever writes it. A BEFORE trigger, so the
-- new version is part of the same row write (and of RETURNING): an UPDATE
-- that leaves stock as it was keeps the version.
CREATE FUNCTION "product_variants_bump_stock_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."stock" IS DISTINCT FROM OLD."stock" THEN
    NEW."stock_version" := OLD."stock_version" + 1;
  ELSE
    NEW."stock_version" := OLD."stock_version";
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "product_variants_stock_version"
BEFORE UPDATE ON "product_variants"
FOR EACH ROW EXECUTE FUNCTION "product_variants_bump_stock_version"();
