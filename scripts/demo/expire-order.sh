#!/usr/bin/env bash
# LOCAL DEMO ONLY (docs/ESTADOS_DE_PAGO.md): moves the reservation deadline of
# ONE pending order into the past so the 60-second expiry sweep vence it, to
# reproduce a late payment («pago tardío») by hand from the simulated panel.
#
#   scripts/demo/expire-order.sh SOJ-000042            # deadline = 1 minute ago
#   scripts/demo/expire-order.sh SOJ-000042 --past-hold # 49 h ago: also past the
#                                                       # 48 h hold of a payment in process
#
# It never reads DATABASE_URL from the environment or the root .env: it talks
# only to the demo container (docker exec so-checkout-demo, database so_demo),
# after checking that it is the demo (published on 127.0.0.1:5495 only, right
# database, demo admin present). Anything else aborts without touching data.
set -euo pipefail

# Defaults = the default demo; an isolated demo passes DEMO_CONTAINER / DEMO_DB_PORT / DEMO_DIR.
CONTAINER="${DEMO_CONTAINER:-so-checkout-demo}"
DB_PORT="${DEMO_DB_PORT:-5495}"
DEMO_ENV="${DEMO_DIR:-$HOME/.cache/soluciones-opticas-demo}/demo.env"
die() { echo "expire-order: $*" >&2; exit 1; }

PAST_HOLD=0
ORDER=""
for arg in "$@"; do
  case "$arg" in
    --past-hold) PAST_HOLD=1 ;;
    -*) die "opción desconocida: $arg" ;;
    *) [ -z "$ORDER" ] || die "un solo número de pedido"; ORDER="$arg" ;;
  esac
done
[ -n "$ORDER" ] || die "uso: scripts/demo/expire-order.sh SOJ-000042 [--past-hold]"
[[ "$ORDER" =~ ^SOJ-[0-9]{6,12}$ ]] || die "el número de pedido debe tener el formato SOJ-000042"

# 1) The container exists and is published on 127.0.0.1:5495 (only there).
docker inspect "$CONTAINER" >/dev/null 2>&1 || die "no existe el contenedor $CONTAINER (¿está corriendo la demo?)"
PORTS="$(docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{$p}}={{range $b}}{{.HostIp}}:{{.HostPort}} {{end}};{{end}}' "$CONTAINER")"
[ "$PORTS" = "5432/tcp=127.0.0.1:$DB_PORT ;" ] || die "el contenedor no está publicado solo en 127.0.0.1:$DB_PORT"

# 2) If the demo env file exists, its database must be the demo one.
if [ -f "$DEMO_ENV" ]; then
  URL_LINE="$(grep -m1 '^DATABASE_URL=' "$DEMO_ENV" || true)"
  [[ "$URL_LINE" =~ @(127\.0\.0\.1|localhost):$DB_PORT/so_demo([?\"\']|$) ]] \
    || die "demo.env no apunta a 127.0.0.1:$DB_PORT/so_demo"
fi

psql_demo() { docker exec -i "$CONTAINER" psql -U so -d so_demo -X -q -At -v ON_ERROR_STOP=1 "$@"; }

# 3) It is really the demo database, with the demo admin.
DB_OK="$(psql_demo <<'SQL'
SELECT current_database() = 'so_demo'
   AND EXISTS (SELECT 1 FROM users WHERE email = 'admin.demo@example.test');
SQL
)"
[ "$DB_OK" = "t" ] || die "la base no es la de la demo (so_demo con admin.demo@example.test)"

# 4) A payment in process holds the reservation for 48 h: say so.
HOLD="$(psql_demo -v "n=$ORDER" <<'SQL'
SELECT EXISTS (
  SELECT 1 FROM payments p JOIN orders o ON o.id = p.order_id
  WHERE o.order_number = :'n' AND p.status = 'PENDING'
    AND p.provider_status IN ('processing', 'in_review'));
SQL
)"
if [ "$HOLD" = "t" ] && [ "$PAST_HOLD" = "0" ]; then
  echo "Aviso: ese pedido tiene un pago EN PROCESO. La reserva se retiene hasta 48 h después de su plazo:" >&2
  echo "       con este plazo (1 minuto) NO vencerá. Usá --past-hold para pasarla de las 48 h." >&2
fi

# 5) One statement, one order: PENDING_PAYMENT and still holding its units.
if [ "$PAST_HOLD" = "1" ]; then
  RESULT="$(psql_demo -v "n=$ORDER" <<'SQL'
UPDATE orders SET stock_reserved_until = now() - interval '49 hours'
WHERE order_number = :'n' AND status = 'PENDING_PAYMENT' AND stock_released_at IS NULL
RETURNING order_number || ' vence ya (plazo: ' || stock_reserved_until || ')';
SQL
)"
else
  RESULT="$(psql_demo -v "n=$ORDER" <<'SQL'
UPDATE orders SET stock_reserved_until = now() - interval '1 minute'
WHERE order_number = :'n' AND status = 'PENDING_PAYMENT' AND stock_released_at IS NULL
RETURNING order_number || ' vence ya (plazo: ' || stock_reserved_until || ')';
SQL
)"
fi
[ -n "$RESULT" ] || die "no hay un pedido pendiente de pago con ese número (nada se modificó)"
echo "$RESULT"
echo "El barrido (cada 60 s) lo vence en menos de un minuto. Después acreditalo desde /panel del simulador."
