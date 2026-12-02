# Estados de pago, pedido y preparación (RF-20)

Cuatro cosas distintas que el panel muestra por separado y que **nunca se mezclan**. Complementa
[PEDIDOS_Y_PAGOS.md](PEDIDOS_Y_PAGOS.md) e [INVENTARIO.md](INVENTARIO.md). Todo lo de esta página es de **lectura o de
preparación en el local**: ninguna acción logística aprueba, rechaza ni devuelve un pago, y ninguna mueve stock.

| Eje                       | Campo del DTO admin | Valores                                                                                                                               | Quién lo decide                                      |
| ------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **Pago**                  | `paymentState`      | `NONE`, `AWAITING_TRANSFER`, `PENDING`, `IN_PROCESS`, `UNDER_REVIEW`, `APPROVED`, `REJECTED`, `CANCELLED`, `REFUNDED`, `CHARGED_BACK` | Derivado de los intentos (`payments`)                |
| **Pedido**                | `status`            | `PENDING_PAYMENT`, `PAID`, `PAID_NEEDS_REVIEW`, `CANCELLED`, `EXPIRED`                                                                | Transiciones condicionales (webhook, admin, barrido) |
| **Preparación y entrega** | `fulfillment.stage` | `NOT_STARTED`, `PREPARING`, `READY`, `DELIVERED`, `null`                                                                              | El admin (`fulfillment_stage`, `fulfilled_at`)       |
| **Reserva de unidades**   | `reservationStatus` | `HELD`, `SOLD`, `DELIVERED`, `RELEASED`, `RETURNED`                                                                                   | Derivado (`reservationStatusOf`)                     |

## 1. `paymentState` (solo lectura)

Un único helper (`apps/api/src/lib/order-fulfillment.ts`, `paymentStateOf`) sirve a la lista y al detalle. Prioridad entre los intentos del
pedido: `APPROVED` > `UNDER_REVIEW` > `IN_PROCESS` > `PENDING` > el último intento cerrado (por `createdAt`).

| Valor                                                  | Cuándo                                                                                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `NONE`                                                 | Sin intentos de pago                                                                                                                 |
| `AWAITING_TRANSFER`                                    | Pedido por transferencia, `PENDING_PAYMENT`, todavía sin acreditación registrada                                                     |
| `PENDING`                                              | Intento `PENDING` abierto (el comprador todavía puede pagar)                                                                         |
| `IN_PROCESS`                                           | Intento `PENDING` cuyo `provider_status` es `processing` o `in_review` (misma constante que la retención de 48 h)                    |
| `UNDER_REVIEW`                                         | Intento `PENDING` con `failure_code` `AMOUNT_`/`CURRENCY_`/`REFERENCE_MISMATCH`: llegó dinero que no coincide; nunca se aprueba solo |
| `APPROVED`                                             | Algún intento aprobado                                                                                                               |
| `REJECTED` / `CANCELLED` / `REFUNDED` / `CHARGED_BACK` | El último intento cerrado                                                                                                            |

El `status` del intento manda sobre el estado remoto: un intento ya cerrado nunca figura «en proceso» aunque guarde `processing`.

## 2. Matriz pedido × pago × preparación

«Prep.» = lo que muestra `fulfillment.stage`. Un pedido que no está `PAID` (ni entregado) **no muestra etapa**, aunque tenga una
guardada de antes.

| Situación                                 | Pedido                                          | Pago (`paymentState`)     | Prep.                                 | Reserva     |
| ----------------------------------------- | ----------------------------------------------- | ------------------------- | ------------------------------------- | ----------- |
| Recién creado (Mercado Pago)              | `PENDING_PAYMENT`                               | `NONE`                    | `null`                                | `HELD`      |
| Abrió el pago                             | `PENDING_PAYMENT`                               | `PENDING`                 | `null`                                | `HELD`      |
| Pago en proceso (CONT)                    | `PENDING_PAYMENT`                               | `IN_PROCESS`              | `null`                                | `HELD`      |
| Rechazado (OTHE)                          | `PENDING_PAYMENT`                               | `REJECTED`                | `null`                                | `HELD`      |
| El comprador canceló en MP (CANC)         | `PENDING_PAYMENT`                               | `CANCELLED`               | `null`                                | `HELD`      |
| Transferencia a la espera                 | `PENDING_PAYMENT`                               | `AWAITING_TRANSFER`       | `null`                                | `HELD`      |
| Aprobado (APRO) / acreditación registrada | `PAID`                                          | `APPROVED`                | `NOT_STARTED` → `PREPARING` → `READY` | `SOLD`      |
| Entregado                                 | `PAID`                                          | `APPROVED`                | `DELIVERED`                           | `DELIVERED` |
| Importe distinto (AMOUNT)                 | `PAID_NEEDS_REVIEW` (`AMOUNT_MISMATCH`)         | `UNDER_REVIEW`            | `null`                                | `SOLD`      |
| Reembolso / contracargo                   | `PAID_NEEDS_REVIEW` (`REFUNDED`/`CHARGED_BACK`) | `REFUNDED`/`CHARGED_BACK` | `null`                                | `SOLD`      |
| Revisión resuelta con KEEP                | `PAID`                                          | el que tenga (ver §4)     | la etapa guardada                     | `SOLD`      |
| Revisión cerrada (CLOSE)                  | `CANCELLED`                                     | el que tenga              | `null`                                | `RELEASED`  |
| Vencido sin pagar                         | `EXPIRED`                                       | `NONE` / `REJECTED` …     | `null`                                | `RELEASED`  |
| Pago tardío sin stock                     | `PAID_NEEDS_REVIEW` (`LATE_PAYMENT_NO_STOCK`)   | `APPROVED`                | `null`                                | `RELEASED`  |

