# Migraciones del checkout — auditoría, ensayo, despliegue futuro y rollback

Rama `integration/checkout-mp-af3b2ce`. **Nada de esto se ejecutó en producción.** Producción
(Railway `proactive-grace`) sigue en af3b2ce, cuya última migración es `20261029001653_add_variant_color_tones`.

## 1. Migraciones nuevas respecto de producción (10)

Son 10 en total: las 7 de esta tabla, más promociones (§5), interruptor de ventas (§7) y etapas de
preparación (§8). Todas son aditivas. La base del entorno de pruebas (`api-pruebas`) tiene aplicadas
las 14 anteriores (de producción más las del 2026-11-20). Le faltan 5: `inventory_version_and_movements`,
`order_lifecycle_and_idempotency`, `promotions_engine`, `online_sales_switch` y `order_fulfillment_stages`.
El entorno de pruebas no tiene predeploy (`preDeployCommand: []`, §6.6 de
`PRUEBAS_MERCADOPAGO_AISLADO.md`): se aplican con `npm run sandbox:init -- --confirmo-base-de-pruebas`.

| Migración                                                 | Qué hace                                                                                         | Toca tablas existentes                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `20261120100000_add_arca_invoicing`                       | Tablas fiscales (ARCA, apagado)                                                                  | No                                                                        |
| `20261120110000_add_orders_payments`                      | `orders`, `order_items`, `payments`, `payment_events`, secuencia `order_number_seq`, CHECKs      | No (solo FKs nuevas que apuntan a ellas)                                  |
| `20261120110100_add_payment_provider_order`               | `payments.provider_order_id`, `checkout_url`                                                     | No                                                                        |
| `20261120110200_align_payment_events_orders`              | Columnas de `payment_events`                                                                     | No                                                                        |
| `20261120120000_checkout_billing_condition_and_item_kind` | Condición IVA / tipo de ítem en pedidos                                                          | No                                                                        |
| `20261126234805_inventory_version_and_movements`          | `product_variants.stock_version` (DEFAULT 0) + trigger, `orders.fulfilled_at`, `stock_movements` | **Sí**: una columna con default constante + trigger en `product_variants` |
| `20261127010000_order_lifecycle_and_idempotency`          | Columnas nuevas de `orders`, valor `CHARGED_BACK` en `PaymentStatus`, CHECKs                     | No                                                                        |

- Todas son **aditivas**: ningún `DROP`, `UPDATE` ni `DELETE` sobre datos existentes. El `DROP INDEX
"products_name_trgm_idx"` que Prisma propone se quitó a mano en las dos nuevas (ADR-0014).
- `ADD COLUMN … NOT NULL DEFAULT 0` en PostgreSQL ≥ 11 es solo metadatos (sin reescribir la tabla): las
  variantes existentes quedan con `stock_version = 0` y su `stock` intacto.
- El trigger `product_variants_stock_version` solo cambia `stock_version` cuando cambia `stock`.
- FKs hacia el catálogo: `order_items.variant_id`/`product_id` → `ON DELETE SET NULL` (el pedido conserva
  su copia de nombre, SKU, color y precio). La API rechaza borrar una variante con unidades retenidas.

## 2. Ensayo (2026-11-26, PostgreSQL 18 descartable, datos sintéticos)

Script: `scripts/migrations/rehearse-checkout-upgrade.sh` (rechaza cualquier base que no sea local).

| Prueba                                                                                 | Resultado                                                                              |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Instalación sobre base vacía (16 migraciones)                                          | OK                                                                                     |
| Esquema af3b2ce + seed + 300 productos / 755 variantes / 755 fotos sintéticos → migrar | OK: hash de productos, variantes, stock, fotos y usuarios **idéntico** antes y después |
| `stock_version` de todas las variantes existentes                                      | 0                                                                                      |
| Trigger, índice pg_trgm conservado, 22 CHECKs, stock negativo rechazado                | OK                                                                                     |
| Deriva esquema ↔ `schema.prisma`                                                       | Solo el índice pg_trgm no gestionado (esperado)                                        |
| **Código af3b2ce** (suite API) sobre el **esquema nuevo**                              | 623/623 (*)                                                                            |
| Código nuevo (suite API) sobre la base actualizada                                     | 1006/1006 (*)                                                                          |

