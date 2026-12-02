-- Reverse of prisma/migrations/20261127120000_promotions_engine (ADR-0037).
-- NOT a Prisma migration (it lives outside prisma/migrations on purpose) and
-- never run automatically. Rehearsed only on disposable local databases by
-- scripts/migrations/rehearse-checkout-upgrade.sh. Restoring the backup
-- taken before the deploy remains the first choice (docs/MIGRACIONES_CHECKOUT.md §5).
--
-- Refuses to run if any order already carries a discount: dropping the
-- discount columns would silently turn those orders into wrong amounts.
-- In that case keep the schema and roll back the code only.
BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM order_items WHERE discount_amount <> 0 OR order_promotion_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM orders WHERE discount_total <> 0 OR payment_method <> 'MERCADOPAGO')
     OR EXISTS (SELECT 1 FROM order_promotions) THEN
    RAISE EXCEPTION 'Orders with promotions or transfer payment exist: refusing to drop their data';
  END IF;
END $$;

-- The previous rule again (identical to 20261120110000_add_orders_payments).
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_totals_check";
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_totals_check"
  CHECK ("unit_price" = "frame_price" + "lens_price" AND "line_total" = "unit_price" * "quantity");

ALTER TABLE "order_items" DROP CONSTRAINT "order_items_discount_check";
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_bonified_check";
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_discount_promotion_check";
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_order_promotion_id_fkey";
DROP INDEX "order_items_order_promotion_id_idx";
ALTER TABLE "order_items" DROP COLUMN "bonified_quantity", DROP COLUMN "discount_amount", DROP COLUMN "order_promotion_id";

ALTER TABLE "orders" DROP CONSTRAINT "orders_discount_total_check";
ALTER TABLE "orders" DROP COLUMN "discount_total", DROP COLUMN "payment_method", DROP COLUMN "pricing_rules";

DROP TABLE "order_promotions";
DROP TABLE "promotion_audit_events";
DROP TABLE "promotion_targets";
DROP TABLE "promotion_groups";
DROP TABLE "promotions";
DROP TABLE "commercial_settings";

DROP TYPE "PaymentMethod";
DROP TYPE "PromotionTargetType";
DROP TYPE "PromotionStatus";
DROP TYPE "PromotionKind";

-- So that `prisma migrate deploy` can apply the migration again later.
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261127120000_promotions_engine';

COMMIT;
