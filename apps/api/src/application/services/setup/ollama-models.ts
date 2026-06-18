// S7 (TASK-20, REQ-O3 / REQ-S2): the Ollama required-model status probe + the pull driver.
//
// The self-host default inference path is local Ollama. Two models are REQUIRED before the brain
// can answer: the chat model (OLLAMA_MODEL) and the embedding model (OLLAMA_EMBED_MODEL). On a
// fresh box neither is pulled, so the wizard must (a) report each required model's present/missing
// state and (b) drive `ollama pull` with live progress. This module owns both, against the Ollama
// HTTP API (GET /api/tags lists present models; POST /api/pull streams NDJSON progress).
//
// FAULT-ISOLATED + TIMEOUT-BOUNDED: the status probe is AbortSignal-bounded and NEVER throws on an
// unreachable Ollama; it returns reachable:false with a named cause so the wizard renders an honest
// "missing / unreachable" state instead of a 500 (REQ-W3, design-brief C-5).
//
// S3 GUARD: this module is reached ONLY when the resolved inference mode is "local" (the route
// guards mode). It talks to the operator's own Ollama, never the ConnectAI gateway.
//
// The fetch is injectable (`fetchFn`) so tests drive /api/tags + /api/pull NDJSON with a mock.
//
// No em dashes (CLAUDE.md).

import {
  OLLAMA_LOCAL_MODEL,
  OLLAMA_EMBED_MODEL,
} from "@connectai/inference";
import {
  beginPull,
  failPull,
  finishPull,
  getPull,
  isPulling,
  setProgress,
} from "./ollama-pull-registry.js";

const OLLAMA_BASE_URL_DEFAULT = "http://localhost:11434";
const DEFAULT_PROBE_TIMEOUT_MS = 1500;

export type ModelRole = "chat" | "embed";
export type ModelStatus = "present" | "missing" | "pulling";

export interface RequiredModel {
  name: string;
  role: ModelRole;
  status: ModelStatus;
  /** Present only while status === "pulling": 0..100 best-effort. */
  progressPct?: number;
}

export interface ModelsProbeResult {
  reachable: boolean;
  /** A named cause when not reachable (or a short note). */
  detail?: string;
  models: RequiredModel[];
  /** True only when every required model is present. The wizard gates "ready to query" on this. */
  ready: boolean;
}

export interface RequiredModelNames {
  chat: string;
  embed: string;
}

/** The Ollama base URL the operator's instance uses (env-overridable). */
export function ollamaBaseUrl(override?: string): string {
  return (override ?? process.env["OLLAMA_BASE_URL"] ?? OLLAMA_BASE_URL_DEFAULT).trim().replace(/\/$/, "");
}

/** The two REQUIRED model names, resolved from the inference catalog (OLLAMA_MODEL / OLLAMA_EMBED_MODEL). */
export function requiredModelNames(override?: Partial<RequiredModelNames>): RequiredModelNames {
  return {
    chat: override?.chat?.trim() || OLLAMA_LOCAL_MODEL.modelId,
    embed: override?.embed?.trim() || OLLAMA_EMBED_MODEL.modelId,
  };
}

/** True when `name` is one of the two required model names (the only pullable models). */
export function isRequiredModel(name: string, override?: Partial<RequiredModelNames>): boolean {
  const { chat, embed } = requiredModelNames(override);
  return name === chat || name === embed;
}

/**
 * Normalize an Ollama tag name for comparison: Ollama stores `qwen3.5:latest` for a pull of
 * `qwen3.5`, so we compare the bare name AND the :latest form.
 */
function tagMatches(tagName: string, required: string): boolean {
  if (tagName === required) return true;
  const reqBase = required.includes(":") ? required : `${required}:latest`;
  const tagBase = tagName.includes(":") ? tagName : `${tagName}:latest`;
  return reqBase === tagBase;
}

interface OllamaTagsResponse {
  models?: Array<{ name?: string; model?: string }>;
}

/**
 * Probe Ollama for the two required models. Queries GET /api/tags once (timeout-bounded). For each
 * required model: `pulling` (+ progressPct) if a pull is in flight, else `present` if /api/tags
 * lists it, else `missing`. Unreachable Ollama -> reachable:false + both models `missing` (unless a
 * pull is mid-flight in the registry), never a throw.
 */
