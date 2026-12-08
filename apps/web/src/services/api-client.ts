import type { ApiErrorResponse } from "@soluciones-opticas/shared";
import { isRestrictedDeployment } from "../lib/api-target";
import { env } from "../lib/env";

// Centralized: base URL, JSON parsing, and error shape all live here —
// no component calls fetch() directly, and no component hardcodes the
// API origin. Typed against the same ApiErrorResponse the backend
// actually sends (packages/shared), not a guessed shape.
export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  /** A 429's «come back in N seconds»: the Retry-After header when the browser
   * may read it, else the same figure the API repeats in the body. */
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// Never attempt a silent refresh-and-retry for these — a 401 from
// /login or /register is a real "wrong credentials"/policy answer, not
// an expired session, and /refresh is the refresh call itself (retrying
// it would loop). See docs/adr/0018-authentication-session-strategy.md.
const SKIP_REFRESH_RETRY = new Set(["/api/auth/login", "/api/auth/register", "/api/auth/refresh"]);

function fetchApi(url: URL, init: RequestInit): Promise<Response> {
  const restrictedDeployment = isRestrictedDeployment(import.meta.env.VITE_VERCEL_ENV);
  if (restrictedDeployment && url.origin !== env.apiBaseUrl) {
    return Promise.reject(new Error("Destino fuera de api-pruebas."));
  }
  return fetch(url, restrictedDeployment ? { ...init, redirect: "error" } : init);
}

// Shared by every concurrent 401 — without this, several authenticated
// queries failing at once would each fire their own refresh, rotating
// the refresh cookie multiple times and invalidating each other.
let refreshInFlight: Promise<boolean> | null = null;

function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    // Content-Type is required even for this bodyless POST — the API's
    // requireJsonContentType middleware (added for the Cloudinary/
    // staging-readiness CSRF re-evaluation) rejects any POST without a
    // genuine application/json Content-Type, and this call bypasses
    // apiPost (which already sets it), so it needs it explicitly. A
    // real regression caught live during Customer Experience V2
    // verification: every guest page load's silent-refresh attempt was
    // failing with 415 instead of a clean "no valid session" 401.
    refreshInFlight = fetchApi(new URL("/api/auth/refresh", env.apiBaseUrl), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
    })
      .then((response) => response.ok)
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

function retryAfterOf(response: Response, details: unknown): number | undefined {
  const header = Number(response.headers?.get?.("Retry-After"));
  if (Number.isFinite(header) && header > 0) return Math.ceil(header);
  const fromBody = (details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
  return typeof fromBody === "number" && fromBody > 0 ? Math.ceil(fromBody) : undefined;
}

async function toApiClientError(response: Response): Promise<ApiClientError> {
  const body = (await response.json().catch(() => null)) as Partial<ApiErrorResponse> | null;
  const errorBody = body?.error;
  return new ApiClientError(
    response.status,
    errorBody?.code ?? "UNKNOWN_ERROR",
    errorBody?.message ?? "Request failed.",
    errorBody?.details,
    response.status === 429 ? retryAfterOf(response, errorBody?.details) : undefined,
  );
}

export type SearchParams = Record<string, string | number | readonly string[] | undefined>;

async function request<T>(
  path: string,
  init: RequestInit,
  searchParams?: SearchParams,
  allowRefresh = true,
): Promise<T> {
  const url = new URL(path, env.apiBaseUrl);
  if (searchParams) {
    for (const [key, value] of Object.entries(searchParams)) {
      if (Array.isArray(value)) {
        // A repeated parameter (`colors=a&colors=b`).
        for (const item of value) url.searchParams.append(key, item);
      } else if (value !== undefined) url.searchParams.set(key, String(value));
    }
  }

  // credentials: "include" on every request, not just authenticated
  // ones — the httpOnly session cookie is only ever set/cleared by the
  // API itself; a public GET simply carries none yet.
  const response = await fetchApi(url, { ...init, credentials: "include" });

  // A 401 almost always just means the short-lived access token expired
  // mid-session, not that the user actually logged out — one silent
  // refresh-and-retry before surfacing it as a real auth failure.
  if (response.status === 401 && allowRefresh && !SKIP_REFRESH_RETRY.has(path)) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return request<T>(path, init, searchParams, false);
    }
  }

  if (!response.ok) {
    throw await toApiClientError(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export function apiGet<T>(
  path: string,
  searchParams?: SearchParams,
  /** Extra request headers — e.g. the guest order token, which must
   * travel in a header, never in the URL (docs/PAYMENTS.md). */
  headers?: Record<string, string>,
): Promise<T> {
  return request<T>(path, { method: "GET", headers }, searchParams);
}

// Always sends Content-Type: application/json, even for a bodyless POST
// (logout, refresh, favorites add) — the API now requires it uniformly
// on every POST (see requireJsonContentType, added during the
// Cloudinary/staging-readiness CSRF re-evaluation): a plain HTML form
// can never set this content type, so requiring it on every POST,
// including ones with nothing to validate, closes that gap for good
// instead of endpoint-by-endpoint.
export function apiPost<T>(
  path: string,
  body?: unknown,
  /** Extra headers (e.g. the guest order token — never in the URL). */
  headers?: Record<string, string>,
): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
}

// Files (e.g. an invoice PDF): same credentials and error shape as
// request(), without the JSON parsing. One silent refresh on 401, too.
async function requestBlob(path: string, init: RequestInit, allowRefresh: boolean): Promise<Blob> {
  const response = await fetchApi(new URL(path, env.apiBaseUrl), {
    ...init,
    credentials: "include",
  });
  if (response.status === 401 && allowRefresh && (await refreshSession())) {
    return requestBlob(path, init, false);
  }
  if (!response.ok) throw await toApiClientError(response);
  return response.blob();
}

export function apiGetBlob(
  path: string,
  extraHeaders?: Record<string, string>,
  allowRefresh = true,
): Promise<Blob> {
  return requestBlob(path, { headers: extraHeaders }, allowRefresh);
}

export function apiPostBlob(path: string, body: unknown): Promise<Blob> {
  return requestBlob(
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    true,
  );
}

export function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// Full-replacement writes (e.g. a product's compatible lens types).
export function apiPut<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function apiDelete<T>(path: string): Promise<T> {
  return request<T>(path, { method: "DELETE" });
}