### Etapas de preparación

- `NOT_STARTED` → `PREPARING` → `READY`, solo hacia adelante; se puede saltar a `READY`. Repetir el mismo destino es un `200` sin
  efecto. «Entregado» (`fulfilled_at`) se puede marcar desde cualquier etapa y siempre gana en pantalla.
- `READY` se presenta «Listo para retirar» (retiro en el local) o «Listo para despachar» (envío).
- Solo avanzan pedidos `PAID`, sin entregar y con sus unidades retenidas. `PAID_NEEDS_REVIEW`, `CANCELLED`, `EXPIRED`
  y `PENDING_PAYMENT` responden `409 ORDER_STAGE_NOT_ALLOWED`.
- El comprador ve «Estamos preparando tu pedido» / «Tu pedido está listo…» / «Entregado» **solo si el backend lo informa**
  (`fulfillmentStage`); nunca se deduce de otro estado.

## 3. Historial de acciones del admin

`history[]` en el detalle: `{ kind, at, actor: { name, email } | null }`, de más viejo a más nuevo. `kind`: `TRANSFER_CONFIRMED`,
`FULFILLMENT_PREPARING`, `FULFILLMENT_READY`, `FULFILLED`, `ADMIN_CANCELLED`, `REVIEW_KEPT`, `REVIEW_CLOSED`, `RETURN_REGISTERED`.
Cada fila nace en la misma transacción que su acción; un rechazo `409` o un reintento no escriben nada. El comprador no recibe historial
ni actor.

## 4. Casos que conviene tener presentes

- **KEEP deja el intento en `PENDING`.** Al conservar un pedido en revisión por `AMOUNT_MISMATCH` (Roberto verificó el dinero en
  Mercado Pago), el pedido pasa a `PAID` pero el intento sigue `PENDING` con su `failure_code`, así que `paymentState` sigue
  `UNDER_REVIEW`. Es correcto: el sistema nunca aprueba por su cuenta un importe que no coincide; la decisión quedó en el historial
  (`REVIEW_KEPT`).
- **KEEP de un pago tardío** (`LATE_PAYMENT_NO_STOCK`) vuelve a tomar el stock y deja el pedido `PAID`: desde ahí la preparación
  avanza como en cualquier pedido pagado.
- **Reembolso en `PREPARING`/`READY`**: el pedido va a revisión y la etapa deja de mostrarse. Con CLOSE queda `CANCELLED` (y las
  unidades vuelven a la venta una vez); la etapa guardada no se vuelve a mostrar.
- **Esta API no ejecuta reembolsos**: se hacen en el panel de Mercado Pago.

## 5. Cómo reproducir cada estado en la demo (paso a paso)

Demo: [DEMO_LOCAL.md](DEMO_LOCAL.md). Web `http://127.0.0.1:5180`, simulador `http://127.0.0.1:4610` (`/panel`), admin
`admin.demo@example.test` (contraseña en `~/.cache/soluciones-opticas-demo/admin.txt`). Para cada caso: tienda → un anteojo → carrito →
checkout (retiro en el local) → «Confirmar pedido» → «Pagar con Mercado Pago» (abre la página simulada). Después mirar **Admin →
Pedidos online** (lista y detalle). Nada ocurre solo: cada resultado es un botón.

