#!/usr/bin/env bash
# LOCAL DEMO of the online checkout (docs/DEMO_LOCAL.md) — everything on this
# machine, everything disposable:
#   PostgreSQL 18 in a throwaway container (tmpfs, 127.0.0.1:5495),
#   API on :3101 with PAYMENTS_MODE=test against the SIMULATED Mercado Pago
#   (:4610) — the real one is never contacted —, ARCA off, Cloudinary off,
#   web (Vite dev server) on :5180, fictitious catalog and a fictitious admin.
# Secrets are random, fictitious and local; the admin password is written to
# $DEMO_DIR/admin.txt (mode 600), never printed.
#
#   scripts/demo/run-demo.sh        start
#   scripts/demo/run-demo.sh stop   stop everything and delete the database
#
# Isolated instance (so a second demo never touches the default one): set ALL of
#   DEMO_WEB_PORT DEMO_API_PORT DEMO_MP_PORT DEMO_DB_PORT DEMO_DIR DEMO_CONTAINER
# (defaults: 5180 3101 4610 5495, ~/.cache/soluciones-opticas-demo, so-checkout-demo).
# `stop` only ends the processes and the container of THAT instance. The scripts in
# docs/audits read the same instance through E2E_WEB, E2E_API, E2E_MP (URLs),
# DEMO_DIR, DEMO_CONTAINER and DEMO_DB_PORT.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DEFAULT_DIR="$HOME/.cache/soluciones-opticas-demo"
DEMO_DIR="${DEMO_DIR:-$DEFAULT_DIR}"
DB="${DEMO_CONTAINER:-so-checkout-demo}"
WEB_PORT="${DEMO_WEB_PORT:-5180}"
API_PORT="${DEMO_API_PORT:-3101}"
MP_PORT="${DEMO_MP_PORT:-4610}"
DB_PORT="${DEMO_DB_PORT:-5495}"
for v in "$WEB_PORT" "$API_PORT" "$MP_PORT" "$DB_PORT"; do
  [[ "$v" =~ ^[0-9]{2,5}$ ]] || { echo "Puerto inválido: $v" >&2; exit 1; }
