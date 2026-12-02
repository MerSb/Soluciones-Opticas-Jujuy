# Demo local del checkout (Ubuntu)

Todo corre en tu máquina y todo es descartable. **Mercado Pago está simulado**: la API nunca contacta al
real, no hay credenciales reales, ARCA y Cloudinary están apagados.

| Pieza                 | Dónde                         | Detalle                                                                                |
| --------------------- | ----------------------------- | -------------------------------------------------------------------------------------- |
| PostgreSQL 18         | contenedor `so-checkout-demo` | tmpfs (se borra al detenerlo), solo `127.0.0.1:5495`                                   |
| API                   | `http://127.0.0.1:3101`       | `PAYMENTS_MODE=test`, `SANDBOX_MODE=off`, `NODE_ENV=development`, barrera C1–C6 activa |
| Mercado Pago SIMULADO | `http://127.0.0.1:4610`       | `scripts/demo/fake-mercadopago-server.mjs` + preload en la API                         |
| Web                   | `http://127.0.0.1:5180`       | Servidor de desarrollo de Vite                                                         |
| Catálogo              | seed de desarrollo            | Productos, marcas y sucursales ficticias                                               |
| Administrador         | `admin.demo@example.test`     | Contraseña aleatoria en `~/.cache/soluciones-opticas-demo/admin.txt` (600)             |

## Uso

```bash
cd ~/Soluciones-Opticas-Jujuy-checkout-af3b2ce
scripts/demo/run-demo.sh          # arranca (≈1–2 min)
scripts/demo/run-demo.sh stop     # detiene todo y borra la base
```

Requisitos: Docker, `npm ci` hecho en el worktree, `openssl`. Los secretos (JWT, token, firma del webhook)
se generan al azar en cada arranque y quedan en `~/.cache/soluciones-opticas-demo/demo.env` (600).

## Qué probar

1. Tienda → un anteojo → color → «Agregar al carrito» → carrito (cambiar cantidad) → «Ir al checkout».
2. Datos de contacto, «Retiro en el local», sucursal → «Confirmar pedido». Se reserva el stock 30 min.
3. «Pagar con Mercado Pago» → página **SIMULADA** con los titulares de prueba oficiales:
   `APRO` (aprobado), `OTHE` (rechazado), `CONT` (pendiente). Envía un webhook firmado como el real.
4. Volver a la tienda: el estado lo decide el webhook verificado, no la URL de regreso.
5. «Cancelar pedido» en uno pendiente.
6. `http://127.0.0.1:4610/panel`: por orden, solo los botones válidos para su estado: acreditar, rechazar,
   importe distinto (escenario de prueba), reembolso, contracargo y reenviar notificación. En la pantalla
   de pago del simulador también está «El comprador cancela en Mercado Pago». Para un pago tardío:
   `scripts/demo/expire-order.sh SOJ-000001` (solo actúa sobre la base de la demo). Paso a paso de cada
   estado: [ESTADOS_DE_PAGO.md](ESTADOS_DE_PAGO.md) §5.
7. Admin → «Pedidos online»: filtros, detalle con fotos/SKU/color, «Confirmar venta» / «Cerrar sin
   entregar» / «Marcar como entregado» / «Registrar devolución física».
8. Admin → producto → panel de stock: físicas / disponibles / reservadas, «Dar de baja 1 unidad», y
   «Guardar stock» con dos pestañas abiertas para ver el conflicto.

**Usá siempre `http://127.0.0.1:5180`** (URL canónica): cualquier otro nombre, como `localhost:5180`, redirige
ahí. El acceso de un comprador invitado vive en `sessionStorage`, que es por origen.

Las fotos de productos son dibujos ficticios servidos por el simulador local (`/demo-img/…`): Cloudinary
no se usa. Recorrido automatizado:
`python3 docs/audits/checkout-rf01-11/e2e.py ~/.cache/soluciones-opticas-demo /tmp/sel /tmp/todas`.

Solo se ofrece retiro en el local (`ONLINE_DELIVERY=off`); la sucursal es la misma que publica la tienda.

## Ventas online (RF-18)

El API arranca con `ONLINE_ORDERS=off` por defecto: **una base local queda sin ventas hasta poner
`ONLINE_ORDERS=on`** (no hay pedidos ni pagos, 503 `ONLINE_ORDERS_PAUSED`). `scripts/demo/run-demo.sh` lo
fija en `on` en `demo.env`, y las pruebas lo ponen en `on` en `apps/api/test/setup.ts`. En la demo, el
administrador puede pausar y reanudar desde `GET|PUT /api/admin/online-sales`; `quote`, `cart-check`, el webhook
y la confirmación de transferencias siguen funcionando durante la pausa.

## Por qué no puede afectar producción

- El desvío a la página de pago simulada y las fotos ficticias existen solo en el servidor de desarrollo
  (`import.meta.env.DEV`); el build de producción no los contiene (verificado con `vite build` + grep).
- `stop` detiene los procesos de la demo aunque se hayan iniciado desde otro directorio, y el arranque se
  niega si los puertos 3101/4610/5180 siguen ocupados.
- El preload se niega a cargar con `NODE_ENV=production` o `SANDBOX_MODE=on`, y bloquea cualquier
  llamada a un host real de Mercado Pago.
- Base, puertos y servicios escuchan solo en `127.0.0.1`.

## Aislamiento del simulador (demo y QA)

El simulador y el preload no tienen valores por defecto: una API de QA nunca puede caer en el simulador de otra
ejecución (incidente del paso 2B.1, `docs/audits/sandbox-paso2b/qa/INFORME_QA.md`).

- `fake-mercadopago-server.mjs` exige `FAKE_MP_INSTANCE_ID` (8–64 letras, dígitos o guiones, único por ejecución;
  lo genera quien lo levanta). Lo devuelve en el header `x-fake-mp-instance` de cada respuesta y en
  `GET /__identity`, y los 8 primeros caracteres prefijan los ids de órdenes (`ORD<tag>…`) y pagos (`PAY<tag>…`).
  `FAKE_MP_PORT=0` elige un puerto libre (el log imprime la URL real).
- `fake-mercadopago-preload.mjs` exige `FAKE_MP_ORIGIN` (`http://127.0.0.1:<puerto>`) y
  `FAKE_MP_EXPECTED_INSTANCE`; sin alguna, el arranque aborta. Antes de cada llamada consulta `/__identity` y
  al recibir la respuesta revisa el header: si la identidad no coincide, falla cerrado (no envía la orden).
- `run-demo.sh` genera `demo-<aleatorio>` en cada arranque y lo escribe en `demo.env` junto con
  `FAKE_MP_ORIGIN=http://127.0.0.1:4610`; el comportamiento de la demo no cambia.
- Un QA debe levantar su propio simulador (puerto libre propio, id propio) y pasar ambos valores a su API. El
  puerto 4610 es solo de `run-demo.sh`.
- Prueba: `apps/api/test/scripts/fake-mercadopago-isolation.test.ts` (incluye dos simuladores, demo y QA, en
  puertos efímeros).
