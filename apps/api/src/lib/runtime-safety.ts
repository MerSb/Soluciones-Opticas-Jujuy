// Startup safety barrier (docs/PRUEBAS_MERCADOPAGO_AISLADO.md §3).
//
// The isolated test environment must never use production credentials or
// the production database, and the real store must never run on test
// payments. None of that can be told from APP_ENV (production itself runs
// with APP_ENV=staging) nor from the Mercado Pago token: test and
// production access tokens both start with "APP_USR", and Mercado Pago
// documents no way to ask which kind a token is (GET /users/me is not in
// its API reference and answers 403 to the test credentials of a Checkout
// Pro Orders application). So the API refuses to start unless these agree:
//
//   1. explicit switches — SANDBOX_MODE and PAYMENTS_MODE (static checks).
//      PAYMENTS_MODE=live is refused in this version.
//   2. the database itself — a sandbox database carries a marker written
//      once, only on an empty database (readDatabaseMarker / sandbox-init).
//   3. the token's identity, pinned by a person (static checks):
//      MERCADOPAGO_TEST_TOKEN_SHA256 must be the SHA-256 of the token
//      loaded (copied from the "Prueba" tab), and
//      MERCADOPAGO_FORBIDDEN_TOKEN_SHA256 the SHA-256 of the application's
//      production token — or PRODUCCION_NO_ACTIVADA while production is not
//      activated. The token is refused if it is the forbidden one.
//   4. access, not kind — only when everything above passed (so a refused
//      token is never sent anywhere), GET /v1/orders/<an id that does not
//      exist> must answer 404 order_not_found. That proves the token can
//      use Orders; it does NOT prove it is a test token — layer 3 does.
//
// Pure on purpose: no env import, no global client. server.ts and the
// sandbox scripts pass in what they have; tests pass in fakes. Messages
// never include a secret, a token, a hash or a connection string.

import { createHash, timingSafeEqual } from "node:crypto";

export const SANDBOX_DATABASE_MARKER = "soluciones-opticas:sandbox";

/** Hosts of the real storefront. A sandbox must never send buyers there
 * (Checkout Pro return URLs) nor accept requests from there (CORS). */
const PRODUCTION_WEB_HOSTS = [
  "solucionesopticas.com.ar",
  "soluciones-opticas-jujuy-web.vercel.app",
];

/** An order id that cannot exist: probing it creates and charges nothing. */
export const MERCADOPAGO_ORDERS_PROBE_URL =
  "https://api.mercadopago.com/v1/orders/ORD00000000000000000000000000";
const PROBE_TIMEOUT_MS = 10_000;

/** Declared value of MERCADOPAGO_FORBIDDEN_TOKEN_SHA256 while the Mercado
 * Pago application has no production credentials at all. A person's
 * statement, not something Mercado Pago confirms: review it the day
 * production is activated. */
export const PRODUCTION_NOT_ACTIVATED = "PRODUCCION_NO_ACTIVADA";

const SHA256_HEX = /^[0-9a-f]{64}$/;

export interface SafetyConfig {
  NODE_ENV: "development" | "test" | "production";
  SANDBOX_MODE: "off" | "on";
  PAYMENTS_MODE: "off" | "test" | "live";
  MERCADOPAGO_ACCESS_TOKEN?: string | undefined;
  MERCADOPAGO_TEST_TOKEN_SHA256?: string | undefined;
  MERCADOPAGO_FORBIDDEN_TOKEN_SHA256?: string | undefined;
  MERCADOPAGO_WEBHOOK_SECRET?: string | undefined;
  PUBLIC_WEB_URL?: string | undefined;
  CORS_ORIGINS: readonly string[];
  CLOUDINARY_CLOUD_NAME?: string | undefined;
  CLOUDINARY_API_KEY?: string | undefined;
  CLOUDINARY_API_SECRET?: string | undefined;
  ARCA_MODE: "off" | "mock" | "homologacion";
  INVOICE_EMAIL_MODE?: "off" | "mock" | undefined;
  APP_ENV?: "development" | "staging" | "production" | undefined;
  BANK_TRANSFER_MODE?: "off" | "demo" | undefined;
  COMMERCIAL_CONDITIONS_DEMO?: "off" | "on" | undefined;
  ONLINE_ORDERS?: "off" | "on" | undefined;
}

