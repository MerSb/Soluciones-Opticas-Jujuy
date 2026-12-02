import { beforeEach, describe, expect, it, vi } from "vitest";

// What SANDBOX_MODE and PAYMENTS_MODE switch off in the running code,
// beyond the startup barrier (lib/runtime-safety.ts). Each test gets fresh
// modules (the payment provider is cached per process), configured
// through that fresh `env` before the module under test is loaded.

async function freshEnv(values: Record<string, string | undefined>) {
  vi.resetModules();
  const { env } = await import("../../src/lib/env.js");
  Object.assign(env, values);
  return env;
}

beforeEach(() => {
  vi.resetModules();
});

describe("PAYMENTS_MODE", () => {
  it("off: no provider and no return URL, even with a token and a web URL set", async () => {
    await freshEnv({
      PAYMENTS_MODE: "off",
      MERCADOPAGO_ACCESS_TOKEN: "APP_USR-token",
      PUBLIC_WEB_URL: "https://pruebas.example.test",
    });
    const service = await import("../../src/services/payment-provider.service.js");
    expect(service.getPaymentProvider().isConfigured()).toBe(false);
    expect(service.getPaymentReturnBaseUrl()).toBeNull();
  });

  it("test: the provider is configured with the token once the startup barrier passed", async () => {
    await freshEnv({
      PAYMENTS_MODE: "test",
      MERCADOPAGO_ACCESS_TOKEN: "APP_USR-token",
      PUBLIC_WEB_URL: "https://pruebas.example.test",
    });
    const { recordStartupSafetyPassed } = await import("../../src/lib/payments-mode.js");
    recordStartupSafetyPassed();
    const service = await import("../../src/services/payment-provider.service.js");
    expect(service.getPaymentProvider().isConfigured()).toBe(true);
    expect(service.getPaymentReturnBaseUrl()).toBe("https://pruebas.example.test");
  });
});

// C4: the variables alone never switch payments on. A process that did not
// go through server.ts (a script, a worker, a REPL) cannot create a Mercado
// Pago order nor process a webhook.
describe("payments need the startup barrier (C4)", () => {
  const configured = {
    PAYMENTS_MODE: "test",
    MERCADOPAGO_ACCESS_TOKEN: "APP_USR-token",
    MERCADOPAGO_WEBHOOK_SECRET: "webhook-secret",
    PUBLIC_WEB_URL: "https://pruebas.example.test",
  };

  it("without it: no provider and no return URL, so no order can be created", async () => {
    await freshEnv(configured);
    const { isPaymentsEnabled } = await import("../../src/lib/payments-mode.js");
    const service = await import("../../src/services/payment-provider.service.js");
    expect(isPaymentsEnabled()).toBe(false);
    expect(service.getPaymentProvider().isConfigured()).toBe(false);
    expect(service.getPaymentReturnBaseUrl()).toBeNull();
  });

  it("without it: the webhook answers 503 before reading the signature", async () => {
    await freshEnv(configured);
    const events = await import("../../src/services/payment-event.service.js");
    const error = await events
      .handleMercadoPagoWebhook({
        headers: { xSignature: "ts=1,v1=00", xRequestId: "req-1" },
        dataId: "ORD01TEST",
        queryType: "order",
        body: { id: "1", type: "order", data: { id: "ORD01TEST" } },
      })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ statusCode: 503, code: "WEBHOOK_NOT_CONFIGURED" });
  });

  it("payments off stay off even after the barrier passed", async () => {
    await freshEnv({ ...configured, PAYMENTS_MODE: "off" });
    const { isPaymentsEnabled, recordStartupSafetyPassed } =
      await import("../../src/lib/payments-mode.js");
    recordStartupSafetyPassed();
    expect(isPaymentsEnabled()).toBe(false);
  });
});

describe("SANDBOX_MODE and Cloudinary", () => {
  const credentials = {
    CLOUDINARY_CLOUD_NAME: "cloud",
    CLOUDINARY_API_KEY: "key",
    CLOUDINARY_API_SECRET: "secret",
  };

  it("with credentials outside the sandbox, Cloudinary is configured", async () => {
    await freshEnv({ SANDBOX_MODE: "off", ...credentials });
    const { isCloudinaryConfigured } = await import("../../src/lib/cloudinary.js");
    expect(isCloudinaryConfigured()).toBe(true);
  });

  it("in the sandbox no upload, deletion or check reaches Cloudinary, even with credentials", async () => {
    await freshEnv({ SANDBOX_MODE: "on", ...credentials });
    const { isCloudinaryConfigured } = await import("../../src/lib/cloudinary.js");
    const images = await import("../../src/services/image-provider.service.js");
    expect(isCloudinaryConfigured()).toBe(false);
    expect(() => images.generateUploadSignature("p", "v")).toThrow(/no está configurado/);
    await expect(images.deleteRemoteAsset("soluciones-opticas/x")).rejects.toThrow(
      /no está configurado/,
    );
    await expect(images.assetExists("soluciones-opticas/x")).rejects.toThrow(/no está configurado/);
    // The orphan cleanup is best effort and silent: it must simply do nothing.
    await expect(images.tryCleanupOrphanedAsset("soluciones-opticas/x")).resolves.toBeUndefined();
  });
});