(*) Con los 300 productos sintéticos cargados, 2 pruebas de cada suite fallan por **volumen** (el producto
demo esperado queda fuera de la primera página de 20 / del límite de recomendaciones), no por esquema;
sin las filas sintéticas pasan todas.

## 3. Procedimiento de despliegue futuro (requiere autorización expresa en cada paso)

Orden obligatorio, porque **volver al código anterior no revierte el esquema**:

1. Backup cifrado de producción y verificación de restauración (procedimiento existente,
   `docs/RUNBOOK_DEPLOY_ROLLBACK.md`; lo corre la dueña de las credenciales).
2. Ensayo con una copia restaurada del backup (no con sintéticos): repetir el script contra la copia.
3. **Migraciones primero** (`prisma migrate deploy` como predeploy de Railway), con la API vieja todavía
   sirviendo: es compatible (§2).
4. **API nueva** con `PAYMENTS_MODE=off`. Verificar: arranque limpio, barrido de vencimientos en logs,
   «Guardar stock» y «Dar de baja 1 unidad» en el admin.
5. **Web nueva** (el admin nuevo envía `expectedStockVersion`; la API nueva lo exige, así que API y web
   deben quedar en la misma versión — con la API nueva y la web vieja, «Guardar stock» responde 400 con un
   mensaje claro y no guarda nada).
6. Pagos reales: etapa aparte, con sus propias barreras (`PAYMENTS_MODE=live` hoy está rechazado).

## 4. Rollback

- **Solo código** (lo normal): volver API y web al deployment anterior. El esquema nuevo queda y el código
  viejo funciona con él (623/623). Consecuencias mientras corra el código viejo:
  - no hay barrido de vencimientos ni checkout: los pedidos `PENDING_PAYMENT` existentes quedan con su
    stock reservado hasta volver al código nuevo (que los vence en el primer minuto);
  - el admin viejo guarda stock sin control de versión (como hoy en producción).
- **Esquema** (solo ante un defecto de la migración, nunca como primera opción): restaurar el backup del
  paso 1 — pierde lo escrito después. Si hiciera falta quitar los objetos nuevos sin restaurar (no ensayado,
  **destruye pedidos y movimientos**), el orden sería: `DROP TRIGGER product_variants_stock_version ON
product_variants; DROP FUNCTION product_variants_bump_stock_version(); ALTER TABLE product_variants DROP
COLUMN stock_version; DROP TABLE stock_movements;` … y luego las tablas de pedidos/pagos/facturación, más
  `prisma migrate resolve --rolled-back <migración>` por cada una. No preparar esto sin una decisión explícita.
- **Migración cortada a mitad**: `prisma migrate deploy` deja la migración marcada como fallida. Como son
  aditivas, se corrige hacia adelante (arreglar el SQL, `prisma migrate resolve --rolled-back` y volver a
  desplegar) en lugar de revertir datos.

## 5. Migración de promociones (`20261127120000_promotions_engine`, ADR-0037)

Octava migración respecto de producción (af3b2ce). **No se ejecutó en producción**; solo en la base de pruebas
local (`so-checkout-af3-test`) y en bases descartables.

**Qué hace** (todo aditivo, escrito a mano a partir de `prisma migrate diff`; el `DROP INDEX
"products_name_trgm_idx"` que propone Prisma se quitó, ADR-0014):