| Quiero ver…                      | Pasos                                                                                                                                                                            | Resultado esperado                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Pago pendiente                   | Confirmar el pedido y no pagar (o abrir la página simulada y volver)                                                                                                             | `PENDING_PAYMENT` / `PENDING`                                                                          |
| Aprobado                         | En la página simulada: **APRO**                                                                                                                                                  | `PAID` / `APPROVED` / «Sin iniciar»                                                                    |
| Rechazado                        | **OTHE**; se puede reintentar mientras dure la reserva                                                                                                                           | `PENDING_PAYMENT` / `REJECTED`                                                                         |
| En proceso                       | **CONT**; después en `/panel` **Acreditar** (→ aprobado) o **Rechazar**                                                                                                          | `PENDING_PAYMENT` / `IN_PROCESS`; luego `APPROVED` o `REJECTED`                                        |
| Cancelado por el comprador en MP | **El comprador cancela en Mercado Pago** (vuelve a la URL de falla)                                                                                                              | `PENDING_PAYMENT` / `CANCELLED`; puede reintentar                                                      |
| Importe distinto (revisión)      | Dejar el pedido sin resolver; en `/panel`, **Escenario de prueba: acreditar un importe distinto** (acredita total − $ 1,00)                                                      | `PAID_NEEDS_REVIEW` (`AMOUNT_MISMATCH`) / `UNDER_REVIEW`; stock sin cambios; en el admin, KEEP o CLOSE |
| Reembolso / contracargo          | Con un pedido aprobado: `/panel` **Reembolsar** o **Contracargo** (solo sobre órdenes acreditadas)                                                                               | `PAID_NEEDS_REVIEW` / `REFUNDED` o `CHARGED_BACK`                                                      |
| Notificación duplicada           | `/panel` **Reenviar notificación**                                                                                                                                               | Sin cambios (idempotente)                                                                              |
| Pago tardío                      | Confirmar el pedido y **no** pagar; en una terminal: `scripts/demo/expire-order.sh SOJ-000042`; esperar ≤ 60 s (el barrido lo vence: `EXPIRED`); luego en `/panel` **Acreditar** | `PAID` si se recuperó el stock, o `PAID_NEEDS_REVIEW` (`LATE_PAYMENT_NO_STOCK`)                        |
| Pago tardío con pago en proceso  | Tras **CONT**, `scripts/demo/expire-order.sh SOJ-000042 --past-hold` (pasa las 48 h de retención), esperar el barrido y acreditar                                                | Igual que el anterior                                                                                  |
| Transferencia                    | Elegir «Transferencia bancaria» → admin: **Registrar acreditación** con una referencia de 4+ caracteres                                                                          | `AWAITING_TRANSFER` → `PAID` / `APPROVED`; historial `TRANSFER_CONFIRMED`                              |
| Preparación                      | En un pedido `PAID`: **Marcar en preparación**, luego **Marcar listo…**, luego **Marcar como entregado**                                                                         | `PREPARING` → `READY` → `DELIVERED`, cada paso en el historial                                         |

`expire-order.sh` solo funciona contra la base de la demo: no lee `DATABASE_URL` del entorno ni del `.env` del repositorio, verifica que
el contenedor `so-checkout-demo` esté publicado únicamente en `127.0.0.1:5495`, que la base sea `so_demo` y que exista
`admin.demo@example.test`, y modifica un solo pedido `PENDING_PAYMENT`. Si el pedido tiene un pago en proceso avisa que la retención de
48 h lo mantiene (usar `--past-hold`).

Escenarios del simulador y reglas: «Acreditar» y «Rechazar» solo desde una orden `created` o `processing`; «Reembolsar» y «Contracargo»
solo desde una orden acreditada; «Cancelar en MP» deja la orden `canceled` y no admite pagar de nuevo esa orden (el pedido puede abrir un
intento nuevo mientras dure la reserva).

## 6. Pago en proceso más de 48 horas

Un pago de Mercado Pago puede quedar «en proceso» (`processing` / `in_review`) y resolverse mucho después. Comportamiento exacto
(constantes en `apps/api/src/lib/order-policy.ts`; barrido en `order.service.ts`, `expirableWhere`):

| Momento                                                                                | Pedido (`status`)                                                    | `paymentState` | Reserva             | Stock (1 unidad)                            |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------- | ------------------- | ------------------------------------------- |
| Pago en proceso, dentro de la reserva de 30 min                                        | `PENDING_PAYMENT`                                                    | `IN_PROCESS`   | `HELD`              | reservada (disponibles −1)                  |
| Vence la reserva de 30 min, el pago sigue en proceso (hasta 48 h después de ese plazo) | `PENDING_PAYMENT` (el barrido no lo toca)                            | `IN_PROCESS`   | `HELD`              | sigue reservada                             |
| Pasan las 48 h de retención sin resolución (el barrido corre cada 60 s)                | `EXPIRED`                                                            | `IN_PROCESS`\* | `RELEASED`          | la unidad vuelve a la venta (una sola vez)  |
| Acreditación tardía, la unidad sigue disponible                                        | `PAID`                                                               | `APPROVED`     | `SOLD`              | se vuelve a tomar (disponibles −1), una vez |
| Acreditación tardía, otra persona se llevó la unidad                                   | `PAID_NEEDS_REVIEW` (`LATE_PAYMENT_NO_STOCK`)                        | `APPROVED`     | `RELEASED`          | sin cambios; nunca negativo                 |
| Rechazo tardío (después de las 48 h)                                                   | `EXPIRED` (sigue)                                                    | `REJECTED`     | `RELEASED`          | sin cambios; no hay pago                    |
| Rechazo dentro de las 48 h                                                             | `PENDING_PAYMENT`; el siguiente barrido lo vence si el plazo ya pasó | `REJECTED`     | `HELD` → `RELEASED` | se libera al vencer                         |

