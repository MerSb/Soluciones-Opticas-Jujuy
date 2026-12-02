import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../../src/lib/prisma.js";
import {
  countPublicTables,
  databaseProblems,
  isProductionWebHost,
  MERCADOPAGO_ORDERS_PROBE_URL,
  ordersAccessProblems,
  planSandboxInit,
  PRODUCTION_NOT_ACTIVATED,
  readDatabaseMarker,
  runtimeSafetyProblems,
  safetyWarnings,
  SANDBOX_DATABASE_MARKER,
  staticSafetyProblems,
  tokenIdentityProblems,
  tokenSha256,
  writeSandboxMarker,
  type FetchLike,
  type SafetyConfig,
} from "../../src/lib/runtime-safety.js";

// The startup barrier (docs/PRUEBAS_MERCADOPAGO_AISLADO.md §5): the
// isolated test environment never runs on production credentials or the
// production database, and the real store never runs on test payments.

const TOKEN = "APP_USR-0000000000000000-000000-ffffffffffffffffffffffffffffffff-000000000";
/** A different fictitious token, standing for the application's production one. */
const PRODUCTION_TOKEN =
  "APP_USR-1111111111111111-111111-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee-111111111";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const TOKEN_HASH = sha256(TOKEN);
const PRODUCTION_HASH = sha256(PRODUCTION_TOKEN);

/** Production as it is today: nothing switched on. */
const PRODUCTION: SafetyConfig = {
  NODE_ENV: "production",
  SANDBOX_MODE: "off",
  PAYMENTS_MODE: "off",
  CORS_ORIGINS: ["https://www.solucionesopticas.com.ar"],
  ARCA_MODE: "off",
};

/** The isolated test environment, correctly configured. */
const SANDBOX: SafetyConfig = {
  NODE_ENV: "production",
  SANDBOX_MODE: "on",
  PAYMENTS_MODE: "test",
  MERCADOPAGO_ACCESS_TOKEN: TOKEN,
  MERCADOPAGO_TEST_TOKEN_SHA256: TOKEN_HASH,
  MERCADOPAGO_FORBIDDEN_TOKEN_SHA256: PRODUCTION_HASH,
  MERCADOPAGO_WEBHOOK_SECRET: "webhook-secret",
  PUBLIC_WEB_URL: "https://pruebas-git-rama.vercel.app",
  CORS_ORIGINS: ["https://pruebas-git-rama.vercel.app"],
  ARCA_MODE: "off",
};

/** Mercado Pago answering the Orders probe with `status` and `body`, and
 * recording every call. */
function fakeMercadoPago(status = 404, body: unknown = { errors: [{ code: "order_not_found" }] }) {
  const calls: Parameters<FetchLike>[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push([url, init]);
    return { status, json: async () => body };
  };
  return { calls, fetchImpl };
}

/** Every text a check produced must be free of the token and its hashes. */
function expectNoSecrets(problems: string[]) {
  for (const text of problems) {
    for (const secret of [TOKEN, PRODUCTION_TOKEN, TOKEN_HASH, PRODUCTION_HASH]) {
      expect(text).not.toContain(secret);
    }
  }
}