- Enums `PromotionKind`, `PromotionStatus`, `PromotionTargetType`, `PaymentMethod`.
- Tablas nuevas: `promotions`, `promotion_groups`, `promotion_targets`, `promotion_audit_events`,
  `commercial_settings` (fila única, `id = 1`), `order_promotions`.
- `orders`: `discount_total` (default 0), `payment_method` (default `MERCADOPAGO`), `pricing_rules` (null).
  `order_items`: `discount_amount` (default 0), `bonified_quantity` (default 0), `order_promotion_id` (null, RESTRICT).
  Son columnas con default constante: solo metadatos, sin reescribir tablas.
- CHECKs nuevos (26 sentencias de prueba los ejercitan, ver abajo). `orders_grand_total_check` **no se toca**.
- **Única restricción reemplazada**: `order_items_totals_check` pasa de `line_total = unit_price * quantity` a
  `line_total = unit_price * quantity - discount_amount` (DROP + ADD en la misma transacción; con
  `discount_amount = 0` es exactamente la condición anterior, así que todas las líneas existentes la cumplen).
- Fila inicial de `commercial_settings` (reglas confirmadas por Roberto): transferencia 20 %, hasta 3 cuotas sin
  interés, **todo apagado** (`transfer_enabled = false`, `installments_enabled = false`, sin verificación).
  Nada se muestra al público hasta que alguien lo active.

**Ensayo** (PostgreSQL 18 descartable en tmpfs, 127.0.0.1, datos sintéticos; contenedores borrados al final):
`scripts/migrations/rehearse-checkout-upgrade.sh` (ahora también inserta 60 pedidos sintéticos con líneas, prueba
el rollback y las filas incoherentes).

| Prueba                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | (a) desde af3b2ce (producción)                                                                                                                                      | (b) desde a6edf52 (esquema actual) |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Migraciones aplicadas                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 9 + 8 → 17, OK                                                                                                                                                      | 16 + 1 → 17, OK                    |
| Datos antes/después (hash de 304 productos, 755 variantes, precios, stock, 755 fotos, usuarios y 60 pedidos / 60 líneas)                                                                                                                                                                                                                                                                                                                                                                | **idéntico** (también contra el estado inicial de af3b2ce)                                                                                                          | **idéntico**                       |
| Restricciones sin validar                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 0                                                                                                                                                                   | 0                                  |
| Pedidos existentes                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 60/60 con `MERCADOPAGO` y descuento 0                                                                                                                               | ídem                               |
| Sentencias incoherentes rechazadas (línea con total mal, bonificadas > cantidad, descuento > precio, descuento sin promoción, promoción inexistente, `discount_total < 0`, `BANK_TRANSFER` con promoción y al revés, tipo desconocido, descuento 0, vigencia invertida, nombre vacío, versión 0, porcentaje 0/100, monto 0, porcentaje y monto a la vez, posición repetida, 2.ª fila de ajustes, preset fuera de lista, % de transferencia 100, cuotas 0/13, borrar promoción aplicada) | 25/25 rechazadas; las coherentes se aceptan                                                                                                                         | ídem                               |
| Rollback (SQL inverso)                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | esquema **idéntico** al volcado previo; datos idénticos; se re-aplica OK                                                                                            | ídem                               |
| Rollback con un pedido con descuento                                                                                                                                                                                                                                                                                                                                                                                                                                                    | se niega (guarda) y no cambia nada                                                                                                                                  | verificado                         |
| **Código a6edf52** (`order.service.test.ts` + `checkout.test.ts`) sobre el esquema nuevo                                                                                                                                                                                                                                                                                                                                                                                                | —                                                                                                                                                                   | **91/91**                          |
| **Código af3b2ce** (suite API completa) sobre el esquema nuevo                                                                                                                                                                                                                                                                                                                                                                                                                          | 619/623 con los sintéticos (las 4 fallas son de **volumen**: el producto demo queda fuera de la primera página / del límite); **623/623** en una base solo con seed | —                                  |

