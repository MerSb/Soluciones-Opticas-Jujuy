import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import middleware, { config } from "../middleware";

// Vercel Routing Middleware for product pages: a real 404 for a slug the
// API doesn't know, the SPA rewrite for everything else. Fictional slugs.

const SITE = "https://www.example.test";

function stub(api: () => Response | Promise<Response>) {
  const fetchMock = vi.fn(async () => api());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const isNext = (response: Response) => response.headers.get("x-middleware-next") === "1";
const get = (path: string, method = "GET") => middleware(new Request(`${SITE}${path}`, { method }));

beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", "production");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("product page middleware", () => {
  it("an existing product continues to the SPA rewrite (HTTP 200)", async () => {
    const fetchMock = stub(() => Response.json({ slug: "lente-qa" }));
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.test/");
    const response = await get("/products/lente-qa");
    expect(isNext(response)).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/api/products/lente-qa",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it.each(["GET", "HEAD"])(
    "%s of a product the API doesn't know: internal rewrite to the 404 page, status 404",
    async (method) => {
      const fetchMock = stub(() =>
        Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }),
      );
      const response = await get("/accesorios/no-existe-qa", method);
      expect(isNext(response)).toBe(false);
      expect(response.status).toBe(404);
      expect(response.headers.get("x-middleware-rewrite")).toBe(`${SITE}/404`);
      expect(response.headers.get("x-robots-tag")).toBe("noindex");
      expect(response.headers.get("cache-control")).toBe("no-store");
      // Only the API is called: no request to the site itself, which
      // Deployment Protection would block on previews.
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["the API fails", () => Promise.reject(new TypeError("fetch failed"))],
    ["the API times out", () => Promise.reject(new DOMException("timeout", "TimeoutError"))],
    ["the API answers 500", () => new Response(null, { status: 500 })],
    ["the API answers 429", () => new Response(null, { status: 429 })],
  ])("fails open when %s: a real product never becomes a 404", async (_case, api) => {
    stub(api);
    expect(isNext(await get("/products/lente-qa"))).toBe(true);
  });

  it("only reads: other methods go straight through without calling the API", async () => {
    const fetchMock = stub(() => new Response(null, { status: 404 }));
    expect(isNext(await get("/products/lente-qa", "POST"))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("matches every path to protect static Preview pages too", () => {
    expect(config.matcher).toEqual(["/(.*)"]);
    expect(config.runtime).toBe("nodejs");
  });

  it("relative imports in the deployed function files carry «.js» (Node ESM, no bundler)", () => {
    for (const file of ["../middleware.ts", "../preview-api.ts"]) {
      const source = readFileSync(resolve(__dirname, file), "utf8");
      const relative = [...source.matchAll(/from "(\.{1,2}\/[^"]+)"/g)].map((m) => m[1]);
      for (const specifier of relative) expect(specifier).toMatch(/\.js$/);
    }
  });

  describe("production sitemap", () => {
    it("answers 502 when the upstream times out", async () => {
      stub(() => Promise.reject(new DOMException("timeout", "TimeoutError")));
      const response = await get("/sitemap.xml");
      expect(response.status).toBe(502);
    });

    it("HEAD returns upstream headers without a body", async () => {
      const fetchMock = stub(
        () => new Response("<urlset/>", { headers: { "content-type": "application/xml" } }),
      );
      const response = await get("/sitemap.xml", "HEAD");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/xml");
      expect(await response.text()).toBe("");
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(/\/sitemap\.xml$/),
        expect.objectContaining({ method: "HEAD" }),
      );
    });

    it("passes a 304 from the upstream through", async () => {
      stub(() => new Response(null, { status: 304, headers: { etag: '"abc"' } }));
      const response = await middleware(
        new Request(`${SITE}/sitemap.xml`, { headers: { "if-none-match": '"abc"' } }),
      );
      expect(response.status).toBe(304);
      expect(response.headers.get("etag")).toBe('"abc"');
      expect(response.headers.get("x-robots-tag")).toBeNull();
    });
  });

  describe("restricted environments", () => {
    it("treats a missing VERCEL_ENV with VERCEL=1 as restricted", async () => {
      vi.stubEnv("VERCEL_ENV", "");
      vi.stubEnv("VERCEL", "1");
      const sitemap = await get("/sitemap.xml");
      expect(sitemap.status).toBe(404);
      expect(sitemap.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      const robots = await get("/robots.txt");
      expect(await robots.text()).toContain("Disallow: /");
      expect(robots.headers.get("content-security-policy")).toContain("default-src 'self'");
    });

    it("Preview CSP carries the hardened directives; Production sets none", async () => {
      vi.stubEnv("VERCEL_ENV", "preview");
      const csp = (await get("/robots.txt")).headers.get("content-security-policy") ?? "";
      for (const directive of [
        "default-src 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "object-src 'none'",
        "base-uri 'self'",
        "connect-src 'self'",
      ]) {
        expect(csp).toContain(directive);
      }
      vi.stubEnv("VERCEL_ENV", "production");
      stub(() => Response.json({}));
      const prod = await get("/products/lente-qa");
      expect(prod.headers.get("content-security-policy")).toBeNull();
      expect(prod.headers.get("x-robots-tag")).toBeNull();
    });
  });
});
