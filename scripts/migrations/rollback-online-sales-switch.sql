-- Reverse of prisma/migrations/20261128120000_online_sales_switch (ADR-0038).
-- NOT a Prisma migration and never run automatically. Rolling back the CODE
-- to a version without the switch reopens online sales (that code has no
-- pause): cut sales on the web side too before doing it (docs/DEPLOYMENT.md).
-- Drops only the two tables of the switch; no other table is touched. The
-- history is lost: export it first if it matters.
BEGIN;
DROP TABLE "online_sales_events";
DROP TABLE "online_sales_state";
COMMIT;