describe("static switches", () => {
  it("production as it is today starts", () => {
    expect(staticSafetyProblems(PRODUCTION)).toEqual([]);
  });

  it("the sandbox, correctly configured, starts", () => {
    expect(staticSafetyProblems(SANDBOX)).toEqual([]);
  });

  it("test payments are refused on a real deployment without the sandbox switch", () => {
    const problems = staticSafetyProblems({
      ...PRODUCTION,
      PAYMENTS_MODE: "test",
      MERCADOPAGO_ACCESS_TOKEN: TOKEN,
    });
    expect(problems.join(" ")).toMatch(/solo se permite en el entorno de pruebas/);
  });

  it("test payments are allowed in local development", () => {
    expect(
      staticSafetyProblems({
        ...PRODUCTION,
        NODE_ENV: "development",
        PAYMENTS_MODE: "test",
        MERCADOPAGO_ACCESS_TOKEN: TOKEN,
        MERCADOPAGO_TEST_TOKEN_SHA256: TOKEN_HASH,
        MERCADOPAGO_FORBIDDEN_TOKEN_SHA256: PRODUCTION_NOT_ACTIVATED,
      }),
    ).toEqual([]);
  });

  it("payments switched on without a token are refused", () => {
    expect(staticSafetyProblems({ ...PRODUCTION, PAYMENTS_MODE: "live" }).join(" ")).toMatch(
      /requiere MERCADOPAGO_ACCESS_TOKEN/,
    );
  });

  it("the sandbox refuses live payments", () => {
    expect(staticSafetyProblems({ ...SANDBOX, PAYMENTS_MODE: "live" }).join(" ")).toMatch(
      /no acepta PAYMENTS_MODE=live/,
    );
  });

  it("live payments are refused in this version, even fully configured (C5)", () => {
    const problems = staticSafetyProblems({
      ...PRODUCTION,
      PAYMENTS_MODE: "live",
      MERCADOPAGO_ACCESS_TOKEN: TOKEN,
      MERCADOPAGO_WEBHOOK_SECRET: "webhook-secret",
      PUBLIC_WEB_URL: "https://www.solucionesopticas.com.ar",
    });
    expect(problems.join(" ")).toMatch(/PAYMENTS_MODE=live no está habilitado/);
  });

  it("the sandbox in test mode needs the webhook secret and its own web URL", () => {
    const problems = staticSafetyProblems({
      ...SANDBOX,
      MERCADOPAGO_WEBHOOK_SECRET: undefined,
      PUBLIC_WEB_URL: undefined,
    });
    expect(problems).toHaveLength(2);
  });

  it.each(["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"] as const)(
    "the sandbox refuses %s, even alone",
    (name) => {
      expect(staticSafetyProblems({ ...SANDBOX, [name]: "x" }).join(" ")).toMatch(/CLOUDINARY_/);
    },
  );

  it.each([
    "https://www.solucionesopticas.com.ar",
    "https://solucionesopticas.com.ar",
    "https://soluciones-opticas-jujuy-web.vercel.app",
  ])("the sandbox never returns buyers to the real store (%s)", (url) => {
    expect(staticSafetyProblems({ ...SANDBOX, PUBLIC_WEB_URL: url }).join(" ")).toMatch(
      /tienda real/,
    );
    expect(staticSafetyProblems({ ...SANDBOX, CORS_ORIGINS: [url] }).join(" ")).toMatch(
      /tienda real/,
    );
  });

  it("the sandbox web URL must be https", () => {
    expect(
      staticSafetyProblems({ ...SANDBOX, PUBLIC_WEB_URL: "http://pruebas.example.test" }).join(" "),
    ).toMatch(/https/);
  });

  it("recognizes the real store's hosts, not look-alikes", () => {
    expect(isProductionWebHost("WWW.SolucionesOpticas.com.ar")).toBe(true);
    expect(isProductionWebHost("solucionesopticas.com.ar.")).toBe(true);
    expect(isProductionWebHost("solucionesopticas.com.ar.example.test")).toBe(false);
    expect(isProductionWebHost("no-solucionesopticas.com.ar")).toBe(false);
  });
});

describe("invoicing stays off in the test environment", () => {
  it.each(["mock", "homologacion"] as const)("sandbox with ARCA_MODE=%s is a problem", (mode) => {
    expect(staticSafetyProblems({ ...SANDBOX, ARCA_MODE: mode })).toContain(
      "El entorno de pruebas requiere ARCA_MODE=off.",
    );
  });

  it("sandbox with INVOICE_EMAIL_MODE=mock is a problem", () => {
    expect(staticSafetyProblems({ ...SANDBOX, INVOICE_EMAIL_MODE: "mock" })).toContain(
      "El entorno de pruebas requiere INVOICE_EMAIL_MODE=off.",
    );
  });

  it("sandbox with both off raises neither", () => {
    const problems = staticSafetyProblems({
      ...SANDBOX,
      ARCA_MODE: "off",
      INVOICE_EMAIL_MODE: "off",
    });
    expect(problems.filter((p) => /ARCA_MODE|INVOICE_EMAIL_MODE/.test(p))).toEqual([]);
  });

  it("production outside the sandbox raises no ARCA/invoice problem for homologacion + mock", () => {
    const problems = staticSafetyProblems({
      ...PRODUCTION,
      ARCA_MODE: "homologacion",
      INVOICE_EMAIL_MODE: "mock",
    });
    expect(problems.filter((p) => /ARCA_MODE|INVOICE_EMAIL_MODE/.test(p))).toEqual([]);
  });

  it("outside the sandbox, mock invoicing stays allowed (development)", () => {
    const development: SafetyConfig = {
      NODE_ENV: "development",
      SANDBOX_MODE: "off",
      PAYMENTS_MODE: "off",
      CORS_ORIGINS: ["http://localhost:5173"],
      ARCA_MODE: "mock",
      INVOICE_EMAIL_MODE: "mock",
    };
    expect(staticSafetyProblems(development)).toEqual([]);
  });
});

