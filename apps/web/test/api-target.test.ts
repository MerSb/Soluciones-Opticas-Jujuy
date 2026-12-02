import { afterEach, describe, expect, it, vi } from "vitest";
import { PRODUCTION_API_ORIGIN, SANDBOX_API_ORIGIN, sandboxApiOrigin } from "../src/lib/api-target";
import middleware from "../middleware";
import { headFor } from "../src/lib/seo-head-html";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const request = (path: string, method = "GET") =>
  middleware(new Request(`https://preview.example.test${path}`, { method }));
const fetchMock = () => {
  const intercepted = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", intercepted);
  return intercepted;
};

describe("Preview isolation", () => {
  it.each([
    undefined,
    "not a URL",
    PRODUCTION_API_ORIGIN,
    "https://www.solucionesopticas.com.ar",
    SANDBOX_API_ORIGIN + "/api",
    "https://other.example.test",
  ])("blocks browser and server requests with target %s", async (target) => {
    const fetch = fetchMock();
    vi.stubEnv("VITE_VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VITE_API_BASE_URL", target);
    await expect(import("../src/services/api-client")).rejects.toThrow(/api-pruebas/);
    expect((await request("/api/products")).status).toBe(503);
    expect((await request("/products/demo")).headers.get("x-middleware-next")).toBe("1");
    expect((await request("/sitemap.xml")).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses only the authorized origin across direct HTTP and middleware requests", async () => {
    const fetch = fetchMock().mockImplementation(async () => Response.json({ ok: true }));
    vi.stubEnv("VITE_VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VITE_API_BASE_URL", SANDBOX_API_ORIGIN + "/");
    const { apiGet, apiGetBlob } = await import("../src/services/api-client");
    expect(sandboxApiOrigin(SANDBOX_API_ORIGIN + "/")).toBe(SANDBOX_API_ORIGIN);
    await apiGet("/api/products");
    await apiGetBlob("/api/invoice.pdf");
    await expect(apiGet(PRODUCTION_API_ORIGIN + "/api/products")).rejects.toThrow(/api-pruebas/);
    await request("/api/products");
    await request("/products/demo");
    expect(fetch).toHaveBeenCalledTimes(4);
    for (const [target, options] of fetch.mock.calls) {
      expect(new URL(String(target)).origin).toBe(SANDBOX_API_ORIGIN);
      expect(options?.redirect).toBe("error");
    }
    fetch.mockRejectedValue(new TypeError("API unavailable"));
    await expect(apiGet("/api/products")).rejects.toThrow("API unavailable");
    expect((await request("/api/products")).status).toBe(502);
    expect((await request("/accesorios/demo")).headers.get("x-middleware-next")).toBe("1");
    expect(
      fetch.mock.calls.every(([target]) => String(target).startsWith(SANDBOX_API_ORIGIN)),
    ).toBe(true);
  });

  it("treats custom deployments as restricted and rejects unsafe product paths", async () => {
    const fetch = fetchMock();
    vi.stubEnv("VERCEL_ENV", "qa");
    vi.stubEnv("VITE_API_BASE_URL", SANDBOX_API_ORIGIN);
    for (const path of ["/products/%2E%2E%2Fadmin", "/accesorios/demo_1", "/sitemap.xml"]) {
      expect((await request(path)).headers.get("x-robots-tag")).toContain("noindex");
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("serves robots and noindex without a URL or an upstream request", async () => {
    const fetch = fetchMock();
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("VITE_API_BASE_URL", PRODUCTION_API_ORIGIN);
    expect(await (await request("/robots.txt")).text()).toBe("User-agent: *\nDisallow: /\n");
    for (const path of ["/", "/products/demo", "/sitemap.xml", "/robots.txt", "/api/products"]) {
      expect((await request(path)).headers.get("x-robots-tag")).toContain("noindex");
    }
    expect((await request("/")).headers.get("content-security-policy")).toContain(
      "connect-src 'self'",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("omits production URLs from Preview build metadata", () => {
    const route = { path: "/productos", title: "Productos", description: "Catálogo" };
    const preview = headFor(route, true);
    expect(preview).toContain('content="noindex, nofollow"');
    expect(preview).not.toMatch(/canonical|og:url|og:image|solucionesopticas\.com\.ar/);
    expect(headFor(route)).toContain('href="https://www.solucionesopticas.com.ar/productos"');
  });
});

it("keeps production sitemap XML and caching, using only the original endpoint", async () => {
  const fetch = fetchMock().mockImplementation(
    async () =>
      new Response("<urlset />", {
        headers: { "content-type": "application/xml", "cache-control": "public, max-age=3600" },
      }),
  );
  vi.stubEnv("VERCEL_ENV", "production");
  const sitemap = await request("/sitemap.xml");
  expect(sitemap.status).toBe(200);
  expect(sitemap.headers.get("cache-control")).toBe("public, max-age=3600");
  expect(await sitemap.text()).toBe("<urlset />");
  expect(await (await request("/sitemap.xml", "HEAD")).text()).toBe("");
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    [PRODUCTION_API_ORIGIN + "/sitemap.xml", "GET"],
    [PRODUCTION_API_ORIGIN + "/sitemap.xml", "HEAD"],
  ]);
  expect((await request("/robots.txt")).headers.get("x-middleware-next")).toBe("1");
});

it("keeps the configured local HTTP client", async () => {
  const fetch = fetchMock().mockResolvedValue(Response.json({ ok: true }));
  vi.stubEnv("VITE_VERCEL_ENV", undefined);
  vi.stubEnv("VITE_API_BASE_URL", "http://localhost:3001");
  const { apiGet } = await import("../src/services/api-client");
  await apiGet("/api/health");
  expect(String(fetch.mock.calls[0]?.[0])).toBe("http://localhost:3001/api/health");
  expect(fetch.mock.calls[0]?.[1]?.redirect).toBeUndefined();
});
