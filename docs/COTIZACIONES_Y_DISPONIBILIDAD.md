# Cotizaciones y disponibilidad del carrito

`POST /api/checkout/quote` (RF-16) y `POST /api/checkout/cart-check` (RF-13) comparten **un solo
contador**: 120 consultas cada 15 minutos por IP (`CART_CHECK_RATE_LIMIT`,
`apps/api/src/middleware/order-rate-limit.ts`). El límite no se tocó.

## Qué hace la web

- **Una respuesta sana se reutiliza 20 s** (`ANSWER_FRESH_MS`, `lib/cart/quote-freshness.ts`): ir y
  volver carrito ↔ checkout, o cambiar el medio de pago de ida y vuelta, no cuesta consultas. Una línea
  que la API marcó sin stock se vuelve a consultar a los 8 s (`PROBLEM_FRESH_MS`).
- **Los cambios de cantidad se consultan una vez**, 400 ms después del último (`useSettled`). Mientras
  tanto no se muestra la respuesta de la cantidad anterior (vuelve a decir «estimado»).
- **Se revalida** al volver a la pestaña, al recuperar la conexión y al entrar al carrito (siempre que la
  respuesta esté vencida según lo anterior), y con el botón **«Actualizar disponibilidad»** (carrito y
  checkout), que pregunta siempre. Si vuelve a haber stock la línea recupera su selector de cantidad y su
  cotización; si no alcanza, el aviso sigue. Nunca se cambia una cantidad ni se sustituye una variante, y
  el pedido nunca se confirma solo. Un cambio de precio sigue pasando por PRICE_CHANGED.
- **Sin polling.** Con una pestaña abierta, 1 consulta doble por minuto serían 2 de 120 cada minuto
  (30 por tab abierta cada 15 min, el 25 % del cupo) para un dato que ya se renueva en cada acción del
  comprador. Si más adelante hiciera falta, tendría que pausarse en pestaña oculta (`refetchIntervalInBackground`
  es falso por defecto) y no bajar de 60 s.
- **429:** la web muestra «Hay muchas consultas en este momento…», no consulta durante el tiempo pedido
  (ni por foco, ni por reconexión, ni con el botón) y vuelve a preguntar sola al terminar. El tiempo sale de
  `Retry-After`, o de `details.retryAfterSeconds` del cuerpo si el navegador no puede leer la cabecera
  (origen distinto del de la API), y si faltaran ambos, 60 s.
- La caché nunca autoriza un cobro: el pedido manda `expectedGrandTotal` y la API vuelve a calcular y
  comparar dentro de la transacción.

## Qué hace la API

El manejador 429 de los cuatro limitadores de `order-rate-limit.ts` fija `Retry-After` (segundos hasta que
se libera el contador), lo expone por CORS (`Access-Control-Expose-Headers`) y lo repite en
`error.details.retryAfterSeconds`. Antes la librería ya mandaba `Retry-After`, pero un navegador en otro
origen no podía leerlo.

## Medición (recorrido de compra, Chromium, API local propia)

Ficha → agregar 2 productos → carrito → cantidad 2 veces → ráfaga de 4 cambios rápidos → checkout →
medio de pago 2 veces → carrito → checkout → foco fuera/dentro → completar datos.

| Etapa                           | Antes (quote + check) | Después       |
| ------------------------------- | --------------------- | ------------- |
| Entrar al carrito               | 1 + 1                 | 1 + 1         |
| Cambiar cantidad (×2)           | 2 + 2                 | 2 + 2         |
| Ráfaga de 4 cambios             | 4 + 4                 | 1 + 1         |
| Ir al checkout                  | 1 + 1                 | 0 + 0         |
| Cambiar medio de pago (×2)      | 2 + 0                 | 1 + 0         |
| Volver al carrito y al checkout | 2 + 2                 | 0 + 0         |
| Foco fuera/dentro               | 0 + 0                 | 0 + 0 (*)     |
| Datos y elegir transferencia    | 1 + 0                 | 0 + 0         |
| **Total**                       | **13 + 10 = 23**      | **5 + 4 = 9** |

(*) El recorrido automático dura menos de 20 s, así que el foco no encuentra nada vencido. Pasados
20 s, volver a la pestaña cuesta 1 + 1 (0 + 0 si el carrito está sano y la respuesta es reciente).
Las cifras salen de contar los POST en el navegador; un comprador real tarda más y se ahorra menos
en la caché (el ahorro de la ráfaga no depende del tiempo).

## Límites: QA vs. producción

- **QA/demo local:** los mismos 120/15 min, contador en memoria del proceso, una sola IP (127.0.0.1): una
  sesión intensiva de QA agota el cupo (INFORME_QA_CIERRE O-2). Reiniciar la API lo vuelve a cero. No hay
  proxy delante.
- **Producción/staging (Railway):** mismo código y mismos números, pero el contador es por proceso, y **la
  IP que ve la API es la del proxy** (ver riesgo).

## Riesgo: IP compartida detrás del proxy (`TRUST_PROXY`)

Sin configurar, la API no confía en `X-Forwarded-For`: detrás del proxy de Railway, `req.ip` sería la del
proxy para todos los clientes y los cuatro limitadores (login, pedidos, pagos, cotizaciones) compartirían
un único contador, de modo que un usuario podría agotarlo para el resto. La variable `TRUST_PROXY`
(`false` por defecto, o 1–3 saltos; nunca `true`) lo resuelve una vez verificada la topología real
(checklist en `docs/DEPLOYMENT.md`). No se cambió ninguna variable de Railway.
