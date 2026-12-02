# Pedidos, reservas y pagos — estados, transiciones y políticas

Finalización de la integración de Mercado Pago (rama `integration/checkout-mp-af3b2ce`). Complementa
[ADR-0025](adr/0025-order-domain-and-stock-reservation.md), [ADR-0026](adr/0026-mercado-pago-checkout-pro-orders-api.md),
[ADR-0027](adr/0027-mercado-pago-webhook-reconciliation.md), [PAYMENTS.md](PAYMENTS.md) e
[INVENTARIO.md](INVENTARIO.md).

## 1. Tres estados distintos, nunca mezclados

| Qué                   | Dónde vive                                  | Valores                                                                    |
| --------------------- | ------------------------------------------- | -------------------------------------------------------------------------- |
| **Estado del pedido** | `orders.status`                             | `PENDING_PAYMENT`, `PAID`, `PAID_NEEDS_REVIEW`, `CANCELLED`, `EXPIRED`     |
| **Estado del pago**   | `payments.status` (un registro por intento) | `PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`, `REFUNDED`, `CHARGED_BACK` |
| **Estado de reserva** | Derivado (`reservationStatusOf`)            | `HELD`, `SOLD`, `DELIVERED`, `RELEASED`, `RETURNED`                        |

Estado de reserva (derivado de `status`, `stock_released_at`, `fulfilled_at`, `stock_returned_at`):

- `HELD`: pendiente de pago, unidades reservadas.
- `SOLD`: pagado (o en revisión) y las unidades siguen en el local.
- `DELIVERED`: entregado (`fulfilled_at`).
- `RELEASED`: unidades devueltas a disponibles (vencido, cancelado, cerrado en revisión).
- `RETURNED`: entregado y luego devuelto físicamente y repuesto a la venta.

### Equivalencias con lo pedido (sin estados redundantes)

| Situación                    | Representación                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| Pendiente de pago            | pedido `PENDING_PAYMENT`, reserva `HELD`                                                               |
| Pago aprobado                | pago `APPROVED`, pedido `PAID`, reserva `SOLD`                                                         |
| Intento rechazado            | pago `REJECTED`; el pedido sigue `PENDING_PAYMENT` (puede reintentar)                                  |
| Intento cancelado            | pago `CANCELLED`; el pedido sigue `PENDING_PAYMENT`                                                    |
| Reserva vencida              | pedido `EXPIRED`, reserva `RELEASED`                                                                   |
| Pedido cancelado             | pedido `CANCELLED` + `cancel_reason` (`BUYER`, `ADMIN`, `REVIEW_CLOSED`)                               |
| Pago aprobado fuera de plazo | `PAID` si se recuperó el stock; si no `PAID_NEEDS_REVIEW` / `LATE_PAYMENT_NO_STOCK`                    |
| Pago que requiere revisión   | `PAID_NEEDS_REVIEW` + `review_reason`                                                                  |
| Reembolso                    | pago `REFUNDED`; pedido `PAID_NEEDS_REVIEW` con motivo de revisión `REFUNDED` (o `PARTIALLY_REFUNDED`) |
| Contracargo                  | pago `CHARGED_BACK`; pedido `PAID_NEEDS_REVIEW` con motivo de revisión `CHARGED_BACK`                  |

`REFUNDED` y `CHARGED_BACK` son estados **del pago** y **motivos de revisión**; nunca son valores de `orders.status`.

Un cuarto eje, **la preparación en el local** (RF-20), vive aparte en `orders.fulfillment_stage`
(`NOT_STARTED` → `PREPARING` → `READY`; «entregado» sigue siendo `fulfilled_at`). Solo existe para pedidos `PAID`, nunca
cambia el estado del pedido, los pagos ni el stock, y se muestra únicamente mientras el pedido está `PAID` (o entregado).
Matriz completa y cómo reproducir cada caso en la demo: [ESTADOS_DE_PAGO.md](ESTADOS_DE_PAGO.md).