Tras correr el código viejo, los pedidos siguen con `discount_total = 0` (el código viejo no sabe de descuentos, y
sus inserciones cumplen los CHECKs porque los defaults son 0).

**Rollback** (`scripts/migrations/rollback-promotions-engine.sql`, **no** es una migración de Prisma):

1. Lo normal sigue siendo volver solo el código (compatible, 91/91 arriba) o restaurar el backup previo al deploy.
2. Si hiciera falta quitar el esquema: el SQL restituye `order_items_totals_check`, borra columnas, tablas y enums, y
   elimina la fila de `_prisma_migrations` para poder re-aplicar. **Se niega a correr** si algún pedido ya tiene
   descuento, promoción o pago por transferencia (borrar esas columnas dejaría montos incorrectos). En ese caso: el
   esquema se queda y se revierte solo el código.
3. Probado solo en bases descartables; nunca en producción.

**Despliegue futuro**: igual que §3 (migraciones primero con la API anterior sirviendo, que es compatible). Un
pedido con promoción creado por el código nuevo solo puede leerse con el esquema nuevo; por eso, una vez hay
pedidos con descuento, el rollback de esquema deja de ser una opción.

**Pendiente**: reensayar con una copia restaurada del backup real (§3, paso 2) antes de cualquier despliegue.

## 6. Rollback con promociones (volver al código anterior)

El esquema de promociones es aditivo (§5): volver **solo el código** es posible mientras no haya pedidos que el
código viejo no sepa cobrar. **No se ejecutó ningún rollback**; esto es el procedimiento a seguir.

**Condiciones que lo impiden** (cualquiera, sobre pedidos `PENDING_PAYMENT`):

- `discount_total > 0`: el código viejo arma los ítems de Mercado Pago con `unit_price * quantity` de cada línea
  y no resta `discount_amount`; la preferencia sumaría más que `grand_total` y el cobro no coincidiría con el
  pedido (o se rechazaría el pago).
- `payment_method = 'BANK_TRANSFER'`: el código viejo no conoce la transferencia; trataría el pedido como de
  Mercado Pago (podría iniciar un pago por MP, o vencerlo sin la regla de reserva de transferencia).

Los pedidos ya `PAID` / `CANCELLED` / `EXPIRED` no bloquean: sus montos quedan guardados y el esquema se queda.

**Detectarlos (solo lectura):** `psql "$DATABASE_URL" -f scripts/migrations/check-rollback-safety.sql`
(`scripts/migrations/check-rollback-safety.sql`; corre en una transacción `READ ONLY` que termina en `ROLLBACK`).
La primera fila con `blocking = true` impide el rollback; el segundo resultado lista esos pedidos (sin datos de
clientes).

**Cortar compras nuevas con lo que existe hoy** (revisado en `lib/env.ts`, `order.service.ts`, `payment-event.service.ts`):

- **Interruptor de pedidos nuevos (RF-18, ADR-0038, §7):** `ONLINE_ORDERS=off` (entorno, por defecto) o la pausa
  del administrador (`PUT /api/admin/online-sales`) hacen que `POST /api/checkout/orders` y
  `POST /api/orders/:n/payment` respondan `503 ONLINE_ORDERS_PAUSED`, sin afectar webhook, conciliación,
  vencimientos, `quote`, `cart-check`, consulta ni cancelación de pedidos.
- **`PAYMENTS_MODE=off` NO sirve para esto y es riesgoso:** el pedido igual se crea y reserva stock, pero no se
  puede iniciar el pago (503) y el webhook responde 503 (`payment-event.service.ts`), por lo que un pago ya
  aprobado no se registraría hasta volver a encenderlo.
- **Importante:** el código anterior a RF-18 **no tiene** el interruptor. Si se vuelve a él, las ventas se
  reabren: cortar antes del lado de la web (retirar el botón de checkout con un despliegue de la web o una
  página de mantenimiento) sin tocar la API de pagos ni los webhooks.

