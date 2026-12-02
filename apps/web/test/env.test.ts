import { afterEach, describe, expect, it, vi } from "vitest";
import { SANDBOX_API_ORIGIN } from "../src/lib/api-target";

// src/lib/env.ts reads import.meta.env at import time, so each case
// re-imports it under its own stubbed env.
async function loadEnv() {
  vi.resetModules();
  return (await import("../src/lib/env")).env;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("API base URL", () => {
  it("uses VITE_API_BASE_URL for local and production", async () => {
    for (const vercelEnv of ["production", ""]) {
      vi.stubEnv("VITE_API_BASE_URL", "https://api.example.test");
      vi.stubEnv("VITE_VERCEL_ENV", vercelEnv);
      expect((await loadEnv()).apiBaseUrl).toBe("https://api.example.test");
    }
  });

  it("a Preview uses the approved API and ignores inherited Cloudinary configuration", async () => {
    vi.stubEnv("VITE_API_BASE_URL", SANDBOX_API_ORIGIN + "/");
    vi.stubEnv("VITE_VERCEL_ENV", "preview");
    vi.stubEnv("VITE_CLOUDINARY_CLOUD_NAME", "inherited");
    expect(await loadEnv()).toMatchObject({
      apiBaseUrl: SANDBOX_API_ORIGIN,
      cloudinaryCloudName: null,
    });
  });

  it("does not construct image requests from sandbox inventory public IDs", async () => {
    vi.stubEnv("VITE_API_BASE_URL", SANDBOX_API_ORIGIN);
    vi.stubEnv("VITE_VERCEL_ENV", "preview");
    vi.stubEnv("VITE_CLOUDINARY_CLOUD_NAME", "inherited");
    vi.stubEnv("DEV", false);
    await loadEnv();

    const { buildCloudinaryUrl, buildCloudinarySrcSet, buildCloudinaryZoomUrl } =
      await import("../src/lib/cloudinary");
    const fixture = "soluciones-opticas/staging-seed/andina-aviador-negro-1";
    expect(buildCloudinaryUrl(fixture, { width: 320 })).toBeNull();
    expect(buildCloudinarySrcSet(fixture, [320, 640])).toBeNull();
    expect(buildCloudinaryZoomUrl(fixture)).toBeNull();
  });

  it("uses local fictitious image fixtures when the dev simulator is configured", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "http://127.0.0.1:3001");
    vi.stubEnv("VITE_VERCEL_ENV", "development");
    vi.stubEnv("VITE_DEMO_IMAGE_ORIGIN", "http://127.0.0.1:4466");
    vi.stubEnv("DEV", true);
    await loadEnv();

    const { buildCloudinaryUrl, buildCloudinaryZoomUrl } = await import("../src/lib/cloudinary");
    const fixture = "demo/fixture-image";
    expect(buildCloudinaryUrl(fixture, { width: 320 })).toBe(
      "http://127.0.0.1:4466/demo-img/demo%2Ffixture-image?w=320",
    );
    expect(buildCloudinaryZoomUrl(fixture)).toBe(
      "http://127.0.0.1:4466/demo-img/demo%2Ffixture-image?w=2000",
    );
  });

  it.each(["production", ""])(
    "outside a preview a missing URL still fails at startup (VITE_VERCEL_ENV=%j)",
    async (vercelEnv) => {
      vi.stubEnv("VITE_API_BASE_URL", "");
      vi.stubEnv("VITE_VERCEL_ENV", vercelEnv);
      await expect(loadEnv()).rejects.toThrow("VITE_API_BASE_URL is not set");
    },
  );
});