Motivos de revisión (`orders.review_reason`, se conservan como historial):
`LATE_PAYMENT_NO_STOCK`, `PAID_AFTER_CANCEL`, `DUPLICATE_PAYMENT`, `AMOUNT_MISMATCH`, `CURRENCY_MISMATCH`,
`REFERENCE_MISMATCH`, `REFUNDED`, `PARTIALLY_REFUNDED`, `CHARGED_BACK`.

## 2. Transiciones del pedido

```
              createOrder (reserva stock, una vez por clave idempotente)
                         │
                         ▼
                 ┌─ PENDING_PAYMENT ──────────────┐
  webhook aprobado│        │ vence (barrido)       │ cancelar (comprador/admin)
                 ▼        ▼                        ▼
               PAID     EXPIRED ──aprobado tardío─► PAID (re-toma stock) │ PAID_NEEDS_REVIEW
                 │                                  CANCELLED ─aprobado─► PAID_NEEDS_REVIEW
                 │ reembolso/contracargo/duplicado
                 ▼
          PAID_NEEDS_REVIEW ──KEEP──► PAID          (re-toma stock si hace falta; no si se devolvió el dinero)
                          └──CLOSE──► CANCELLED     (libera unidades retenidas, una vez)
  PAID ── «Marcar en preparación» / «Marcar listo» ──► fulfillment_stage (solo hacia adelante; no toca pagos ni stock)
  PAID ── «Marcar entregado» ──► fulfilled_at (las unidades salen del local; válido desde cualquier etapa)
  entregado ── «Registrar devolución física» ──► stock_returned_at (+stock, una vez)
```

Reglas:

- Toda transición es un `UPDATE` condicional sobre el estado esperado (o un `SELECT … FOR UPDATE` de la
  fila del pedido): con llamadas simultáneas, una sola gana; las demás no hacen nada.
- Orden de bloqueo: fila del pedido → variantes por id → variedades de cristal por id (sin deadlocks).
  Insertar un evento en `order_admin_events` toma además un `FOR KEY SHARE` sobre la fila del usuario
  que actúa (clave foránea): ninguna transacción de pedidos bloquea `users` en sentido contrario, así que
  no agrega riesgo de deadlock; mantenerlo así.
- Un pago aprobado **consolida** la reserva: nunca vuelve a descontar.
- No hay endpoint para «marcar pagado»: solo el webhook verificado aprueba un pago de Mercado Pago.
- La facturación (ARCA, apagada) solo se dispara en `PAID` por el camino normal; un pedido resuelto
  con KEEP no factura solo.

### Etapas de preparación y auditoría (RF-20)

- `POST /api/admin/orders/:n/fulfillment-stage { stage: "PREPARING" | "READY" }` (ADMIN). En una sola transacción: reclamo
  condicional `UPDATE … WHERE status='PAID' AND fulfilled_at IS NULL AND stock_released_at IS NULL AND fulfillment_stage IN (orígenes)`
  y, solo si ganó, la fila de auditoría. Si no cambió ninguna fila se relee: ya en el destino con las guardas vigentes → `200` sin
  evento (reintento o carrera perdida); si no → `409 ORDER_STAGE_NOT_ALLOWED`. Saltar a `READY` deja `preparing_at` vacío.
- `PAID_NEEDS_REVIEW`, `CANCELLED`, `EXPIRED`, `PENDING_PAYMENT` y los entregados no avanzan. Un pedido reembolsado en `PREPARING`
  o `READY` que se cierra (CLOSE) queda `CANCELLED` sin mostrar etapa; si se mantiene (KEEP, p. ej. `LATE_PAYMENT_NO_STOCK`)
  vuelve a `PAID` conservando la etapa guardada y puede seguir avanzando.
