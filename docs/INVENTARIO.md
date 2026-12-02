# Inventario — política, invariantes y operaciones del administrador

Fase 1 de la finalización de Mercado Pago (rama `integration/checkout-mp-af3b2ce`). Complementa
[ADR-0025](adr/0025-order-domain-and-stock-reservation.md) y [PAYMENTS.md](PAYMENTS.md).

## 1. Una sola cifra guardada por variante

- El inventario es **por `ProductVariant`** (SKU + color + fotos). Nunca se agrupa por código de modelo:
  las «variantes del mismo modelo» sugeridas por SKU (`docs/MODELOS_POR_SKU.md`) son solo una ayuda
  visual y cada una conserva su propio stock.
- `ProductVariant.stock` = **unidades disponibles para vender ahora**. Es la única cifra guardada.
- El checkout **ya descuenta** `stock` al crear el pedido (reserva). No existe un segundo descuento: el
  pago aprobado _consolida_ la reserva, no vuelve a restar.

## 2. Cifras calculadas (no guardadas)

Un pedido **retiene unidades** mientras `status ∈ {PENDING_PAYMENT, PAID, PAID_NEEDS_REVIEW}`,
`stock_released_at IS NULL` y `fulfilled_at IS NULL` (`HOLDING_ORDER_WHERE`,
`apps/api/src/services/inventory.service.ts`).

| Cifra                           | Cálculo                                                         |
| ------------------------------- | --------------------------------------------------------------- |
| **Disponibles**                 | `product_variants.stock`                                        |
| **Reservadas (esperando pago)** | Σ cantidades de pedidos `PENDING_PAYMENT` que retienen unidades |
| **Vendidas sin entregar**       | Σ cantidades de pedidos `PAID`/`PAID_NEEDS_REVIEW` que retienen |
| **Físicas en el local**         | Disponibles + Reservadas + Vendidas sin entregar                |

Definición operativa de «físicas»: las unidades que deberían estar en el local. Un pedido entregado
(`fulfilled_at`) deja de contarse: las unidades salieron.

## 3. Invariantes

1. `stock >= 0` (CHECK desde la primera migración). Ninguna operación lo vuelve negativo: todas son
   un `UPDATE … WHERE stock >= n` condicional cuyo conteo de filas decide.
2. `stock_released_at IS NOT NULL` ⇔ el pedido ya no retiene unidades (las devolvió). Se libera **una
   sola vez**: la transición de estado condicional es el «reclamo».
3. Las unidades retenidas por pedidos **no** están en `stock`: ni «Guardar stock» ni «Dar de baja 1
   unidad» pueden tocarlas.
4. `stock_version` cambia **siempre que cambia `stock`, y solo entonces**. Lo garantiza el trigger
   `product_variants_stock_version` (BEFORE UPDATE), sea quien sea el que escriba: admin, checkout,
   vencimiento, SQL manual. La aplicación no puede fijarlo a mano.
5. Una variante con unidades retenidas por pedidos **no se puede eliminar** (409 `VARIANT_HAS_ORDERS`,
   antes de tocar sus fotos).

## 4. «Guardar stock» (edición manual con concurrencia optimista)

- Semántica: el número que se edita es **Disponibles para vender**. La tarjeta muestra al lado las
  reservadas, las vendidas sin entregar y las físicas. Si Roberto cuenta unidades en el local, el
  número a escribir es _físicas contadas − reservadas − vendidas sin entregar_.
- `PATCH /api/admin/products/:id/variants/:variantId` con `stock` **exige** `expectedStockVersion`
  (la versión que mostraba la ficha). La API bloquea la fila (`FOR UPDATE`), compara la versión y
  escribe en la misma transacción.
- Si la versión cambió: **409 `STOCK_VERSION_CONFLICT`** con `details: { currentStock,
currentStockVersion }`; no se guarda nada (tampoco los demás campos del mismo pedido). La pantalla
  muestra «Ahora hay N disponible(s). Tu número (X) no se guardó», ofrece «Usar el actual» y permite
  reintentar sobre la versión ya mostrada.
- Cada cambio real queda en `stock_movements` (`MANUAL_SET`, antes/después, quién).
- En accesorios, el stock salió del formulario «Presentación / Precio propio»: se guarda solo desde
  su panel, nunca como efecto lateral de corregir otro dato.

## 5. «Dar de baja 1 unidad»

- `POST /api/admin/products/:id/variants/:variantId/stock/removals` `{ operationKey: uuid, note? }`.
- Confirmación con foto principal, SKU, color y «Disponibles: N → N−1»; motivo opcional.
- Atómica: `UPDATE … SET stock = stock − 1 WHERE stock >= 1 RETURNING` + fila `MANUAL_REMOVAL` con
  `operation_key UNIQUE`, en la misma transacción. Sin disponibles → 409 `NO_AVAILABLE_STOCK` (las
  reservadas no se descuentan).
- Idempotente: la pantalla genera una clave por baja confirmada y la reutiliza en los reintentos. La
  misma clave otra vez → 200 `replayed: true`, sin mover stock; con otra variante → 409
  `IDEMPOTENCY_KEY_REUSED`. Dos envíos simultáneos con la misma clave: uno gana, el otro choca con la
  clave única, su transacción (descuento incluido) se revierte y responde con el ganador.

## 6. Compras simultáneas y venta presencial

- Dos compradores por la última unidad: ambos ejecutan el mismo `UPDATE` condicional sobre la fila de
  la variante; PostgreSQL los serializa y solo uno ve `stock >= 1` (el otro recibe `OUT_OF_STOCK`).
- Venta presencial («Dar de baja») contra compra online: misma fila, misma condición → exactamente uno.
- Probado contra PostgreSQL real (`apps/api/test/admin/inventory.test.ts`, 5 corridas de cada carrera;
  `test/services/order.service.test.ts` para checkout contra checkout).

## 7. Auditoría

`stock_movements`: `MANUAL_SET`, `MANUAL_REMOVAL`, `ORDER_RETURN` (devolución física de un pedido
entregado, Fase 2). Las reservas de pedidos no se copian ahí: el pedido es su propio registro. La
tabla es un historial, nunca una segunda fuente de verdad.

## 8. Pendiente

- El stock de variedades de cristal (`LensOption.stock`) se edita en el admin sin control de versión.
  La venta online de cristales sigue apagada (`ONLINE_LENS_SALES=off`); antes de encenderla, aplicar
  el mismo mecanismo.
- No hay pantalla de historial de movimientos todavía (los datos existen).

## Etapas de preparación (RF-20)

`orders.fulfillment_stage` (`NOT_STARTED`, `PREPARING`, `READY`) **no** participa del inventario: no cambia `stock`, `stock_version`,
movimientos ni `HOLDING_ORDER_WHERE`. Lo único que saca las unidades del local sigue siendo `fulfilled_at` («Marcar entregado»,
válido desde cualquier etapa). Detalle en [PEDIDOS_Y_PAGOS.md](PEDIDOS_Y_PAGOS.md) y [ESTADOS_DE_PAGO.md](ESTADOS_DE_PAGO.md).
