import { next, rewrite } from "@vercel/functions/middleware";
// Vercel transpiles these files separately; Node ESM requires the .js suffix.
import { isPreviewApiPath, previewApiProxy } from "./preview-api.js";
import { PRODUCTION_API_ORIGIN, sandboxApiOrigin } from "./src/lib/api-target.js";

export const config = { matcher: ["/(.*)"], runtime: "nodejs" };

const NOINDEX = { "x-robots-tag": "noindex, nofollow" };
const API_TIMEOUT_MS = 2500;
const SANDBOX_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PRODUCT_PATH = /^\/(?:products|accesorios)\/([^/]+)\/?$/;

async function productionSitemap(request: Request): Promise<Response> {
  try {
    const requestHeaders = new Headers();
    for (const name of ["if-none-match", "if-modified-since"]) {
      const value = request.headers.get(name);
      if (value) requestHeaders.set(name, value);
    }
    const upstream = await fetch(`${PRODUCTION_API_ORIGIN}/sitemap.xml`, {
      headers: requestHeaders,
      method: request.method,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const headers = new Headers();
    for (const name of ["content-type", "cache-control", "etag", "last-modified"]) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (new URL(request.url).hostname === "soluciones-opticas-jujuy-web.vercel.app") {
      headers.set("x-robots-tag", "noindex");
    }
    return new Response(request.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      headers,
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}

export default async function middleware(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const vercelEnv = process.env.VERCEL_ENV;
  const production = vercelEnv === "production";
  const restricted = !production && (vercelEnv !== "development" || process.env.VERCEL === "1");
  const read = request.method === "GET" || request.method === "HEAD";
  const configuredApi = process.env.VITE_API_BASE_URL;
  const sandbox = sandboxApiOrigin(configuredApi);
  const headers = restricted
    ? {
        ...NOINDEX,
        "content-security-policy": [
          "default-src 'self'",
          `connect-src 'self'${sandbox ? ` ${sandbox}` : ""}`,
          "script-src 'self' 'unsafe-inline'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "font-src 'self' data:",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
          "frame-ancestors 'none'",
        ].join("; "),
      }
    : undefined;

  if (url.pathname === "/sitemap.xml") {
    if (production && read) return productionSitemap(request);
    return new Response(null, { status: 404, headers });
  }
  if (restricted && url.pathname === "/robots.txt" && read) {
    return new Response(request.method === "HEAD" ? null : "User-agent: *\nDisallow: /\n", {
      headers: {
        ...headers,
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }
  if (isPreviewApiPath(url.pathname)) {
    return restricted ? previewApiProxy(request, sandbox) : next();
  }

  const slug = PRODUCT_PATH.exec(url.pathname)?.[1];
  const api = restricted
    ? sandbox
    : (configuredApi || (production ? PRODUCTION_API_ORIGIN : "")).replace(/\/+$/, "");
  if (!read || !slug || !api || (restricted && !SANDBOX_SLUG.test(slug))) {
    return next({ headers });
  }

  // Only an upstream 404 establishes that a product does not exist.
  try {
    const response = await fetch(`${api}/api/products/${slug}`, {
      headers: { accept: "application/json" },
      redirect: restricted ? "error" : "follow",
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (response.status === 404) {
      return rewrite(new URL("/404", url), {
        status: 404,
        headers: { "cache-control": "no-store", "x-robots-tag": "noindex", ...headers },
      });
    }
  } catch {
    return next({ headers });
  }
  return next({ headers });
}
