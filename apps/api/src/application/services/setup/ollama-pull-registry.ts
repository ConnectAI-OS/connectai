// S7 (TASK-20): the process-global Ollama model-pull progress registry.
//
// A model pull (`ollama pull <model>`) is a multi-GB, multi-minute operation. The wizard
// triggers it via POST /setup/inference/models/pull and then POLLS GET /setup/inference/models
// for progress. There is no DB row for an in-flight pull (it is ephemeral, per-process), so we
// track it HERE in a small in-memory Map keyed by model name.
//
// Bounded: at most one active pull per model. startPull is a no-op if a pull for that model is
// already in flight (the route guards present/pulling before calling). Fault-isolated: a failed
// pull DROPS its entry so the next GET reports the model `missing` again (honest, retriable),
// rather than wedging it in a permanent "pulling" state.
//
// This module owns ONLY the progress state. The NDJSON stream reading lives in ollama-models.ts,
// which calls back into setProgress / finishPull / failPull.
//
// No em dashes (CLAUDE.md).

export type PullState = "pulling" | "done" | "error";

export interface PullEntry {
  model: string;
  state: PullState;
  /** 0..100, best-effort from the NDJSON completed/total stream. */
  progressPct: number;
  startedAt: number;
  /** A named cause when state === "error" (never surfaced verbatim to the client). */
  detail?: string;
}

const registry = new Map<string, PullEntry>();

/** True when a pull for this model is currently in flight. */
export function isPulling(model: string): boolean {
  return registry.get(model)?.state === "pulling";
}

/** Snapshot the current pull entry for a model (or undefined when none has run). */
export function getPull(model: string): PullEntry | undefined {
  return registry.get(model);
}

/**
 * Begin tracking a pull. Returns false (no-op) if one is already in flight for this model, so the
 * route can enforce "one pull per model at a time". Resets progress to 0.
 */
export function beginPull(model: string): boolean {
  if (isPulling(model)) return false;
  registry.set(model, { model, state: "pulling", progressPct: 0, startedAt: Date.now() });
  return true;
}

/** Update the best-effort progress for an in-flight pull (clamped 0..100). */
export function setProgress(model: string, progressPct: number): void {
  const entry = registry.get(model);
  if (!entry || entry.state !== "pulling") return;
  entry.progressPct = Math.max(0, Math.min(100, Math.round(progressPct)));
}

/** Mark a pull complete (success). The model should now appear in /api/tags. */
export function finishPull(model: string): void {
  const entry = registry.get(model);
  if (!entry) return;
  entry.state = "done";
  entry.progressPct = 100;
}

/**
 * Mark a pull failed and DROP it, so the next status read reports the model `missing` again
 * (retriable) rather than a stuck "pulling". The detail is kept for server-side logging only.
 */
export function failPull(model: string, detail: string): void {
  const entry = registry.get(model);
  if (!entry) {
    registry.set(model, { model, state: "error", progressPct: 0, startedAt: Date.now(), detail });
  } else {
    entry.state = "error";
    entry.detail = detail;
  }
  // Drop so a subsequent GET (which reads /api/tags) reports the true present/missing state and a
  // re-pull is allowed.
  registry.delete(model);
}

/** Test-only: clear the registry between tests. Never called in production. */
export function __resetPullRegistryForTest(): void {
  registry.clear();
}
