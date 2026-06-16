/**
 * Typed fetch wrapper for the ConnectAI API (self-host console copy).
 *
 * Mirrors apps/web/src/services/api.ts: every response is the
 * `{ ok, data } | { ok, error }` envelope emitted by `apps/api`; on `ok:true` the
 * unwrapped `data` is returned, on `ok:false` (or a non-2xx status) a typed
 * `ApiError` is thrown.
 *
 * AUTH (self-host / local): there is no client-held token. The signed httpOnly
 * `__session` cookie is the credential, so `getAuthToken` returns null and no
 * Bearer header is attached; `credentials:'include'` makes the cookie ride every
 * request. The injected-getter shape is kept identical to the web app so the same
 * generated client (which imports `apiRequest` from here) compiles unchanged, and
 * so an OIDC/Bearer path can attach a token later without touching the generator.
 *
 * The generated client in `services/generated/api-client.ts` imports `apiRequest`
 * from here, so this signature is frozen against the generator output.
 *
 * No em dashes (CLAUDE.md).
 */

const CONTENT_TYPE_JSON = "application/json";

type TokenGetter = () => Promise<string | null>;

let getAuthToken: TokenGetter | null = null;
let onUnauthorized: (() => void | Promise<void>) | null = null;

/** Inject the id-token getter. Called once at boot by main.tsx. */
export function setAuthTokenGetter(getter: TokenGetter): void {
  getAuthToken = getter;
}

/**
 * Inject the 401 re-auth hook. Called ONCE on a 401 per request (no loop): the
 * hook decides to refresh-and-retry or redirect to login. main.tsx wires it.
 */
export function setOnUnauthorized(handler: () => void | Promise<void>): void {
  onUnauthorized = handler;
}

/**
 * Runtime config the console can read from a `/config.js` shipped NEXT to the
 * bundle. A prebuilt console image bakes VITE_API_BASE_URL at build time and cannot
 * rebuild it per boot, so the image's entrypoint writes `/config.js` (setting
 * `window.__CONNECTAI_CONFIG__.apiBaseUrl` from the CONSOLE_API_BASE_URL env) at
 * container start. This lets ONE published image target a remote API origin with no
 * rebuild (CON-130 §5). In dev / build-from-source, `/config.js` is an empty no-op,
 * so this resolves to the baked VITE_API_BASE_URL exactly as before.
 */
declare global {
  interface Window {
    __CONNECTAI_CONFIG__?: { apiBaseUrl?: string };
  }
}

/**
 * Resolve the API base URL. Precedence: runtime-injected `window.__CONNECTAI_CONFIG__`
 * (a prebuilt image retargeted via CONSOLE_API_BASE_URL) > baked VITE_API_BASE_URL >
 * the localhost default. A blank/whitespace runtime value is ignored so an empty
 * `/config.js` never clobbers the baked default.
 */
export function resolveApiBaseUrl(): string {
  const runtime =
    typeof window !== "undefined" ? window.__CONNECTAI_CONFIG__?.apiBaseUrl : undefined;
  const resolved =
    (typeof runtime === "string" && runtime.trim().length > 0 ? runtime : undefined) ??
    import.meta.env.VITE_API_BASE_URL ??
    "http://localhost:4000";
  return resolved.replace(/\/+$/, "");
}

/**
 * Base URL for the API. Runtime-overridable via `window.__CONNECTAI_CONFIG__`
 * (prebuilt-image seam), else baked from the `VITE_API_BASE_URL` env var.
 */
export const apiBaseUrl = resolveApiBaseUrl();

export type ApiMethod = "GET" | "POST" | "PUT" | "DELETE";

export type ApiRequestOptions = {
  method: ApiMethod;
  body?: unknown;
  authRequired?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

type ApiErrorBody = {
  code: string;
  message: string;
  details?: unknown;
};

type ApiEnvelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiErrorBody };

/** Error thrown when the API returns `{ ok: false }` or a non-2xx response. */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(message: string, status: number, code?: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function buildUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${apiBaseUrl}${normalized}`;
}

/**
 * Whether a 401 on this path should be treated as operator session-expiry (run the
 * re-auth hook -> /login) vs a connect/validation error surfaced inline (CON-102,
 * defense-in-depth for CON-99).
 *
 * A 401 from a connect ACTION (`POST /connections/token`, `POST
 * /connections/sovereign/*`, `DELETE /connections/:provider`, anything under
 * `/connections/`) is a provider/credential rejection, NOT the operator's __session
 * cookie expiring. Redirecting there would discard the card's inline error and bounce
 * the operator to /login. So those routes never trip the re-auth redirect; their 401
 * falls through to the envelope parse and is thrown as an ApiError for the card to
 * render. The bare `GET /connections` roster/boot probe is session-scoped and stays
 * eligible: a genuine expiry there still redirects as before.
 *
 * The backend (CON-99, PR #306) already clamps connect auth-rejection to a 4xx/422, so
 * in practice a 401 should no longer originate from `/connections/token`; this is the
 * layered console-side guard so a provider error can never again be mistaken for
 * session-expiry.
 */
function isSessionExpiryEligible(path: string): boolean {
  const pathname = (path.startsWith("/") ? path : `/${path}`).split(/[?#]/, 1)[0];
  return !pathname.startsWith("/connections/");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes(CONTENT_TYPE_JSON)) {
    return null;
  }
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function doFetch(
  path: string,
  { method, body, headers, hasBody }: {
    method: ApiMethod;
    body?: unknown;
    headers: Record<string, string>;
    hasBody: boolean;
  },
  signal: AbortSignal | undefined,
): Promise<Response> {
  // credentials:'include' makes the httpOnly __session cookie (the local-auth
  // credential) ride every request. A Bearer header is attached only if a token
  // getter is wired and returns one (the local provider returns null).
  const token = getAuthToken ? await getAuthToken() : null;
  return fetch(buildUrl(path), {
    method,
    signal,
    credentials: "include",
    headers: {
      ...(hasBody ? { "Content-Type": CONTENT_TYPE_JSON } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: hasBody ? JSON.stringify(body) : undefined,
  });
}

export async function apiRequest<T>(
  path: string,
  { method, body, headers = {}, signal }: ApiRequestOptions,
): Promise<T> {
  const hasBody = body !== undefined;
  const fetchArgs = { method, body, headers, hasBody };

  let response = await doFetch(path, fetchArgs, signal);

  // On a 401, run the injected re-auth hook ONCE, then retry ONCE (no loop) ONLY for
  // session-scoped routes. A 401 from a connect/validation action is a provider
  // rejection, not session-expiry, so it skips the redirect and surfaces inline
  // (CON-102, defense-in-depth for CON-99).
  if (response.status === 401 && onUnauthorized && isSessionExpiryEligible(path)) {
    await onUnauthorized();
    response = await doFetch(path, fetchArgs, signal);
  }

  const parsed = (await parseJsonSafe(response)) as ApiEnvelope<T> | null;

  if (isObject(parsed) && parsed.ok === false && isObject(parsed.error)) {
    const { code, message, details } = parsed.error as ApiErrorBody;
    throw new ApiError(
      message || `Request failed with status ${response.status}.`,
      response.status,
      code,
      details,
    );
  }

  if (!response.ok) {
    throw new ApiError(`Request failed with status ${response.status}.`, response.status);
  }

  if (isObject(parsed) && parsed.ok === true && "data" in parsed) {
    return parsed.data as T;
  }

  return (parsed as T) ?? (null as T);
}