- «Listo» se presenta como «Listo para retirar» (PICKUP) o «Listo para despachar» (DELIVERY).
- **Auditoría** (`order_admin_events`, solo se agrega): `TRANSFER_CONFIRMED`, `FULFILLMENT_PREPARING`, `FULFILLMENT_READY`, `FULFILLED`,
  `ADMIN_CANCELLED` (no la cancelación del comprador), `REVIEW_KEPT`, `REVIEW_CLOSED`, `RETURN_REGISTERED`. Cada fila se escribe
  en la misma transacción que su transición: un `409` o un reintento idempotente no dejan nada. En «Registrar acreditación» solo la
  rama que crea el `Payment` escribe el evento (el reintento de una acreditación tardía no). `details` nunca lleva datos del
  comprador. Si la cuenta del admin se borra, el actor queda en `null` y la fila se conserva.

## 3. Idempotencia de la creación de pedidos

- `POST /api/checkout/orders` exige el header **`Idempotency-Key`** (UUID). Sin clave → 400.
- La clave se guarda en `orders.idempotency_key` (UNIQUE) junto a una **huella**
  (`SHA-256` de: operación + comprador — id de cuenta o «guest» — + cuerpo validado con claves ordenadas).
- Misma clave + misma huella → **200** con el mismo pedido (sin reservar otra vez). Misma clave con otros
  datos u otro comprador → **409 `IDEMPOTENCY_KEY_REUSED`**.
- Dos pedidos simultáneos con la misma clave: el perdedor choca con el índice único, su transacción
  (reserva incluida) se revierte y responde con el ganador.
- **Token de invitado en el reintento**: se deriva de la clave (`HMAC-SHA256` con un secreto del servidor),
  así un reintento cuya primera respuesta se perdió recibe el mismo token sin guardarlo en claro.
  Conocer la clave equivale a conocer el token: ambos son secretos aleatorios del navegador que viajan
  en headers/cuerpo, nunca en URLs ni logs.
- El navegador (`apps/web/src/lib/checkout-idempotency.ts`) usa una clave por «pedido que se quiere
  hacer»: la misma mientras carrito y formulario no cambien (doble clic, timeout, recarga), una nueva si
  cambian. En `sessionStorage` guarda solo la clave y un hash corto, nunca datos personales.
- Los pagos ya eran idempotentes: cada intento persiste su `X-Idempotency-Key` antes de llamar a Mercado
  Pago y la reutiliza en reintentos (ADR-0026).

## 4. Vencimiento de reservas

- Duración: `PAYMENT_STOCK_RESERVATION_MINUTES = 30` (`lib/order-policy.ts`).
- **Barrido programado** (`lib/reservation-expiry-scheduler.ts`), arrancado por `server.ts`: cada 60 s
  (primer barrido 5–10 s después del arranque, con jitter), lotes de 100, hasta 20 lotes por barrido.
  - Idempotente y seguro con varias instancias: cada liberación es un reclamo condicional de la fila.
  - Seguro ante reinicios: todo el estado está en PostgreSQL; un barrido cortado deja cada pedido o
    vencido por completo o intacto.
  - Sin solapamiento dentro de un proceso; independiente de `PAYMENTS_MODE`.
  - Logs: `[orders:expiry] {"expired":N,"durationMs":…}` y fallos — solo conteos.
- Además se mantiene el barrido oportunista al crear pedidos y el vencimiento al leer un pedido.
- **Pago en proceso**: si Mercado Pago informa el intento como `processing`/`in_review`, la reserva no
  vence en su plazo normal, hasta `PROCESSING_PAYMENT_HOLD_HOURS = 48` h después. Después vence igual.
- **Carrera vencimiento ↔ aprobación**: ambos son condicionales sobre la misma fila. Si gana la
  aprobación, el pedido queda `PAID` con su reserva; si gana el vencimiento, la aprobación tardía intenta
  re-tomar todo el stock de forma atómica → `PAID`, o `PAID_NEEDS_REVIEW` sin tocar stock. Nunca stock
  negativo, nunca doble conteo (probado ×3 contra PostgreSQL).

## 5. Cancelaciones y devoluciones