describe("RF-14 demo switches never reach production", () => {
  it("refuses BANK_TRANSFER_MODE=demo and COMMERCIAL_CONDITIONS_DEMO=on when NODE_ENV or APP_ENV is production", () => {
    for (const where of [
      { NODE_ENV: "production" as const },
      { NODE_ENV: "development" as const, APP_ENV: "production" as const },
    ]) {
      const problems = staticSafetyProblems({
        ...PRODUCTION,
        ...where,
        BANK_TRANSFER_MODE: "demo",
        COMMERCIAL_CONDITIONS_DEMO: "on",
      });
      expect(problems.some((p) => p.includes("BANK_TRANSFER_MODE=demo"))).toBe(true);
      expect(problems.some((p) => p.includes("COMMERCIAL_CONDITIONS_DEMO=on"))).toBe(true);
    }
  });

  it("accepts them in local development, and the defaults (off) everywhere", () => {
    const local = {
      ...PRODUCTION,
      NODE_ENV: "development" as const,
      APP_ENV: "development" as const,
    };
    expect(
      staticSafetyProblems({
        ...local,
        BANK_TRANSFER_MODE: "demo",
        COMMERCIAL_CONDITIONS_DEMO: "on",
      }),
    ).toEqual([]);
    expect(
      staticSafetyProblems({
        ...PRODUCTION,
        BANK_TRANSFER_MODE: "off",
        COMMERCIAL_CONDITIONS_DEMO: "off",
      }),
    ).toEqual([]);
  });
});

describe("database marker", () => {
  it("the sandbox needs the marker; production must not have it", () => {
    expect(databaseProblems(SANDBOX, SANDBOX_DATABASE_MARKER)).toEqual([]);
    expect(databaseProblems(SANDBOX, null).join(" ")).toMatch(/puede ser producción/);
    expect(databaseProblems(SANDBOX, "otra cosa")).toHaveLength(1);
    expect(databaseProblems(PRODUCTION, null)).toEqual([]);
    expect(databaseProblems(PRODUCTION, SANDBOX_DATABASE_MARKER).join(" ")).toMatch(
      /SANDBOX_MODE=on/,
    );
  });

  it("sandbox:init marks only a brand-new database and never touches one with tables", () => {
    expect(planSandboxInit(null, 0)).toEqual({ action: "MARK" });
    expect(planSandboxInit(SANDBOX_DATABASE_MARKER, 30)).toEqual({ action: "KEEP" });
    expect(planSandboxInit(null, 1)).toMatchObject({ action: "REFUSE" });
    expect(planSandboxInit(null, 30)).toMatchObject({ action: "REFUSE" });
    expect(planSandboxInit("otra cosa", 0)).toMatchObject({ action: "REFUSE" });
  });

  describe("against a real Postgres", () => {
    let before: string | null = null;
    afterAll(async () => {
      // Leave the database exactly as it was.
      await prisma.$executeRawUnsafe(
        before === null
          ? "DO $$ BEGIN EXECUTE format('COMMENT ON DATABASE %I IS NULL', current_database()); END $$;"
          : `DO $$ BEGIN EXECUTE format('COMMENT ON DATABASE %I IS %L', current_database(), '${before.replaceAll("'", "''")}'); END $$;`,
      );
    });

    it("writes and reads the marker as a database comment, outside every table", async () => {
      before = await readDatabaseMarker(prisma);
      const tables = await countPublicTables(prisma);
      expect(tables).toBeGreaterThan(0);
      await writeSandboxMarker(prisma);
      expect(await readDatabaseMarker(prisma)).toBe(SANDBOX_DATABASE_MARKER);
      expect(await countPublicTables(prisma)).toBe(tables);
    });
  });
});