**Preservar pagos y reservas existentes:**

- No expirar ni cancelar pedidos a mano ni con SQL; dejar correr el barrido de vencimientos (respeta los pagos en
  proceso de Mercado Pago: `PROCESSING_PAYMENT_HOLD_HOURS`).
- Mantener el webhook y `PAYMENTS_MODE` como están; no rotar el secreto del webhook durante la ventana.
- Esperar a que los pedidos bloqueantes pasen a `PAID`, `EXPIRED` o `CANCELLED` por su camino normal (la reserva
  de transferencia dura `TRANSFER_RESERVATION_MINUTES`, 1440 por defecto; una acreditación se registra con el
  botón del admin como siempre) y volver a correr el chequeo hasta que dé 0.
- No ejecutar `rollback-promotions-engine.sql` con pedidos con descuento/transferencia: se niega (§5) y el
  esquema debe quedar.

**Alternativas hacia adelante** (preferibles si ya hay ventas con descuento):

- Desactivar las promociones desde el panel (no afecta pedidos ya creados: guardan su propio snapshot).
- Corregir el defecto en el código nuevo y desplegar de nuevo, en lugar de volver al viejo.
- Apagar solo lo afectado: `BANK_TRANSFER_MODE=off` quita la transferencia a pedidos nuevos; las promociones se
  pausan sin borrarlas.
- Si el código viejo es inevitable: esperar a que el chequeo dé 0 con compras cortadas por el mecanismo del
  punto anterior; si no hay otra salida, tratar cada pedido bloqueante a mano con Roberto (cobrar/ cancelar por
  el circuito normal), nunca por UPDATE directo.

## 7. Migración del interruptor de ventas (`20261128120000_online_sales_switch`, ADR-0038)

Novena migración respecto de producción (af3b2ce). **No se ejecutó en producción**; solo en bases descartables
locales (`so_rf18_dev` en `so-checkout-af3-test`, y la base de pruebas).

**Contenido (solo aditivo, ninguna tabla existente se toca):** `online_sales_state` (una fila: `id = 1`,
`paused`, `reason_code`, `note ≤ 200`, `version ≥ 1`, `updated_by_id`, `updated_at`) y `online_sales_events`
(historial append-only: `actor_user_id`, `action` PAUSE|RESUME, `reason_code`, `note`, `version_after`,
`created_at`), con CHECK de fila única, versión, acción y motivos, FK a `users` `ON DELETE SET NULL`, e
`INSERT (1, false)`. Generada con la base descartable y verificada con `prisma migrate diff` (única diferencia:
el índice trigram de productos, preexistente y ajeno a esta migración; la migración no lo toca).

**Ensayo (2026-11-28, PostgreSQL 18 descartable):** aplicar desde cero con `prisma migrate deploy` (18
migraciones); las restricciones rechazan `id = 2`, `version = 0`, motivo inválido, acción inválida, segunda
fila y nota de 201 caracteres; el rollback deja el esquema idéntico al de las 17 migraciones anteriores
(`pg_dump -s`, única diferencia: la tabla `_prisma_migrations` de Prisma); volver a aplicar funciona.

**Despliegue futuro:** como §3 (migración primero, con la API anterior sirviendo: no la usa). El código nuevo
arranca con `ONLINE_ORDERS=off` por defecto: **no vende hasta fijar `ONLINE_ORDERS=on`** en el entorno
(checklist en `docs/DEPLOYMENT.md`). Con la migración aplicada y `ONLINE_ORDERS=on` la fila nace abierta.

**Rollback del esquema** (`scripts/migrations/rollback-online-sales-switch.sql`, no es migración de Prisma ni se
ejecuta solo): borra las dos tablas (se pierde el historial: exportarlo antes si importa). Luego
`prisma migrate resolve --rolled-back 20261128120000_online_sales_switch`. Primero volver el código (el código
viejo no usa estas tablas, así que el orden seguro es código y después esquema); recordar que el código viejo
**no tiene la pausa**.