- **Cancelar pedido pendiente**: comprador (`POST /api/orders/:n/cancel`, token o dueño) o admin
  (`POST /api/admin/orders/:n/cancel`). Libera la reserva **una vez** (bloqueo de la fila + estado).
  Rechazado (409 `PAYMENT_IN_PROGRESS`) si hay un pago aprobado o en proceso. Los intentos abiertos pasan a
  `CANCELLED` localmente; un pago que igual llegue después → `PAID_NEEDS_REVIEW` / `PAID_AFTER_CANCEL`.
  - Pendiente: cancelar también la orden remota en Mercado Pago (`POST /v1/orders/{id}/cancel` figura en
    la referencia pero no se verificó en sandbox). Hoy el link de pago caduca igual al vencer la reserva
    (`expiration_time`).
- **Dinero y mercadería se separan**:
  - Un reembolso o contracargo **nunca** devuelve stock automáticamente: marca el pago y manda el pedido
    a revisión.
  - Pedido **no entregado** con dinero devuelto → Roberto elige **CLOSE**: las unidades retenidas vuelven a
    disponibles una vez.
  - Pedido **entregado** → CLOSE no toca stock. Si la mercadería vuelve físicamente: **«Registrar devolución
    física»** (una vez; movimiento `ORDER_RETURN`).
- Esta API **no ejecuta reembolsos**: se hacen desde el panel de Mercado Pago. El webhook informa el
  resultado.

### Casos que requieren decisión manual de Roberto

| Motivo                                            | Qué revisar / hacer                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------- |
| `LATE_PAYMENT_NO_STOCK`                           | Conseguir la unidad (KEEP re-toma stock) o reembolsar en MP y CLOSE |
| `PAID_AFTER_CANCEL`                               | Igual que el anterior                                               |
| `DUPLICATE_PAYMENT`                               | Reembolsar el pago duplicado en MP y KEEP                           |
| `AMOUNT_/CURRENCY_MISMATCH`, `REFERENCE_MISMATCH` | Verificar en MP; reembolsar y CLOSE, o contactar al comprador       |
| `REFUNDED`, `CHARGED_BACK`                        | CLOSE; si estaba entregado y vuelve, registrar devolución física    |
| `PARTIALLY_REFUNDED`                              | Acordar con el comprador; KEEP o CLOSE                              |

## 6. Descuentos y transferencia bancaria (RF-14, ADR-0037)

- El pedido congela el precio regular por unidad (`unit_price`), el descuento por línea (`discount_amount`, `bonified_quantity`),
  el medio de pago, el total descontado y los beneficios aplicados (`order_promotions`). `line_total = unit_price × quantity −
discount_amount`; `grand_total` ya es neto. Todas las unidades se reservan, también las bonificadas del 2x1.
- Un pedido con `payment_method = BANK_TRANSFER` nace `PENDING_PAYMENT` con reserva de `TRANSFER_RESERVATION_MINUTES`; no tiene
  intento de Mercado Pago (`POST /api/orders/:n/payment` → `409 PAYMENT_METHOD_IS_TRANSFER`).
- «Registrar acreditación» (`POST /api/admin/orders/:n/confirm-transfer { reference }`, solo con `BANK_TRANSFER_MODE=demo`):
  crea el `Payment` `BANK_TRANSFER` aprobado por `grand_total` y deja el pedido `PAID` en la misma transacción. Un segundo registro
  o una referencia ya usada en otro pedido es `409`. Si el pedido ya venció o se canceló, rige la política de pago tardío (D-4): si `markOrderPaid` falla después de crear el `Payment`, reintentar con la MISMA
  referencia lo termina (idempotente, un solo `Payment`, stock tomado una vez) y `actions.confirmTransfer` sigue ofrecida; otra referencia es `409`.
  Quién la registró y cuándo queda en el historial persistido del pedido (`TRANSFER_CONFIRMED`) y en el log `[orders]`.
- Mercado Pago recibe los ítems a precio final; una línea que no divide exacto se parte en dos ítems y una línea en $0 no se envía.
  La suma se verifica contra `grand_total` antes de abrir el intento.
