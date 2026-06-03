/**
 * Typed fetch wrapper for the ConnectAI API.
 *
 * Implements the §2.3 contract: every response is the `{ ok, data } | { ok, error }`
 * envelope emitted by `apps/api`. On `ok: true` the unwrapped `data` is returned; on
 * `ok: false` (or a non-2xx status) a typed `ApiError` is thrown carrying the error
 * `code`, `message`, and optional `details`.
 *
 * The generated client in `services/generated/api-client.ts` imports `apiRequest`
 * from here, so this signature is frozen against WP5's generator output.
 */

const CONTENT_TYPE_JSON = "application/json";

// --- Injected auth wiring (set once at boot by main.tsx) -------------------
// The id token is read through an INJECTED getter (not a module global owned
// here), so the always-current token lives in the AuthContext and a refreshed
// token is automatically honored. main.tsx calls setAuthToken / setOnUnauthorized
// once at boot, after the AuthProvider mounts.
//
// Why a getter, not a stored string: emulator id tokens expire (~1h) and the
// SDK rotates them; reading the live token per request avoids sending a stale
// credential.

type TokenGetter = () => Promise<string | null>;

let getAuthToken: TokenGetter | null = null;
let onUnauthorized: (() => void | Promise<void>) | null = null;

/** Inject the id-token getter (AuthContext.getIdToken). Called once at boot. */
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

/** Base URL for the API. Overridable via the `VITE_API_BASE_URL` env var. */
export const apiBaseUrl = (
  import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000"
).replace(/\/+$/, "");

export type ApiMethod = "GET" | "POST" | "PUT" | "DELETE";

export type ApiRequestOptions = {
  method: ApiMethod;
  body?: unknown;
  /**
   * Intentionally accepted-but-unused for now: MVP-0 ships no auth layer, so
   * `apiRequest` does not attach credentials and this flag is not enforced. The
   * generated client still emits it per-operation so that when an auth layer
   * lands a future maintainer can wire credential attachment here (rather than
   * assuming auth is already enforced). Do not treat a `true` value as a
   * security guarantee until that wiring exists.
   */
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
  // Attach the Firebase id token as Authorization: Bearer <token> when present
  // (the primary credential, the same one the CLI sends). credentials:'include'
  // makes the httpOnly __session cookie ride along for the one OAuth navigation
  // path; on a fetch the Bearer header takes precedence in the api auth hook.
  const token = getAuthToken ? await getAuthToken() : null;
  return fetch(buildUrl(path), {
    method,
    signal,
    credentials: "include",
    headers: {
      // Only declare a JSON content type when there is actually a body, so
      // bodyless GETs stay CORS-simple and semantically correct.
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

  // On a 401, run the injected re-auth hook ONCE, then retry ONCE (no loop).
  // The hook refreshes the token (or redirects to login); the retry re-reads
  // the now-refreshed token via getAuthToken. If the retry still 401s, the
  // error falls through to the ApiError below (surfaced to the caller).
  if (response.status === 401 && onUnauthorized) {
    await onUnauthorized();
    response = await doFetch(path, fetchArgs, signal);
  }

  const parsed = (await parseJsonSafe(response)) as ApiEnvelope<T> | null;

  if (isObject(parsed) && parsed.ok === false && isObject(parsed.error)) {
    const { code, message, details } = parsed.error as ApiErrorBody;
    // Billing hard gate (belt-and-suspenders): if the subscription lapses
    // mid-session, a core call 403s with this code. Route the user to the paywall
    // instead of surfacing a raw error. The RequireSubscription guard is the
    // primary enforcement on navigation; this catches an in-place call. /billing
    // itself is allowlisted by the API gate, so this never loops.
    if (
      code === "subscription_required" &&
      typeof window !== "undefined" &&
      window.location.pathname !== "/billing"
    ) {
      window.location.assign("/billing");
    }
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
