#!/usr/bin/env bash
# Runs a TypeScript script of this folder against so_bench_price: ./run.sh seed.ts all
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
export DATABASE_URL="$("$HERE/db.sh" url)"   # the environment wins over --env-file
cd "$ROOT"
script="$1"; shift
exec node --env-file="$ROOT/.env" --import tsx "$HERE/$script" "$@"