\* El vencimiento **no toca el intento de pago**: sigue `PENDING` con `provider_status=processing`, y `paymentState` se deriva del
intento, así que el panel muestra «Pedido: Vencido» con «Pago: En proceso» hasta que el proveedor resuelva.

Reglas que se verifican:

- **El sistema nunca reembolsa ni rechaza por su cuenta.** Un pago tardío sin stock solo marca el pedido para revisión; esta API no
  ejecuta reembolsos (se hacen en el panel de Mercado Pago). No se crea un intento nuevo ni hay `REFUNDED`.
- **Roberto no marca como pagado a mano un pedido de Mercado Pago** (`confirm-transfer` responde 409 `ORDER_NOT_TRANSFER` solo con `BANK_TRANSFER_MODE=demo`, como en la demo; con la transferencia desactivada, que es el valor por defecto, responde 409 `PAYMENT_METHOD_NOT_AVAILABLE`. En ambos casos no cambia nada y el admin no ofrece la acción). En la
  revisión puede «Confirmar venta» (KEEP: vuelve a tomar la unidad; sin stock responde 409 `OUT_OF_STOCK` y no cambia nada) o
  «Cerrar» (CLOSE, para hacer el reembolso en Mercado Pago). Mientras el pago está en proceso el admin no puede cancelar el pedido: la acción «Cancelar» no se ofrece (`actions.cancel = false`) y forzarla responde 409 `PAYMENT_IN_PROGRESS`. Si el pago se rechaza dentro de la retención, vuelve a ofrecerse.
- **Idempotencia.** La misma notificación repetida no escribe nada (un solo `payment_events` por `providerEventId`); notificaciones
  distintas del mismo pedido (el simulador genera un id nuevo en cada «Reenviar notificación») dejan una fila de auditoría cada una
  y ningún otro cambio: un solo intento aprobado, `paid_at`/`approved_at` fijos, stock tomado una vez, sin eventos admin.
- Una acreditación que llega antes de las 48 h es una aprobación normal (`PAID`, la unidad seguía reservada).

Pruebas: `apps/api/test/payment-processing-hold-48h.test.ts` (tiempo controlado con el parámetro `now` del barrido; 14 casos) y
`docs/audits/rf20-22/e2e_rf20_48h.py` (demo; salida en `salidas/e2e_rf20_48h.txt`, capturas `screens/RF20-48h-*.png`).

### Reproducirlo en la demo

1. Demo limpia (`scripts/demo/run-demo.sh stop && scripts/demo/run-demo.sh`). Comprar un anteojo, «Pagar con Mercado Pago» y en la
   página simulada **CONT** → admin: Pago «En proceso», Pedido «Pendiente de pago».
2. `scripts/demo/expire-order.sh SOJ-000001` (avisa de la retención de 48 h) y esperar un barrido (≈ 75 s): el pedido **no** vence.
3. `scripts/demo/expire-order.sh SOJ-000001 --past-hold` y esperar ≤ 60 s: `EXPIRED`, stock devuelto.
4. Para el caso sin stock: con otra sesión de navegador, comprar la misma variante (todo el stock) antes del paso 5.
5. En `/panel` del simulador: **Acreditar** (con stock → `PAID`; sin stock → `PAID_NEEDS_REVIEW`) o **Rechazar** (sigue `EXPIRED`);
   **Reenviar notificación** varias veces no cambia nada.

Nota de entorno: la página del comprador sondea el estado (la primera lectura más unas 24 consultas por visita). Las vistas de pedido
de invitado tienen un límite de 60 por 15 min y por IP, pero solo cuentan las consultas **fallidas** (token incorrecto, pedido
inexistente o número mal formado, es decir respuestas ≥ 400); las exitosas no cuentan, así que sondear no bloquea al comprador. Si
se agota el cupo de fallos, hasta una consulta válida recibe 429 hasta que termina la ventana de 15 min. Reiniciar la demo lo
restablece.