**Recuperación si falta la fila `id = 1` de `online_sales_state`** (por ejemplo, borrada a mano o tabla
recreada sin el `INSERT` de la migración). La ausencia es **fail-closed**: el checkout y `/payment` la leen como
pausa de administración (`ADMIN_PAUSED`, 503), así que **no se vende** hasta repararla; no hay riesgo de vender
de más. Desde el admin no se puede reanudar (el `PUT` responde 404 «No se encontró el estado de las compras
online»), por eso se repone la fila **pausada** y recién después se reanuda desde la tarjeta «Ventas online»:

```sql
-- 1) Verificar (debe devolver 0 filas):
SELECT * FROM online_sales_state;
-- 2) Reponer la fila, PAUSADA por seguridad (version = 1, sin motivo ni autor):
INSERT INTO online_sales_state (id, paused, version) VALUES (1, true, 1);
```

3. Entrar al admin → «Ventas online»: debe figurar pausada; revisar el entorno (`ONLINE_ORDERS=on`) y reanudar
   desde ahí, que además deja el evento `RESUME` en el historial.
4. Comprobar con un pedido de prueba (o `GET /api/admin/online-sales`) que el estado quedó abierto.

No insertar la fila con `paused = false` directamente: la reanudación debe pasar por el admin para que quede
registrada.

## 8. Migración de etapas de preparación y auditoría (`20261129000100_order_fulfillment_stages`, RF-20)

Décima migración respecto de producción (af3b2ce). **No se ejecutó en producción**; solo en bases descartables locales.

**Contenido (solo aditivo):** enum `FulfillmentStage` (`NOT_STARTED`, `PREPARING`, `READY`); en `orders`, `fulfillment_stage`
(`NOT NULL DEFAULT 'NOT_STARTED'`, solo metadatos en PostgreSQL ≥ 11), `preparing_at` y `ready_at` (nulables); tabla `order_admin_events`
(`id`, `order_id` FK `ON DELETE CASCADE`, `kind`, `actor_user_id` FK `users` `ON DELETE SET NULL`, `created_at`, `details jsonb`, índice
`(order_id, created_at)`). CHECKs: `ready_at IS NULL OR fulfillment_stage='READY'`, `preparing_at IS NULL OR fulfillment_stage IN
('PREPARING','READY')` y `kind` ∈ los ocho tipos. Ningún `UPDATE`/`DELETE`; el `DROP INDEX "products_name_trgm_idx"` que Prisma propone
(ADR-0014) no está en la migración (`prisma migrate diff` contra la base migrada: esa es la única diferencia).

**Ensayo (2026-11-28, PostgreSQL 18 descartable `so_rf20_rb`):** aplicar desde cero las 19 migraciones; los CHECKs rechazan un `kind`
desconocido; el rollback deja el esquema idéntico al de las 18 migraciones anteriores (`pg_dump -s` con el `pg_dump` del propio
contenedor; única diferencia: el token aleatorio `\restrict` de `pg_dump`); volver a aplicar funciona.

**Despliegue futuro:** como §3 (migración primero, con la API anterior sirviendo: no usa estos objetos). Los pedidos ya pagados quedan en
`NOT_STARTED`, sin historial.

**Rollback del esquema** (`scripts/migrations/rollback-order-fulfillment-stages.sql`, no es migración de Prisma ni se ejecuta solo): borra
`order_admin_events` (se pierde el historial de acciones: exportarlo antes si importa), los CHECKs, las tres columnas y el tipo. Pedidos,
pagos, stock y `fulfilled_at` no se tocan. Primero volver el código (el anterior no usa estos objetos) y después el esquema; luego
`prisma migrate resolve --rolled-back 20261129000100_order_fulfillment_stages`. El código anterior no tiene etapas ni historial.