describe("pinned token identity (C1, C2)", () => {
  it("the pinned test token, with production declared not activated, passes", () => {
    expect(
      tokenIdentityProblems(
        { ...SANDBOX, MERCADOPAGO_FORBIDDEN_TOKEN_SHA256: PRODUCTION_NOT_ACTIVATED },
        TOKEN,
      ),
    ).toEqual([]);
    expect(tokenIdentityProblems(SANDBOX, TOKEN)).toEqual([]);
  });

  it("hashes the token without surrounding whitespace, and accepts uppercase hex pins", () => {
    expect(tokenSha256(` ${TOKEN}\n`)).toBe(TOKEN_HASH);
    expect(
      tokenIdentityProblems(
        { ...SANDBOX, MERCADOPAGO_TEST_TOKEN_SHA256: TOKEN_HASH.toUpperCase() },
        TOKEN,
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "missing test pin",
      { MERCADOPAGO_TEST_TOKEN_SHA256: undefined },
      /requiere MERCADOPAGO_TEST_TOKEN_SHA256/,
    ],
    [
      "blank test pin",
      { MERCADOPAGO_TEST_TOKEN_SHA256: "  " },
      /requiere MERCADOPAGO_TEST_TOKEN_SHA256/,
    ],
    ["malformed test pin", { MERCADOPAGO_TEST_TOKEN_SHA256: "abc123" }, /no es un SHA-256/],
    [
      "test pin of another token",
      { MERCADOPAGO_TEST_TOKEN_SHA256: sha256("otro") },
      /no es el token de prueba registrado/,
    ],
    [
      "missing forbidden hash",
      { MERCADOPAGO_FORBIDDEN_TOKEN_SHA256: undefined },
      /requiere MERCADOPAGO_FORBIDDEN_TOKEN_SHA256/,
    ],
    [
      "malformed forbidden hash",
      { MERCADOPAGO_FORBIDDEN_TOKEN_SHA256: "produccion_no_activada" },
      /debe ser un SHA-256/,
    ],
  ] as const)("refuses a %s", (_label, override, message) => {
    const problems = tokenIdentityProblems({ ...SANDBOX, ...override }, TOKEN);
    expect(problems.join(" ")).toMatch(message);
    expectNoSecrets(problems);
  });

  it("refuses the production token even when someone also pinned it as the test token", () => {
    const problems = tokenIdentityProblems(
      { ...SANDBOX, MERCADOPAGO_TEST_TOKEN_SHA256: PRODUCTION_HASH },
      PRODUCTION_TOKEN,
    );
    expect(problems.join(" ")).toMatch(/token de PRODUCCIÓN/);
    expect(problems.join(" ")).toMatch(/misma pestaña/);
    expectNoSecrets(problems);
  });

  it("refuses the production token loaded in place of the pinned test token", () => {
    const problems = tokenIdentityProblems(SANDBOX, PRODUCTION_TOKEN);
    expect(problems.join(" ")).toMatch(/no es el token de prueba registrado/);
    expect(problems.join(" ")).toMatch(/token de PRODUCCIÓN/);
    expectNoSecrets(problems);
  });

  it("is part of the static checks for every test-mode deployment, local development included", () => {
    expect(
      staticSafetyProblems({ ...SANDBOX, MERCADOPAGO_TEST_TOKEN_SHA256: undefined }).join(" "),
    ).toMatch(/MERCADOPAGO_TEST_TOKEN_SHA256/);
    expect(
      staticSafetyProblems({
        ...PRODUCTION,
        NODE_ENV: "development",
        PAYMENTS_MODE: "test",
        MERCADOPAGO_ACCESS_TOKEN: TOKEN,
      }),
    ).toHaveLength(2);
  });

  it("payments off ignore the pins entirely", () => {
    expect(
      staticSafetyProblems({
        ...SANDBOX,
        PAYMENTS_MODE: "off",
        MERCADOPAGO_TEST_TOKEN_SHA256: "x",
      }),
    ).toEqual([]);
  });

  it("warns, without stopping, while production is declared not activated", () => {
    expect(
      safetyWarnings({
        ...SANDBOX,
        MERCADOPAGO_FORBIDDEN_TOKEN_SHA256: PRODUCTION_NOT_ACTIVATED,
      }).join(" "),
    ).toMatch(/PRODUCCION_NO_ACTIVADA/);
    expect(safetyWarnings(SANDBOX)).toEqual([]);
    expect(safetyWarnings(PRODUCTION)).toEqual([]);
  });

  it("RF-18: ONLINE_ORDERS=on with payments off warns, and is never a startup problem", () => {
    const config = { ...PRODUCTION, PAYMENTS_MODE: "off" as const, ONLINE_ORDERS: "on" as const };
    expect(safetyWarnings(config).join(" ")).toMatch(/ONLINE_ORDERS=on con PAYMENTS_MODE=off/);
    expect(staticSafetyProblems(config)).toEqual([]);
    expect(safetyWarnings({ ...config, ONLINE_ORDERS: "off" })).toEqual([]);
    expect(safetyWarnings({ ...config, PAYMENTS_MODE: "test" })).toEqual([]);
  });
});

describe("Orders access probe (C3)", () => {
  it("asks once, with GET and the token as a bearer, for an order that cannot exist", async () => {
    const mp = fakeMercadoPago();
    expect(await ordersAccessProblems(TOKEN, mp.fetchImpl)).toEqual([]);
    expect(mp.calls).toHaveLength(1);
    const [url, init] = mp.calls[0]!;
    expect(url).toBe(MERCADOPAGO_ORDERS_PROBE_URL);
    expect(init.method).toBe("GET");
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(Object.keys(init)).not.toContain("body");
  });

  it.each([
    ["200 (the probe order exists)", 200, { id: "ORD00000000000000000000000000" }],
    ["401 invalid_credentials", 401, { errors: [{ code: "invalid_credentials" }] }],
    [
      "403 PA_UNAUTHORIZED_RESULT_FROM_POLICIES",
      403,
      { errors: [{ code: "PA_UNAUTHORIZED_RESULT_FROM_POLICIES" }] },
    ],
    ["404 with another code", 404, { errors: [{ code: "not_found" }] }],
    ["404 without a body", 404, null],
    ["429", 429, { errors: [{ code: "too_many_requests" }] }],
    ["500", 500, { errors: [{ code: "internal_error" }] }],
  ] as const)("fails closed on %s", async (_label, status, body) => {
    const problems = await ordersAccessProblems(TOKEN, fakeMercadoPago(status, body).fetchImpl);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`HTTP ${status}`));
    expectNoSecrets(problems);
  });

  it("fails closed on a body that is not JSON, a timeout or a network error, never echoing the token", async () => {
    const failures: FetchLike[] = [
      async () => ({ status: 404, json: async () => Promise.reject(new Error("not json")) }),
      async () => Promise.reject(new DOMException("timeout", "TimeoutError")),
      async () => Promise.reject(new Error(`network down for ${TOKEN}`)),
    ];
    for (const fetchImpl of failures) {
      const problems = await ordersAccessProblems(TOKEN, fetchImpl);
      expect(problems).toHaveLength(1);
      expectNoSecrets(problems);
    }
  });

  it("never echoes what Mercado Pago sends back beyond a short error code", async () => {
    const problems = await ordersAccessProblems(
      TOKEN,
      fakeMercadoPago(403, { errors: [{ code: `x"><script>${TOKEN}`, message: TOKEN }] }).fetchImpl,
    );
    expectNoSecrets(problems);
    expect(problems[0]).not.toMatch(/[<>"]/);
  });
});

describe("whole startup check", () => {
  const markerDb = (marker: string | null) => ({
    $queryRawUnsafe: async <T>(query: string) =>
      (query.includes("shobj_description") ? [{ marker }] : [{ n: 0 }]) as T,
    $executeRawUnsafe: async () => 0,
  });

  it("a correct sandbox starts after one Orders probe", async () => {
    const mp = fakeMercadoPago();
    const problems = await runtimeSafetyProblems(SANDBOX, {
      db: markerDb(SANDBOX_DATABASE_MARKER),
      fetchImpl: mp.fetchImpl,
    });
    expect(problems).toEqual([]);
    expect(mp.calls).toHaveLength(1);
  });

  it("never calls /users/me", async () => {
    const mp = fakeMercadoPago();
    await runtimeSafetyProblems(SANDBOX, {
      db: markerDb(SANDBOX_DATABASE_MARKER),
      fetchImpl: mp.fetchImpl,
    });
    expect(mp.calls.map(([url]) => url).join(" ")).not.toMatch(/users\/me/);
  });

  it("the production token never reaches Mercado Pago: refused before the probe", async () => {
    const mp = fakeMercadoPago();
    const problems = await runtimeSafetyProblems(
      { ...SANDBOX, MERCADOPAGO_ACCESS_TOKEN: PRODUCTION_TOKEN },
      { db: markerDb(SANDBOX_DATABASE_MARKER), fetchImpl: mp.fetchImpl },
    );
    expect(problems.join(" ")).toMatch(/token de PRODUCCIÓN/);
    expect(mp.calls).toHaveLength(0);
    expectNoSecrets(problems);
  });

  it.each([
    ["an unmarked database (production)", SANDBOX, null],
    ["Cloudinary credentials", { ...SANDBOX, CLOUDINARY_API_KEY: "k" }, SANDBOX_DATABASE_MARKER],
    [
      "a real-store return URL",
      { ...SANDBOX, PUBLIC_WEB_URL: "https://www.solucionesopticas.com.ar" },
      SANDBOX_DATABASE_MARKER,
    ],
    [
      "no test pin",
      { ...SANDBOX, MERCADOPAGO_TEST_TOKEN_SHA256: undefined },
      SANDBOX_DATABASE_MARKER,
    ],
  ] as const)("does not start, and does not probe, with %s", async (_label, config, marker) => {
    const mp = fakeMercadoPago();
    const problems = await runtimeSafetyProblems(config, {
      db: markerDb(marker),
      fetchImpl: mp.fetchImpl,
    });
    expect(problems.length).toBeGreaterThan(0);
    expect(mp.calls).toHaveLength(0);
  });

  it("does not start when the Orders probe is refused (403)", async () => {
    const problems = await runtimeSafetyProblems(SANDBOX, {
      db: markerDb(SANDBOX_DATABASE_MARKER),
      fetchImpl: fakeMercadoPago(403, {
        errors: [{ code: "PA_UNAUTHORIZED_RESULT_FROM_POLICIES" }],
      }).fetchImpl,
    });
    expect(problems.join(" ")).toMatch(/HTTP 403/);
  });

  it("does not start when the database cannot be read", async () => {
    const mp = fakeMercadoPago();
    const problems = await runtimeSafetyProblems(SANDBOX, {
      db: {
        $queryRawUnsafe: async () => Promise.reject(new Error("down")),
        $executeRawUnsafe: async () => 0,
      },
      fetchImpl: mp.fetchImpl,
    });
    expect(problems.join(" ")).toMatch(/marca de la base/);
    expect(mp.calls).toHaveLength(0);
  });

  it("does not start when Mercado Pago does not answer", async () => {
    const problems = await runtimeSafetyProblems(SANDBOX, {
      db: markerDb(SANDBOX_DATABASE_MARKER),
      fetchImpl: async () => Promise.reject(new Error("down")),
    });
    expect(problems).toHaveLength(1);
  });

  it("the sandbox with payments off starts without contacting Mercado Pago", async () => {
    const mp = fakeMercadoPago();
    const problems = await runtimeSafetyProblems(
      { ...SANDBOX, PAYMENTS_MODE: "off" },
      { db: markerDb(SANDBOX_DATABASE_MARKER), fetchImpl: mp.fetchImpl },
    );
    expect(problems).toEqual([]);
    expect(mp.calls).toHaveLength(0);
  });

  it("production as it is today never calls Mercado Pago at startup", async () => {
    const mp = fakeMercadoPago();
    const problems = await runtimeSafetyProblems(PRODUCTION, {
      db: markerDb(null),
      fetchImpl: mp.fetchImpl,
    });
    expect(problems).toEqual([]);
    expect(mp.calls).toHaveLength(0);
  });

  it("live payments do not start and do not contact Mercado Pago (C5)", async () => {
    const mp = fakeMercadoPago();
    const problems = await runtimeSafetyProblems(
      { ...PRODUCTION, PAYMENTS_MODE: "live", MERCADOPAGO_ACCESS_TOKEN: TOKEN },
      { db: markerDb(null), fetchImpl: mp.fetchImpl },
    );
    expect(problems.join(" ")).toMatch(/no está habilitado/);
    expect(mp.calls).toHaveLength(0);
  });
});
