# ADR-0038 — Interruptor de ventas online (RF-18)

Estado: Aceptado para implementación local (2026-11-28). No desplegado.
Relacionados: ADR-0025 (checkout), ADR-0026/0027 (pagos y webhook), ADR-0037, barreras C1–C6
(`docs/PRUEBAS_MERCADOPAGO_AISLADO.md`), `docs/MIGRACIONES_CHECKOUT.md` §7.

## Contexto

No había forma de dejar de aceptar pedidos nuevos sin tocar el webhook ni los pagos en curso
(`MIGRACIONES_CHECKOUT.md` §6 lo documentaba como carencia). `PAYMENTS_MODE=off` no sirve: el pedido igual
se crea y reserva stock, y el webhook deja de procesar pagos ya aprobados.

## Decisión

1. **Dos mitades.** `ONLINE_ORDERS=off|on` (entorno; por defecto `off`) y una pausa del administrador en
   la base (`online_sales_state`). Abierto solo si **ambas** lo permiten. No es una barrera de arranque:
   un proceso con `off` corre normal. Con `PAYMENTS_MODE=off` y `ONLINE_ORDERS=on` el arranque solo avisa.
2. **Precedencia** (`lib/online-orders.ts`, `effectiveOnlineOrders`): 1) entorno ≠ `on` → `ENV_LOCK`; 2) barrera C6 disparada → `SAFETY_BREAKER`; 3) fila ausente o pausada → `ADMIN_PAUSED`; 4) abierto.
   El administrador **nunca** saltea 1 ni 2: reanudar con alguno activo es `409 ONLINE_ORDERS_LOCKED`
   (sin evento ni versión). Pausar siempre se puede (queda vigente aunque el entorno esté cerrado).
3. **Fail-closed.** Fila ausente o error al leerla ⇒ cerrado.
4. **Tabla aparte**, no una columna de `commercial_settings`: el checkout bloquea esta fila y nada más la
   edita. `online_sales_state` (una fila, `id = 1`) y `online_sales_events` (historial append-only, sin
   datos personales: solo id del actor, acción, código de motivo, nota ≤ 200, versión).
5. **Garantía de corte.** `createOrder` ejecuta como **primer** statement de su transacción
   `SELECT paused FROM online_sales_state WHERE id = 1 FOR SHARE` (no `FOR KEY SHARE`: el `UPDATE` de
   `paused` tiene que chocar). Pausar es un `UPDATE` que espera a los checkouts en curso; todo checkout que
   empiece después lee `paused = true` y responde 503 antes de tomar ningún bloqueo ni stock. Hay además un
   chequeo previo sin bloqueo (corta antes de cotizar el envío). Un error 40001/40P01 o cualquier fallo al
   leer ⇒ 503.
6. **Idempotencia.** El replay de un pedido anterior a la pausa va **antes** del chequeo: el reintento con
   la misma clave devuelve el pedido existente. Si la pausa llega entre el chequeo y la transacción, el
   `catch` también busca el pedido por clave.
7. **Pagos de pedidos existentes.** `POST /api/orders/:n/payment` responde 503 con la pausa (también al
   reutilizar un intento abierto): después de validar el pedido (el vencimiento corre igual), dentro de
   `openAttempt` con `FOR SHARE` del estado tras el `FOR UPDATE` de la orden (orden de bloqueos: orders →
   estado), y de nuevo antes de entregar la URL. Si la pausa llegó durante la llamada a Mercado Pago, la
   URL queda guardada en el intento y no se entrega; al reanudar se reutiliza con la misma
   `idempotencyKey` (nunca un segundo `createCheckout`). Nunca se mantiene un bloqueo durante esa llamada.
8. **Lo que NO se corta:** `options`, `cart-check`, `quote`, barrido oportunista y programado, lectura y
   cancelación del comprador, webhook, conciliación, `markOrderPaid` y re-reserva de pago tardío, todas las
   rutas admin de pedidos (incluida `confirm-transfer`), inventario admin.
9. **Quién:** `ADMIN` (no hay rol de empleado). Suponer que el administrador es Roberto es un supuesto
   documentado, no una verificación.
10. **API**: `GET|PUT /api/admin/online-sales` (ver `docs/API.md`); público: `onlineOrders: { open }` en
    `GET /api/checkout/options`, sin motivo. Error: `503 ONLINE_ORDERS_PAUSED`.
11. **`TRUST_PROXY`** (extra, mismo cambio): `false` (por defecto) o 1–3 saltos; nunca `true` ni listas.
    Sin él, detrás de un proxy todos los clientes comparten el contador por IP de los rate limits.

## Consecuencias y riesgos

- Volver al código anterior **reabre** las ventas (ese código no conoce la pausa): cortar también del lado
  de la web antes (`MIGRACIONES_CHECKOUT.md` §7).
- Cambiar `ONLINE_ORDERS` exige redeploy; la pausa del administrador es inmediata y compartida entre
  instancias (está en la base). C6 es por proceso.
- Una pausa espera a los checkouts en curso (transacciones cortas, sin llamadas externas).
- Las pruebas que cambian la fila están en `apps/api/test/serial/` con su propia configuración (en serie,
  después de las paralelas); `npm run test:api` corre ambas.
