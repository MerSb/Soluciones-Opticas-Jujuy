import { z } from "zod";

// Fails fast with a clear message at startup rather than a cryptic
// downstream error the first time a missing var is actually used.
const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  PORT: z.coerce.number().int().positive().default(3001),
  // "development" | "test" | "production" only — this is the value
  // Node/Express/npm tooling itself keys production-mode behavior off
  // of, so staging deploys still set NODE_ENV=production (a staging
  // deployment IS a production-mode run of the server, just against
  // different data/domain). APP_ENV below is the actual environment
  // label — kept separate rather than widening this enum to "staging",
  // per docs/ENVIRONMENT.md's explicit reasoning.
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_ENV: z.enum(["development", "staging", "production"]).default("development"),
  // Comma-separated list of allowed origins. No wildcard default — see
  // docs/API.md "CORS" for why "*" is never assumed.
  CORS_ORIGINS: z
    .string()
    .default("http://localhost:5173")
    .transform((value) =>
      value
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  // Required in every environment, including local dev — a short/missing
  // secret fails fast here rather than producing forgeable sessions. See
  // docs/adr/0018-authentication-session-strategy.md. Generate a real
  // local value with `openssl rand -hex 32`; never commit one.
  JWT_SECRET: z
    .string()
    .min(
      32,
      "JWT_SECRET must be at least 32 characters — generate one with `openssl rand -hex 32`.",
    ),
  // All three optional and all-or-nothing (see the .refine below) — a
  // developer without Cloudinary credentials must still be able to run
  // the whole app; only the upload-signature endpoint itself refuses
  // with a clear error when unconfigured (see lib/cloudinary.ts). Never
  // required at startup the way JWT_SECRET is: unlike a forgeable
  // session, a missing Cloudinary credential has no silent-corruption
  // failure mode to fail fast against — it just means one feature is
  // off. See docs/adr/0022-cloudinary-image-pipeline.md.
  CLOUDINARY_CLOUD_NAME: z.string().min(1).optional(),
  CLOUDINARY_API_KEY: z.string().min(1).optional(),
  CLOUDINARY_API_SECRET: z.string().min(1).optional(),
  // The public storefront domain — the base of every URL in /sitemap.xml.
  PUBLIC_SITE_URL: z.string().url().default("https://www.solucionesopticas.com.ar"),
  // Isolated test environment (docs/PRUEBAS_MERCADOPAGO_AISLADO.md). "on"
  // only in the sandbox deployment: the API then refuses to start unless
  // its database carries the sandbox marker, Cloudinary is unconfigured,
  // payments are off or in test mode with the pinned test token, and no
  // URL points at the real store (lib/runtime-safety.ts). Independent of
  // APP_ENV, which production itself sets to "staging".
  SANDBOX_MODE: z.enum(["off", "on"]).default("off"),
  // Online payments: "off" (default — no provider, even with a token set),
  // "test" (Mercado Pago test credentials; only allowed in the sandbox or
  // in local development) or "live" (refused in this version). The token's
  // prefix cannot tell a test credential from a production one, and
  // Mercado Pago offers no API to ask: "test" requires the two hashes
  // below, and a startup probe of the Orders API.
  PAYMENTS_MODE: z.enum(["off", "test", "live"]).default("off"),
  // SHA-256 (hex) of the Access Token copied from the "Prueba" tab. With
  // PAYMENTS_MODE=test the token loaded must hash to exactly this.
  MERCADOPAGO_TEST_TOKEN_SHA256: z.string().min(1).optional(),
  // SHA-256 (hex) of the application's PRODUCTION Access Token — refused
  // even if pinned above — or PRODUCCION_NO_ACTIVADA while the application
  // has no production credentials (review it when production is
  // activated). Required with PAYMENTS_MODE=test.
  MERCADOPAGO_FORBIDDEN_TOKEN_SHA256: z.string().min(1).optional(),
  // Mercado Pago (ADR-0026) — optional like Cloudinary: the whole app
  // (tests, local dev, a staging deploy before the provider is set up)
  // runs without it; only payment initiation answers 503
  // PAYMENT_PROVIDER_NOT_CONFIGURED. Backend-only private credential —
  // never sent to the frontend, never logged. Ignored unless
  // PAYMENTS_MODE is "test" or "live".
  MERCADOPAGO_ACCESS_TOKEN: z.string().min(1).optional(),
  // Secret signature of the Mercado Pago webhook (Your integrations →
  // Webhooks). Optional at startup; without it no notification can be
  // authenticated, so the webhook answers 503 and processes nothing.
  MERCADOPAGO_WEBHOOK_SECRET: z.string().min(1).optional(),
  // Public origin of the web app (e.g. the Vercel URL), used to build the
  // Checkout Pro return URLs. Payments stay unconfigured without it.
  PUBLIC_WEB_URL: z
    .string()
    .url()
    .transform((value) => value.replace(/\/+$/, ""))
    .optional(),
  // Electronic invoicing (ADR-0036). "off" by default; "mock" simulates
  // ARCA; "homologacion" talks to ARCA's test services. Production is not
  // an accepted value on purpose. The certificate and key are files outside
  // the repository — never their contents in an env var or the database.
  ARCA_MODE: z.enum(["off", "mock", "homologacion"]).default("off"),
  ARCA_CERT_PATH: z.string().min(1).optional(),
  ARCA_KEY_PATH: z.string().min(1).optional(),
  ARCA_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  // Sending invoices to buyers: "off" (default) or "mock". No real email
  // provider is chosen yet — that adapter comes with its own variables.
  INVOICE_EMAIL_MODE: z.enum(["off", "mock"]).default("off"),
  // Lenses are not charged online until the shop decides so (prices,
  // prescriptions): "off" (default) refuses checkout lines with lenses —
  // the product page offers WhatsApp for them instead.
  ONLINE_LENS_SALES: z.enum(["off", "on"]).default("off"),
  // Home delivery for online orders (RF-04). "off" (default) until the shop
  // approves its commercial terms (cost, coverage, carrier): checkout offers
  // pickup only and the API refuses DELIVERY orders. The web reads it from
  // GET /api/checkout/options — one source, no matching web variable.
  ONLINE_DELIVERY: z.enum(["off", "on"]).default("off"),
  // RF-18 (ADR-0038): environment half of the online-orders switch. "off"
  // (default) = the API accepts no new order and starts no payment, whatever
  // the admin switch says; "on" lets the admin switch (online_sales_state)
  // decide. NOT a startup barrier: a process with "off" runs normally.
  // Changing it means a redeploy; the admin pause is immediate.
  ONLINE_ORDERS: z.enum(["off", "on"]).default("off"),
  // Hops of reverse proxy in front of this process, for req.ip (rate limits).
  // "false" (default) ignores X-Forwarded-For; "1".."3" trusts exactly that
  // many hops. Never "true" or a list: they let a client forge its IP. Set it
  // only after checking the real topology (docs/DEPLOYMENT.md).
  TRUST_PROXY: z
    .string()
    .regex(/^(false|[123])$/, 'TRUST_PROXY debe ser "false" o un número de saltos de 1 a 3.')
    .default("false")
    .transform((value): false | 1 | 2 | 3 =>
      value === "false" ? false : (Number(value) as 1 | 2 | 3),
    ),
  // RF-14.3 bank transfer (docs/PROMOCIONES.md §8). "off" (default, and the
  // only value accepted in production): no transfer is offered and the
  // admin cannot register one. "demo": the local demo offers it and the
  // admin can register an accreditation (simulated). Refused at startup
  // when NODE_ENV or APP_ENV is production (lib/runtime-safety.ts).
  BANK_TRANSFER_MODE: z.enum(["off", "demo"]).default("off"),
  // "on" shows installment conditions that nobody verified with Mercado
  // Pago, labelled as a demonstration. Same startup rule as above.
  COMMERCIAL_CONDITIONS_DEMO: z.enum(["off", "on"]).default("off"),
  // How long a bank-transfer order keeps its stock reserved (decision
  // pending D-4). 1 hour to 7 days.
  TRANSFER_RESERVATION_MINUTES: z.coerce.number().int().min(60).max(10_080).default(1440),
});

export const env = envSchema
  .refine(
    (value) =>
      [value.CLOUDINARY_CLOUD_NAME, value.CLOUDINARY_API_KEY, value.CLOUDINARY_API_SECRET].every(
        (v) => v !== undefined,
      ) ||
      [value.CLOUDINARY_CLOUD_NAME, value.CLOUDINARY_API_KEY, value.CLOUDINARY_API_SECRET].every(
        (v) => v === undefined,
      ),
    {
      message:
        "CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET must be set together, or not at all.",
    },
  )
  .parse(process.env);