export function isProductionWebHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return PRODUCTION_WEB_HOSTS.some((prod) => host === prod || host.endsWith(`.${prod}`));
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** Problems that need no network or database: the switches and URLs. */
export function staticSafetyProblems(config: SafetyConfig): string[] {
  const problems: string[] = [];
  const sandbox = config.SANDBOX_MODE === "on";
  const payments = config.PAYMENTS_MODE;

  if (payments !== "off" && !config.MERCADOPAGO_ACCESS_TOKEN) {
    problems.push(`PAYMENTS_MODE=${payments} requiere MERCADOPAGO_ACCESS_TOKEN.`);
  }
  if (payments === "live") {
    // Its old check (GET /users/me: a real account) cannot run with
    // Orders credentials. The real store gets its own controls first.
    problems.push(
      sandbox
        ? "El entorno de pruebas no acepta PAYMENTS_MODE=live."
        : "PAYMENTS_MODE=live no está habilitado en esta versión.",
    );
  }
  if (payments === "test" && !sandbox && config.NODE_ENV === "production") {
    // A real deployment on test payments would mark orders paid with no
    // money moving.
    problems.push(
      "PAYMENTS_MODE=test solo se permite en el entorno de pruebas (SANDBOX_MODE=on) o en desarrollo local.",
    );
  }
  // RF-14: simulated transfers and unverified installment conditions are for
  // the local demo only; never in a production-mode process.
  if (config.NODE_ENV === "production" || config.APP_ENV === "production") {
    if (config.BANK_TRANSFER_MODE === "demo") {
      problems.push("BANK_TRANSFER_MODE=demo no se permite en producción.");
    }
    if (config.COMMERCIAL_CONDITIONS_DEMO === "on") {
      problems.push("COMMERCIAL_CONDITIONS_DEMO=on no se permite en producción.");
    }
  }
  if (payments === "test" && config.MERCADOPAGO_ACCESS_TOKEN) {
    problems.push(...tokenIdentityProblems(config, config.MERCADOPAGO_ACCESS_TOKEN));
  }

  if (!sandbox) return problems;

  if (payments === "test") {
    if (!config.MERCADOPAGO_WEBHOOK_SECRET) {
      problems.push("PAYMENTS_MODE=test requiere MERCADOPAGO_WEBHOOK_SECRET.");
    }
    if (!config.PUBLIC_WEB_URL) {
      problems.push("PAYMENTS_MODE=test requiere PUBLIC_WEB_URL (la URL del Preview).");
    }
  }
  if (config.ARCA_MODE !== "off") {
    // The test environment shares the production code and never issues
    // invoices, not even simulated ones.
    problems.push("El entorno de pruebas requiere ARCA_MODE=off.");
  }
  if (config.INVOICE_EMAIL_MODE !== undefined && config.INVOICE_EMAIL_MODE !== "off") {
    problems.push("El entorno de pruebas requiere INVOICE_EMAIL_MODE=off.");
  }
  if (config.CLOUDINARY_CLOUD_NAME || config.CLOUDINARY_API_KEY || config.CLOUDINARY_API_SECRET) {
    // Production runs with APP_ENV=staging, so uploads from here would land
    // in the real store's folder: no Cloudinary credential at all.
    problems.push("El entorno de pruebas no puede tener variables CLOUDINARY_*.");
  }
  if (config.PUBLIC_WEB_URL) {
    const host = hostOf(config.PUBLIC_WEB_URL);
    if (!host || isProductionWebHost(host)) {
      problems.push("PUBLIC_WEB_URL apunta a la tienda real.");
    } else if (!config.PUBLIC_WEB_URL.startsWith("https://")) {
      problems.push("PUBLIC_WEB_URL debe ser https en el entorno de pruebas.");
    }
  }
  if (config.CORS_ORIGINS.some((origin) => isProductionWebHost(hostOf(origin) ?? origin))) {
    problems.push("CORS_ORIGINS incluye la tienda real.");
  }
  return problems;
}

// ─── Database marker ──────────────────────────────────────────────────

/** Minimal surface of PrismaClient used here (keeps this module pure). */
export interface RawQueryClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
}

/** The comment on the current database, or null. A database-level
 * comment is not part of any table, so the Prisma schema (identical to
 * production) is untouched. */
export async function readDatabaseMarker(db: RawQueryClient): Promise<string | null> {
  const rows = await db.$queryRawUnsafe<{ marker: string | null }[]>(
    "SELECT shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname = current_database()",
  );
  return rows[0]?.marker ?? null;
}

