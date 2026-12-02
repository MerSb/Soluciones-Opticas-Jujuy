# Benchmark: precio efectivo en el listado (orden por precio)

Analisis reproducible. No cambia el producto: importa codigo de `apps/api/src` en modo lectura y trabaja
solo sobre la base `so_bench_price` (PostgreSQL 18, contenedor `so-checkout-af3-test`, 127.0.0.1:5498).
Todos los scripts abortan si `DATABASE_URL` no es `127.0.0.1:5498/so_bench_price`.

## Pasos

```bash
cd scripts/bench/effective-price
./db.sh create                  # CREATE DATABASE so_bench_price
./db.sh migrate                 # prisma migrate deploy (desde la raiz del worktree)
./run.sh seed.ts all on         # 20 marcas, 4 categorias, 1.200 productos, ~3.900 variantes, 11 promociones
./run.sh parity.ts              # B/C/D vs listingPriceFor, MODEL_CODE JS vs SQL, recorridos completos
./run.sh consistency.ts         # cambios sin aviso: se refleja en el siguiente request? (~8 min)
./run.sh bench.ts               # casos x alternativas x promos on/off, caliente y fria (~15 min); correr dos veces
./db.sh drop                    # DROP DATABASE so_bench_price
```

`run.sh` toma `DATABASE_URL` de `.env` cambiando solo el nombre de la base y lanza
`node --env-file=.env --import tsx <script>` (el entorno pisa al `--env-file`).
Opciones de `bench.ts`: `--quick` (pocas muestras) y `--only=A_memoria,B_sql_lateral`.
Resultados crudos: `docs/audits/precio-efectivo/resultados/` (`parity-*.json`, `consistency-*.json`,
`bench-*.json|md`, `explain-B-*.txt`).

## Archivos

- `common.ts`: guarda de base, PrismaClient intercambiable (proxy en `globalThis.__prisma`), contador de consultas, percentiles, PRNG.
- `seed-lib.ts`, `seed.ts`: datos deterministas (semilla fija) y promociones P1..P11 (`promos on|off`; off = todas PAUSED).
- `listing-sql.ts`: condiciones de busqueda y colores copiadas literalmente de `products.service.ts` (no exportadas alli).
- `oracle.ts`: oraculo = `listingPriceFor` sobre todos los productos publicables.
- `alts.ts`: alternativas `baseline`, `baseline_mini`, `A_memoria`, `B_sql_lateral`, `B_indice`, `C_proyeccion`, `C_vista`, `D_cache`, `D_cache_huella`.
- `parity.ts`, `consistency.ts`, `bench.ts`: los tres experimentos.

## Metrica

- Latencia = `performance.now()` alrededor de `await request(app).get('/api/products?...limit=12')` (supertest, en proceso:
  incluye middleware, validacion, SQL, armado de la pagina y serializacion; no incluye red ni TLS).
- Caliente: 3 requests de calentamiento descartados y 40 muestras secuenciales. Fria: 10 repeticiones; en cada una se invalida
  cache/proyeccion y se crea un `PrismaClient` nuevo (motor y conexiones nuevos), y se mide la primera request.
- Percentil por rango mas cercano: el elemento `ceil(p*n)` de la muestra ordenada (p50 y p95; con n=40, p95 es la muestra 38).
- Consultas por request = eventos `query` de Prisma durante el request (media y maximo; sin BEGIN/COMMIT).
- `loadavg` (os.loadavg, 1 min) al inicio y al final de cada caso: la maquina es compartida, los numeros absolutos dependen de la carga.
- El logger de requests de la app se silencia (console.log) para que la salida no entre en la medicion.

## Decisiones y limites

- Las alternativas se montan en una mini app express con el mismo `validateQuery`; `baseline` usa `createApp()`. `baseline_mini`
  (servicio real en la mini app) separa el costo del middleware de la app completa.
- Las alternativas A..D solo reemplazan `sort=price_asc|price_desc`; otros ordenes delegan en `listProducts`.
- Desempate por nombre con `COLLATE "C"` (y comparacion por unidades de codigo en JS) para que SQL y memoria ordenen igual; no se soporta el filtro `shape`.
- La pagina se arma con una copia local de `attachListingExtras` (identica para todas las alternativas).
- `C_vista` no conoce el tiempo (la vista usa `now()` al refrescar): solo se refresca por evento.
- Si hay promociones MODEL_CODE activas, B calcula el codigo de modelo con `regexp_match` (misma expresion que `lib/model-code.ts`);
  si no las hay, se salta ese calculo.
