// Overload / credit circuit. Port of Stafr's gateway-funds circuit
// (openGatewayFundsCircuit + the 402 detector), re-pointed for the
// Anthropic-direct SDK.
//
// Provider note: cobrain uses @anthropic-ai/sdk directly (no Vercel AI
// Gateway), so there is NO literal 402-insufficient-funds error to trip
// the circuit. Stafr's funds-circuit semantics do not map 1:1. We keep
// the circuit STRUCTURE (a per-replica time-boxed open state + a
// one-shot "just opened" signal) and re-point the detector at the
// Anthropic SDK's overload / credit error shapes:
//   - HTTP 429 (rate limit) and HTTP 529 (overloaded): transient pressure.
//   - HTTP 402 (payment required) / 403 with a credit/billing message:
//     insufficient credit.
// Detection unwraps wrapper shapes (a `.errors[]` array as Stafr's
// RetryError used, and a single-level `.cause` chain) so a wrapped
// overload error still trips the circuit instead of falling through to a
// generic LLM_INFERENCE_FAILED.
//
// This circuit CAN fire (the Anthropic SDK throws APIError subclasses
// carrying `status`), so it is not a dead no-op. It is intentionally
// thin: a single in-process open window, no cross-replica coordination
// (that is an ops concern a later stage can layer on).

/** How long the circuit stays open once tripped. */
export const CIRCUIT_OPEN_MS = 60_000;

interface CircuitState {
  openUntil: number;
}

const _state: CircuitState = { openUntil: 0 };

/**
 * Open (or refresh) the circuit. Returns true the first time it
 * transitions from closed to open within a window (so the caller can
 * fire a one-shot operator signal), false if it was already open.
 */
export function openOverloadCircuit(now: number = Date.now()): boolean {
  const wasOpen = now < _state.openUntil;
  _state.openUntil = now + CIRCUIT_OPEN_MS;
  return !wasOpen;
}

/** Whether the circuit is currently open. */
export function isOverloadCircuitOpen(now: number = Date.now()): boolean {
  return now < _state.openUntil;
}

/** Test-only reset. Throws under production so a barrel re-export cannot reach it. */
export function __resetOverloadCircuitForTests(): void {
  if (process.env["NODE_ENV"] === "production") {
    throw new Error("__resetOverloadCircuitForTests must not be called in production");
  }
  _state.openUntil = 0;
}

/** HTTP statuses that indicate provider overload / credit exhaustion. */
const OVERLOAD_STATUSES = new Set<number>([402, 429, 529]);

function statusOf(e: unknown): number | undefined {
  if (e == null || typeof e !== "object") return undefined;
  // @anthropic-ai/sdk APIError exposes a numeric `status`. Some shapes
  // use `statusCode`; accept either.
  const status = (e as { status?: unknown }).status;
  if (typeof status === "number") return status;
  const statusCode = (e as { statusCode?: unknown }).statusCode;
  if (typeof statusCode === "number") return statusCode;
  return undefined;
}

function isDirectOverload(e: unknown): boolean {
  const status = statusOf(e);
  if (status !== undefined && OVERLOAD_STATUSES.has(status)) return true;
  // 403 with a credit/billing signal (some plans surface credit
  // exhaustion as a 403 rather than a 402).
  if (status === 403 && e != null && typeof e === "object") {
    const msg = String((e as { message?: unknown }).message ?? "").toLowerCase();
    if (msg.includes("credit") || msg.includes("billing") || msg.includes("insufficient")) {
      return true;
    }
  }
  return false;
}

/**
 * Detect a provider overload / credit error, unwrapping the same wrapper
 * shapes Stafr handled (a `.errors[]` retry-wrapper array and a
 * single-level `.cause` chain). Returns true for a direct hit or a
 * wrapped hit; false otherwise (the catch site then falls through to its
 * generic handling).
 */
export function isOverloadError(e: unknown): boolean {
  // Direct hit.
  if (isDirectOverload(e)) return true;

  if (e != null && typeof e === "object") {
    // Retry-wrapper: the SDK may wrap a non-retryable failure after a
    // transient retry as `{ errors: [...inner] }`. The marker lives on
    // the inner errors, not the wrapper. Duck-type on the array shape.
    const innerErrors = (e as { errors?: unknown }).errors;
    if (Array.isArray(innerErrors)) {
      for (const inner of innerErrors) {
        if (isDirectOverload(inner)) return true;
      }
    }
    // `new Error(msg, { cause: apiError })` wrap. Single-level unwrap;
    // we deliberately do NOT recurse into cause.cause.
    const cause = (e as { cause?: unknown }).cause;
    if (isDirectOverload(cause)) return true;
  }
  return false;
}