/** Number of tables in the public schema (0 = a brand-new database). */
export async function countPublicTables(db: RawQueryClient): Promise<number> {
  const rows = await db.$queryRawUnsafe<{ n: number }[]>(
    "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'",
  );
  return rows[0]?.n ?? 0;
}

export async function writeSandboxMarker(db: RawQueryClient): Promise<void> {
  await db.$executeRawUnsafe(
    `DO $$ BEGIN EXECUTE format('COMMENT ON DATABASE %I IS %L', current_database(), '${SANDBOX_DATABASE_MARKER}'); END $$;`,
  );
}

export type SandboxInitPlan =
  { action: "KEEP" } | { action: "MARK" } | { action: "REFUSE"; reason: string };

/** What `npm run sandbox:init` may do with a database. Only a brand-new
 * database (no tables at all) can become a sandbox: an unmarked database
 * with tables may be production, and is never touched. */
export function planSandboxInit(marker: string | null, publicTables: number): SandboxInitPlan {
  if (marker === SANDBOX_DATABASE_MARKER) return { action: "KEEP" };
  if (marker !== null) {
    return { action: "REFUSE", reason: "La base ya tiene otra marca: no es una base de pruebas." };
  }
  if (publicTables > 0) {
    return {
      action: "REFUSE",
      reason: `La base no tiene la marca de pruebas y ya tiene ${publicTables} tablas: puede ser producción. Solo se prepara una base nueva y vacía.`,
    };
  }
  return { action: "MARK" };
}

export function databaseProblems(config: SafetyConfig, marker: string | null): string[] {
  const marked = marker === SANDBOX_DATABASE_MARKER;
  if (config.SANDBOX_MODE === "on" && !marked) {
    return [
      "La base de datos no tiene la marca de entorno de pruebas: puede ser producción. Prepararla con `npm run sandbox:init` (solo sobre una base vacía).",
    ];
  }
  if (config.SANDBOX_MODE !== "on" && marked) {
    return ["Esta base es del entorno de pruebas: solo puede usarse con SANDBOX_MODE=on."];
  }
  return [];
}

// ─── Mercado Pago token identity (pinned by a person) ─────────────────

/** SHA-256 (hex) of the token as the API uses it: surrounding whitespace
 * removed. Compute the same locally with
 * `read -rs T && printf %s "$T" | sha256sum; unset T`. */
export function tokenSha256(token: string): string {
  return createHash("sha256").update(token.trim(), "utf8").digest("hex");
}

function normalizedHash(value: string | undefined): string | null {
  const hash = value?.trim().toLowerCase();
  return hash && SHA256_HEX.test(hash) ? hash : null;
}