export async function probeRequiredModels(deps: {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  baseUrl?: string;
  modelNames?: Partial<RequiredModelNames>;
} = {}): Promise<ModelsProbeResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const base = ollamaBaseUrl(deps.baseUrl);
  const { chat, embed } = requiredModelNames(deps.modelNames);
  const roles: Array<{ name: string; role: ModelRole }> = [
    { name: chat, role: "chat" },
    { name: embed, role: "embed" },
  ];

  let present = new Set<string>();
  let reachable = false;
  let detail: string | undefined;

  try {
    const signal = AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS);
    const res = await fetchFn(`${base}/api/tags`, { method: "GET", signal });
    if (!res.ok) {
      detail = `Ollama returned HTTP ${res.status} from ${base}`;
    } else {
      reachable = true;
      const body = (await res.json()) as OllamaTagsResponse;
      const tags = (body.models ?? [])
        .map((m) => m.name ?? m.model ?? "")
        .filter((n) => n.length > 0);
      present = new Set(tags);
    }
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    detail = `Ollama is not reachable at ${base}: ${msg}`;
  }

  const models: RequiredModel[] = roles.map(({ name, role }) => {
    if (isPulling(name)) {
      return { name, role, status: "pulling", progressPct: getPull(name)?.progressPct ?? 0 };
    }
    const isPresent = [...present].some((tag) => tagMatches(tag, name));
    return { name, role, status: isPresent ? "present" : "missing" };
  });

  const ready = reachable && models.every((m) => m.status === "present");
  return { reachable, detail, models, ready };
}

export interface PullStartResult {
  model: string;
  status: ModelStatus;
}

export class OllamaUnreachableError extends Error {
  constructor(base: string, cause: string) {
    super(`Ollama is not reachable at ${base}: ${cause}`);
    this.name = "OllamaUnreachableError";
  }
}

/**
 * Start an `ollama pull` for a required model by proxying POST /api/pull (stream:true). Returns
 * immediately with status "pulling"; the NDJSON is consumed in the background, updating the pull
 * registry so GET reflects progress. Idempotent: if the model is already pulling, returns "pulling"
 * without starting a second pull.
 *
 * race-7: the registry slot is claimed (beginPull) SYNCHRONOUSLY BEFORE opening the upstream Ollama
 * stream, not after. This makes "a pull POST has been accepted" observable on the very next GET, so
 * a concurrent GET poll in the window between the POST and the upstream handshake reads "pulling"
 * (progress 0) instead of "missing". The client reconciliation then never prunes the just-issued
 * pull, and the route's idempotency guard reliably short-circuits a concurrent duplicate POST.
 *
 * If the upstream open then FAILS (connection error, !res.ok, no body), failPull reverts the slot so
 * the model reads `missing` again and the operator can retry. The route maps the thrown
 * OllamaUnreachableError to a named 502, never a 500. A mid-stream failure likewise DROPS the
 * registry entry (failPull) so the model reads `missing` again.
 */
export async function startModelPull(
  model: string,
  deps: { fetchFn?: typeof fetch; baseUrl?: string } = {},
): Promise<PullStartResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const base = ollamaBaseUrl(deps.baseUrl);

  // race-7: claim the slot first. beginPull returns false if a pull is already in flight, which
  // both enforces "one pull per model" and short-circuits a duplicate without a second upstream POST.
  if (!beginPull(model)) {
    return { model, status: "pulling" };
  }

  let res: Response;
  try {
    res = await fetchFn(`${base}/api/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: model, stream: true }),
    });
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    // The upstream connect failed: revert the optimistic slot so the model is retriable.
    failPull(model, msg);
    throw new OllamaUnreachableError(base, msg);
  }

  if (!res.ok || !res.body) {
    // The upstream rejected the open: revert the slot so the model reads `missing` again.
    failPull(model, `pull request returned HTTP ${res.status}`);
    throw new OllamaUnreachableError(base, `pull request returned HTTP ${res.status}`);
  }

  // The slot is already claimed (beginPull above); kick off the background NDJSON reader.
  // Drain the NDJSON in the background; do NOT await (the wizard polls GET for progress).
  void consumePullStream(model, res.body).catch((cause) => {
    const msg = cause instanceof Error ? cause.message : String(cause);
    failPull(model, msg);
  });

  return { model, status: "pulling" };
}

interface OllamaPullLine {
  status?: string;
  completed?: number;
  total?: number;
  error?: string;
}

/**
 * Read the Ollama /api/pull NDJSON stream line by line, updating the pull registry. Each line may
 * carry { status, completed, total }; we map completed/total to a 0..100 percentage. A line with
 * `error` fails the pull; a terminal `status: "success"` finishes it.
 */
export async function consumePullStream(
  model: string,
  body: ReadableStream<Uint8Array>,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawSuccess = false;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const raw = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!raw) continue;
        let line: OllamaPullLine;
        try {
          line = JSON.parse(raw) as OllamaPullLine;
        } catch {
          continue; // skip a malformed line, keep draining
        }
        if (line.error) {
          failPull(model, line.error);
          return;
        }
        if (typeof line.total === "number" && line.total > 0 && typeof line.completed === "number") {
          setProgress(model, (line.completed / line.total) * 100);
        }
        if (line.status === "success") {
          sawSuccess = true;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (sawSuccess) {
    finishPull(model);
  } else {
    // Stream ended without an explicit success line. Treat as complete-but-unconfirmed: mark done
    // so the next /api/tags read confirms presence; if it is genuinely absent the GET reports
    // missing (finishPull only flips registry state, /api/tags is the source of truth).
    finishPull(model);
  }
}