done
[[ "$DB" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || { echo "Nombre de contenedor inválido: $DB" >&2; exit 1; }
[ "$(printf '%s\n' "$WEB_PORT" "$API_PORT" "$MP_PORT" "$DB_PORT" | sort -u | wc -l)" = 4 ] \
  || { echo "Los cuatro puertos deben ser distintos." >&2; exit 1; }

# An instance that changes anything must change EVERYTHING: never share the
# directory (admin.txt, pid files), the container or a port with the default demo.
DEFAULT_ALL=1; CUSTOM_ANY=0
[ "$WEB_PORT $API_PORT $MP_PORT $DB_PORT $DEMO_DIR $DB" = "5180 3101 4610 5495 $DEFAULT_DIR so-checkout-demo" ] || DEFAULT_ALL=0
if [ "$DEFAULT_ALL" = 0 ]; then
  if [ "$DEMO_DIR" = "$DEFAULT_DIR" ] || [ "$DB" = "so-checkout-demo" ] \
     || [ "$WEB_PORT" = 5180 ] || [ "$API_PORT" = 3101 ] || [ "$MP_PORT" = 4610 ] || [ "$DB_PORT" = 5495 ]; then
    echo "Instancia aislada incompleta: DEMO_DIR, DEMO_CONTAINER y los cuatro puertos deben diferir de los de la demo por defecto." >&2
    exit 1
  fi
fi
INSTANCE="container=$DB web=$WEB_PORT api=$API_PORT mp=$MP_PORT db=$DB_PORT"
if [ -f "$DEMO_DIR/instance" ] && [ "$(cat "$DEMO_DIR/instance")" != "$INSTANCE" ] && [ "${1:-}" != "stop" ]; then
  echo "DEMO_DIR pertenece a otra instancia ($(cat "$DEMO_DIR/instance")). Usá otro directorio." >&2
  exit 1
fi
# The container must not belong to another instance (label = its DEMO_DIR).
container_owner() {
  if docker inspect "$DB" >/dev/null 2>&1; then docker inspect -f '{{index .Config.Labels "soj.demo.dir"}}' "$DB"; else echo "-"; fi
}
owns_container() {
  local owner; owner="$(container_owner)"
  [ "$owner" = "-" ] && return 0                                  # does not exist
  [ "$owner" = "$DEMO_DIR" ] && return 0                          # labelled as ours
  [ -z "$owner" ] && [ "$DEFAULT_ALL" = 1 ] && return 0           # legacy default container
  return 1
}
mkdir -p "$DEMO_DIR" && chmod 700 "$DEMO_DIR"

PORTS="$API_PORT $MP_PORT $WEB_PORT"

# PIDs listening on THIS instance's ports whose command line is one of the demo's
# own processes (never anything else that happens to use the port).
demo_listeners() {
  for port in $PORTS; do
    ss -ltnpH "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2
  done | sort -u | while read -r pid; do
    if ps -o args= -p "$pid" 2>/dev/null | grep -qE 'scripts/demo|vite\.demo\.config|soluciones-opticas-demo|demo\.env'; then
      echo "$pid"
    fi
  done
}

stop() {
  for name in web api fake-mp; do
    if [ -f "$DEMO_DIR/$name.pid" ]; then kill "$(cat "$DEMO_DIR/$name.pid")" 2>/dev/null || true; rm -f "$DEMO_DIR/$name.pid"; fi
  done
  # Whose pid file was lost: only listeners on this instance's own ports.
  for pid in $(demo_listeners); do kill "$pid" 2>/dev/null || true; done
  sleep 1
  if owns_container; then docker rm -f "$DB" >/dev/null 2>&1 || true
  else echo "El contenedor $DB pertenece a otra instancia: no se toca." >&2; fi
  echo "Demo detenida y base descartable borrada."
}
if [ "${1:-}" = "stop" ]; then stop; exit 0; fi

for port in $PORTS; do
  if ss -ltnH "sport = :$port" 2>/dev/null | grep -q .; then
    echo "El puerto $port está ocupado. Si es una demo anterior: scripts/demo/run-demo.sh stop" >&2
    exit 1
  fi
done
if ! ss -ltnH "sport = :$DB_PORT" 2>/dev/null | { ! grep -q .; }; then
  if ! docker inspect "$DB" >/dev/null 2>&1; then
    echo "El puerto de la base $DB_PORT está ocupado." >&2; exit 1
  fi
fi
owns_container || { echo "El contenedor $DB pertenece a otra instancia ($(container_owner)). Elegí otro DEMO_CONTAINER." >&2; exit 1; }
printf '%s\n' "$INSTANCE" >"$DEMO_DIR/instance"

rand() { openssl rand -hex "$1"; }
TOKEN="DEMO-LOCAL-$(rand 24)"
# Identity of THIS run's simulator: the API's preload only talks to a simulator
# that proves it is this one (never a default address).
FAKE_MP_INSTANCE_ID="demo-$(rand 8)"
cat > "$DEMO_DIR/demo.env" <<ENV
# DEMO LOCAL — valores ficticios y aleatorios. Nunca credenciales reales.
DATABASE_URL=postgresql://so:so_demo_local@127.0.0.1:$DB_PORT/so_demo?schema=public
PORT=$API_PORT
NODE_ENV=development
APP_ENV=development
CORS_ORIGINS=http://127.0.0.1:$WEB_PORT
JWT_SECRET=$(rand 32)
SANDBOX_MODE=off
PAYMENTS_MODE=test
MERCADOPAGO_ACCESS_TOKEN=$TOKEN
MERCADOPAGO_TEST_TOKEN_SHA256=$(printf %s "$TOKEN" | sha256sum | cut -d' ' -f1)
MERCADOPAGO_FORBIDDEN_TOKEN_SHA256=PRODUCCION_NO_ACTIVADA
MERCADOPAGO_WEBHOOK_SECRET=$(rand 24)
PUBLIC_WEB_URL=http://127.0.0.1:$WEB_PORT
ARCA_MODE=off
INVOICE_EMAIL_MODE=off
ONLINE_LENS_SALES=off
# RF-18: la demo vende online (el valor por defecto de la API es off).
ONLINE_ORDERS=on
# Solo la demo: transferencia simulada y cuotas «de demostración» (RF-14/17).
# La API se niega a arrancar con estos valores si NODE_ENV o APP_ENV es production.
BANK_TRANSFER_MODE=demo
COMMERCIAL_CONDITIONS_DEMO=on
# Simulador de Mercado Pago de esta demo (el preload exige ambas, sin valor por defecto).
FAKE_MP_ORIGIN=http://127.0.0.1:$MP_PORT
FAKE_MP_EXPECTED_INSTANCE=$FAKE_MP_INSTANCE_ID
ENV
chmod 600 "$DEMO_DIR/demo.env"
set -a; . "$DEMO_DIR/demo.env"; set +a

echo "1/5 Base descartable…"
docker rm -f "$DB" >/dev/null 2>&1 || true
docker run -d --name "$DB" --tmpfs /var/lib/postgresql:rw -e POSTGRES_USER=so \
  -e POSTGRES_PASSWORD=so_demo_local -e POSTGRES_DB=so_demo --label "soj.demo.dir=$DEMO_DIR" -p 127.0.0.1:$DB_PORT:5432 postgres:18 >/dev/null
until docker exec "$DB" pg_isready -U so -d so_demo >/dev/null 2>&1; do sleep 1; done
sleep 2
(cd "$ROOT" && npx prisma migrate deploy >/dev/null && npx prisma db seed >/dev/null)

echo "2/5 Mercado Pago simulado (:$MP_PORT)…"
FAKE_MP_INSTANCE_ID="$FAKE_MP_INSTANCE_ID" \
FAKE_MP_PORT=$MP_PORT \
FAKE_MP_WEBHOOK_URL="http://127.0.0.1:$API_PORT/api/payments/mercadopago/webhook" \
FAKE_MP_WEBHOOK_SECRET="$MERCADOPAGO_WEBHOOK_SECRET" \
  nohup node "$ROOT/scripts/demo/fake-mercadopago-server.mjs" >"$DEMO_DIR/fake-mp.log" 2>&1 &
echo $! >"$DEMO_DIR/fake-mp.pid"
sleep 1

echo "3/5 API (:$API_PORT, PAYMENTS_MODE=test contra el simulador)…"
# No subshell around `&`: $! must be the server itself, so `stop` ends it.
cd "$ROOT/apps/api"
nohup node --env-file="$DEMO_DIR/demo.env" --import tsx \
  --import "$ROOT/scripts/demo/fake-mercadopago-preload.mjs" src/server.ts >"$DEMO_DIR/api.log" 2>&1 &
echo $! >"$DEMO_DIR/api.pid"
cd "$ROOT"
for _ in $(seq 1 60); do curl -sf http://127.0.0.1:$API_PORT/api/health >/dev/null && break; sleep 1; done
if ! kill -0 "$(cat "$DEMO_DIR/api.pid")" 2>/dev/null || ! curl -sf http://127.0.0.1:$API_PORT/api/health >/dev/null; then
  echo "La API no arrancó: ver $DEMO_DIR/api.log"; exit 1
fi

echo "4/5 Administrador ficticio…"
ADMIN_EMAIL="admin.demo@example.test"
ADMIN_PASS="Demo-$(rand 6)"
curl -sf -X POST http://127.0.0.1:$API_PORT/api/auth/register -H 'Content-Type: application/json' \
  -d "{\"firstName\":\"Admin\",\"lastName\":\"Demo\",\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASS\"}" >/dev/null
(cd "$ROOT" && node --env-file="$DEMO_DIR/demo.env" scripts/promote-to-admin.mjs "$ADMIN_EMAIL" >/dev/null)
printf 'Usuario: %s\nContraseña: %s\n' "$ADMIN_EMAIL" "$ADMIN_PASS" >"$DEMO_DIR/admin.txt"
chmod 600 "$DEMO_DIR/admin.txt"

echo "5/5 Web (:$WEB_PORT)…"
cd "$ROOT/apps/web"
DEMO_WEB_PORT="$WEB_PORT" VITE_API_BASE_URL=http://127.0.0.1:$API_PORT VITE_CLOUDINARY_CLOUD_NAME= \
  VITE_DEMO_IMAGE_ORIGIN=http://127.0.0.1:$MP_PORT VITE_DEMO_MP_CHECKOUT_ORIGIN=http://127.0.0.1:$MP_PORT \
  nohup "$ROOT/node_modules/.bin/vite" --config ../../scripts/demo/vite.demo.config.ts >"$DEMO_DIR/web.log" 2>&1 &
echo $! >"$DEMO_DIR/web.pid"
cd "$ROOT"
for _ in $(seq 1 60); do curl -sf http://127.0.0.1:$WEB_PORT/ >/dev/null && break; sleep 1; done
kill -0 "$(cat "$DEMO_DIR/web.pid")" 2>/dev/null || { echo "La web no arrancó: ver $DEMO_DIR/web.log"; exit 1; }

cat <<MSG

Demo lista:
  Tienda:                 http://127.0.0.1:$WEB_PORT
  Admin:                  http://127.0.0.1:$WEB_PORT/admin   (credenciales en $DEMO_DIR/admin.txt)
  Mercado Pago SIMULADO:  http://127.0.0.1:$MP_PORT/panel   (reembolsos / contracargos simulados)
  Logs:                   $DEMO_DIR/{api,web,fake-mp}.log
Detener y borrar todo:    scripts/demo/run-demo.sh stop
MSG