function sameHash(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/** Layer 3: the token loaded is the one a person pinned from the "Prueba"
 * tab, and never the application's production token. Needs no network:
 * a token refused here is never sent to Mercado Pago. */
export function tokenIdentityProblems(config: SafetyConfig, token: string): string[] {
  const problems: string[] = [];
  const actual = tokenSha256(token);

  const pinnedRaw = config.MERCADOPAGO_TEST_TOKEN_SHA256;
  const pinned = normalizedHash(pinnedRaw);
  if (!pinnedRaw?.trim()) {
    problems.push(
      "PAYMENTS_MODE=test requiere MERCADOPAGO_TEST_TOKEN_SHA256 (SHA-256 del Access Token de la pestaña Prueba).",
    );
  } else if (!pinned) {
    problems.push("MERCADOPAGO_TEST_TOKEN_SHA256 no es un SHA-256 hexadecimal de 64 caracteres.");
  } else if (!sameHash(actual, pinned)) {
    problems.push(
      "MERCADOPAGO_ACCESS_TOKEN no es el token de prueba registrado en MERCADOPAGO_TEST_TOKEN_SHA256.",
    );
  }

  const forbiddenRaw = config.MERCADOPAGO_FORBIDDEN_TOKEN_SHA256?.trim();
  if (!forbiddenRaw) {
    problems.push(
      `PAYMENTS_MODE=test requiere MERCADOPAGO_FORBIDDEN_TOKEN_SHA256 (SHA-256 del Access Token de producción, o ${PRODUCTION_NOT_ACTIVATED}).`,
    );
  } else if (forbiddenRaw !== PRODUCTION_NOT_ACTIVATED) {
    const forbidden = normalizedHash(forbiddenRaw);
    if (!forbidden) {
      problems.push(
        `MERCADOPAGO_FORBIDDEN_TOKEN_SHA256 debe ser un SHA-256 hexadecimal de 64 caracteres o ${PRODUCTION_NOT_ACTIVATED}.`,
      );
    } else {
      if (sameHash(actual, forbidden)) {
        problems.push(
          "MERCADOPAGO_ACCESS_TOKEN es el token de PRODUCCIÓN: nunca se usa en pruebas.",
        );
      }
      if (pinned && sameHash(pinned, forbidden)) {
        problems.push(
          "El token de prueba registrado y el de producción prohibido son el mismo: se copiaron de la misma pestaña.",
        );
      }
    }
  }
  return problems;
}

/** Facts worth a line in the startup log that do not stop it. */
export function safetyWarnings(config: SafetyConfig): string[] {
  const warnings: string[] = [];
  if (
    config.PAYMENTS_MODE === "test" &&
    config.MERCADOPAGO_FORBIDDEN_TOKEN_SHA256?.trim() === PRODUCTION_NOT_ACTIVATED
  ) {
    warnings.push(
      `MERCADOPAGO_FORBIDDEN_TOKEN_SHA256=${PRODUCTION_NOT_ACTIVATED}: declarado sin credenciales de producción. Reemplazarlo por el SHA-256 del token de producción el día que se active.`,
    );
  }
  // RF-18: a pedido can be created but no payment can start. Not a barrier:
  // transfer-only demos and pre-launch checks are legitimate.
  if (config.ONLINE_ORDERS === "on" && config.PAYMENTS_MODE === "off") {
    warnings.push(
      "ONLINE_ORDERS=on con PAYMENTS_MODE=off: se aceptan pedidos pero no se puede iniciar ningún pago online.",
    );
  }
  return warnings;
}

// ─── Mercado Pago access probe ────────────────────────────────────────

export type FetchLike = (
  url: string,
  init: { method: "GET"; headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown> }>;

function errorCodes(body: unknown): string[] {
  const errors = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errors)) return [];
  return errors
    .map((error) => (error as { code?: unknown } | null)?.code)
    .filter((code): code is string => typeof code === "string");
}

/** Layer 4: the token can use the Orders API. Asks for an order that cannot
 * exist; only "404 order_not_found" passes. It does not tell a test token
 * from a production one (Mercado Pago gives no such answer): that is the
 * pinned identity's job. Fails closed on anything else. */
export async function ordersAccessProblems(
  accessToken: string,
  fetchImpl: FetchLike,
): Promise<string[]> {
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetchImpl(MERCADOPAGO_ORDERS_PROBE_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch {
    return ["No se pudo consultar a Mercado Pago para comprobar el acceso del token a Orders."];
  }
  const body = await response.json().catch(() => null);
  if (response.status === 404 && errorCodes(body).includes("order_not_found")) return [];
  const codes = errorCodes(body)
    .map((code) => code.replace(/[^A-Za-z0-9_]/g, "").slice(0, 60))
    .filter(Boolean)
    .slice(0, 3);
  return [
    `El token no pasó la comprobación de acceso a Orders de Mercado Pago (HTTP ${response.status}${
      codes.length ? `, ${codes.join(", ")}` : ""
    }; se esperaba 404 order_not_found).`,
  ];
}

// ─── Whole check ──────────────────────────────────────────────────────

export interface SafetyDeps {
  db: RawQueryClient;
  fetchImpl: FetchLike;
}

/** Every problem found, in order; empty = safe to start. Never throws:
 * a check that cannot run is itself a problem. Mercado Pago is contacted
 * only when every other check passed. */
export async function runtimeSafetyProblems(
  config: SafetyConfig,
  deps: SafetyDeps,
): Promise<string[]> {
  const problems = staticSafetyProblems(config);

  try {
    problems.push(...databaseProblems(config, await readDatabaseMarker(deps.db)));
  } catch {
    problems.push("No se pudo leer la marca de la base de datos.");
  }

  if (problems.length === 0 && config.PAYMENTS_MODE === "test" && config.MERCADOPAGO_ACCESS_TOKEN) {
    problems.push(...(await ordersAccessProblems(config.MERCADOPAGO_ACCESS_TOKEN, deps.fetchImpl)));
  }
  return problems;
}
