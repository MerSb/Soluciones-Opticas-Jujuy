#!/usr/bin/env bash
# Benchmark database lifecycle: create | migrate | drop. Only ever touches so_bench_price
# on the local test container (127.0.0.1:5498).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
CONTAINER="so-checkout-af3-test"
DB="so_bench_price"
PORT="5498"

# DATABASE_URL = the one in .env with only the database name replaced.
base_url="$(grep -E '^DATABASE_URL=' "$ROOT/.env" | head -1 | cut -d= -f2-)"
base_url="${base_url%\"}"; base_url="${base_url#\"}"
BENCH_URL="$(printf '%s' "$base_url" | sed -E "s#(://[^/]+)/[^?]+#\1/$DB#")"

guard() {
  case "$BENCH_URL" in
    postgresql://*@127.0.0.1:$PORT/$DB\?*|postgresql://*@127.0.0.1:$PORT/$DB) ;;
    *) echo "refusing: URL is not 127.0.0.1:$PORT/$DB" >&2; exit 1;;
  esac
}
guard

case "${1:-}" in
  create)
    docker exec "$CONTAINER" psql -U so -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE $DB"
    ;;
  migrate)
    cd "$ROOT" && DATABASE_URL="$BENCH_URL" npx prisma migrate deploy
    ;;
  drop)
    docker exec "$CONTAINER" psql -U so -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)"
    ;;
  url) # for run.sh
    echo "$BENCH_URL"
    ;;
  *) echo "usage: db.sh create|migrate|drop" >&2; exit 2;;
esac
