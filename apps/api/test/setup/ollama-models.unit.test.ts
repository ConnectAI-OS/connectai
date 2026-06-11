// S7 (TASK-20) unit tests for the Ollama required-model probe + pull driver, against a MOCKED
// Ollama (an injected fetch that serves /api/tags + an /api/pull NDJSON stream). No docker, no real
// Ollama: this isolates the present/missing/pulling + progressPct logic.
//
// Asserts:
//   - probeRequiredModels: both required models PRESENT when /api/tags lists them (incl. the
//     bare-name vs :latest match); MISSING when absent; reachable:false (not a throw) when Ollama is
//     unreachable; ready only when both present.
//   - startModelPull + the NDJSON reader: a pull moves the model to "pulling" with a rising
//     progressPct derived from completed/total, then "present" once /api/tags reflects it after a
//     success line; an error line drops the pull (model reads missing again, retriable).
//
// No em dashes (CLAUDE.md).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  probeRequiredModels,
  startModelPull,
  consumePullStream,
  requiredModelNames,
  ollamaBaseUrl,
} from "../../src/application/services/setup/ollama-models.js";
import {
  __resetPullRegistryForTest,
  getPull,
  isPulling,
} from "../../src/application/services/setup/ollama-pull-registry.js";

const { chat, embed } = requiredModelNames();

// A controllable fetch double: a tags responder + a pull-stream responder.
function tagsFetch(presentNames: string[]): typeof fetch {
  return (async (url: string | URL) => {
    const u = String(url);
    if (u.endsWith("/api/tags")) {
      return new Response(JSON.stringify({ models: presentNames.map((name) => ({ name })) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch ${u}`);
  }) as unknown as typeof fetch;
}

function unreachableFetch(): typeof fetch {
  return (async () => {
    throw new Error("ECONNREFUSED");
  }) as unknown as typeof fetch;
}

// Build a ReadableStream of NDJSON lines (each object on its own line).
function ndjsonStream(lines: object[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(enc.encode(JSON.stringify(line) + "\n"));
      }
      controller.close();
    },
  });
}

beforeEach(() => {
  __resetPullRegistryForTest();
});

afterEach(() => {
  __resetPullRegistryForTest();
});

describe("ollamaBaseUrl", () => {
  it("defaults to localhost:11434 and strips a trailing slash", () => {
    const saved = process.env["OLLAMA_BASE_URL"];
    delete process.env["OLLAMA_BASE_URL"];
    expect(ollamaBaseUrl()).toBe("http://localhost:11434");
    process.env["OLLAMA_BASE_URL"] = "http://ollama:11434/";
    expect(ollamaBaseUrl()).toBe("http://ollama:11434");
    if (saved === undefined) delete process.env["OLLAMA_BASE_URL"];
    else process.env["OLLAMA_BASE_URL"] = saved;
  });
});

describe("probeRequiredModels", () => {
  it("reports both required models PRESENT when /api/tags lists them", async () => {
    const res = await probeRequiredModels({ fetchFn: tagsFetch([chat, embed]) });
    expect(res.reachable).toBe(true);
    expect(res.ready).toBe(true);
    const byRole = Object.fromEntries(res.models.map((m) => [m.role, m]));
    expect(byRole.chat.status).toBe("present");
    expect(byRole.embed.status).toBe("present");
  });

  it("matches a bare required name against a :latest tag (and vice versa)", async () => {
    // Ollama stores `<name>:latest` for a bare-name pull. The required names default to bare
    // (qwen3.5:latest is already tagged; mxbai-embed-large is bare), so serve the :latest forms.
    const res = await probeRequiredModels({
      fetchFn: tagsFetch([`${chat.split(":")[0]}:latest`, `${embed}:latest`]),
    });
    const byRole = Object.fromEntries(res.models.map((m) => [m.role, m]));
    expect(byRole.chat.status).toBe("present");
    expect(byRole.embed.status).toBe("present");
  });

  it("reports MISSING models when /api/tags does not list them", async () => {
    const res = await probeRequiredModels({ fetchFn: tagsFetch([]) });
    expect(res.reachable).toBe(true);
    expect(res.ready).toBe(false);
    expect(res.models.every((m) => m.status === "missing")).toBe(true);
  });

  it("reports reachable:false with a named cause (not a throw) when Ollama is unreachable", async () => {
    const res = await probeRequiredModels({ fetchFn: unreachableFetch() });
    expect(res.reachable).toBe(false);
    expect(res.ready).toBe(false);
    expect(res.detail).toMatch(/not reachable/i);
    // Both models read missing while the registry has no in-flight pull.
    expect(res.models.every((m) => m.status === "missing")).toBe(true);
  });
});

describe("startModelPull + NDJSON progress", () => {
  it("drives a pull from missing -> pulling (rising progressPct) -> present", async () => {
    // The pull fetch returns a streaming body we hold so we can feed lines and observe progress.
    let pullBodyController!: ReadableStreamDefaultController<Uint8Array>;
    const enc = new TextEncoder();
    const pullBody = new ReadableStream<Uint8Array>({
      start(c) {
        pullBodyController = c;
      },
    });

    let presentNames: string[] = [];
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/tags")) {
        return new Response(JSON.stringify({ models: presentNames.map((name) => ({ name })) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.endsWith("/api/pull") && init?.method === "POST") {
        return new Response(pullBody, { status: 200 });
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as unknown as typeof fetch;

    // Before the pull: the model is missing.
    let probe = await probeRequiredModels({ fetchFn });
    expect(probe.models.find((m) => m.role === "chat")!.status).toBe("missing");

    // Start the pull. consumePullStream runs in the background reading pullBody.
    const start = await startModelPull(chat, { fetchFn });
    expect(start.status).toBe("pulling");
    expect(isPulling(chat)).toBe(true);

    // Feed a progress line (25%) and let the microtask queue drain.
    pullBodyController.enqueue(
      enc.encode(JSON.stringify({ status: "downloading", completed: 25, total: 100 }) + "\n"),
    );
    await new Promise((r) => setTimeout(r, 5));
    expect(getPull(chat)?.progressPct).toBe(25);

    // The probe now reports "pulling" with the progress.
    probe = await probeRequiredModels({ fetchFn });
    const chatModel = probe.models.find((m) => m.role === "chat")!;
    expect(chatModel.status).toBe("pulling");
    expect(chatModel.progressPct).toBe(25);

    // Feed more progress, then a terminal success, then close the stream.
    pullBodyController.enqueue(
      enc.encode(JSON.stringify({ status: "downloading", completed: 90, total: 100 }) + "\n"),
    );
    pullBodyController.enqueue(enc.encode(JSON.stringify({ status: "success" }) + "\n"));
    presentNames = [chat]; // /api/tags now lists it
    pullBodyController.close();
    await new Promise((r) => setTimeout(r, 5));

    // The model is no longer pulling, and the probe (reading /api/tags) reports it present.
    expect(isPulling(chat)).toBe(false);
    probe = await probeRequiredModels({ fetchFn });
    expect(probe.models.find((m) => m.role === "chat")!.status).toBe("present");
  });

  it("an error line DROPS the pull so the model reads missing again (retriable)", async () => {
    await consumePullStream(chat, ndjsonStream([
      { status: "downloading", completed: 10, total: 100 },
      { error: "model not found" },
    ]));
    // The pull was dropped (failPull deletes the entry), so a subsequent probe (no tags) is missing.
    expect(isPulling(chat)).toBe(false);
    const res = await probeRequiredModels({ fetchFn: tagsFetch([]) });
    expect(res.models.find((m) => m.role === "chat")!.status).toBe("missing");
  });

  it("race-7: marks the model 'pulling' (progress 0) on the POST handshake BEFORE any NDJSON line", async () => {
    // The pull body is held open and emits NOTHING, modeling the window between the upstream
    // handshake completing and the first NDJSON progress line arriving. The registry must already
    // read 'pulling' at progress 0 in that window so a concurrent GET poll never sees 'missing'.
    const noLines = new ReadableStream<Uint8Array>({ start() {} }); // open, but never emits a line
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/tags")) {
        // /api/tags still does NOT list the model: it is only the registry slot, claimed by the
        // POST, that must make the probe report 'pulling' before any NDJSON progress arrives.
        return new Response(JSON.stringify({ models: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.endsWith("/api/pull") && init?.method === "POST") {
        return new Response(noLines, { status: 200 });
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as unknown as typeof fetch;

    const start = await startModelPull(chat, { fetchFn });
    expect(start.status).toBe("pulling");

    // Immediately after the POST resolves, and BEFORE any NDJSON line, the registry reads 'pulling'
    // at progress 0, and a probe (whose /api/tags shows the model absent) still reports 'pulling'.
    expect(isPulling(chat)).toBe(true);
    expect(getPull(chat)?.progressPct).toBe(0);
    const probe = await probeRequiredModels({ fetchFn });
    const chatModel = probe.models.find((m) => m.role === "chat")!;
    expect(chatModel.status).toBe("pulling");
    expect(chatModel.progressPct).toBe(0);
  });

  it("race-7: a FAILED upstream open (!res.ok) reverts the slot so the model reads missing (retriable)", async () => {
    const failOpenFetch = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/tags")) {
        return new Response(JSON.stringify({ models: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.endsWith("/api/pull") && init?.method === "POST") {
        // Upstream rejects the open with a non-2xx: startModelPull must revert the optimistic slot.
        return new Response("nope", { status: 500 });
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as unknown as typeof fetch;

    await expect(startModelPull(chat, { fetchFn: failOpenFetch })).rejects.toThrow(/not reachable/i);
    // The slot was reverted (failPull), so the model reads 'missing' again and a re-pull is allowed.
    expect(isPulling(chat)).toBe(false);
    const probe = await probeRequiredModels({ fetchFn: failOpenFetch });
    expect(probe.models.find((m) => m.role === "chat")!.status).toBe("missing");
  });

  it("race-7: a connection error on the upstream open reverts the slot (missing, retriable)", async () => {
    const throwingPullFetch = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/tags")) {
        return new Response(JSON.stringify({ models: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.endsWith("/api/pull") && init?.method === "POST") {
        throw new Error("ECONNREFUSED");
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as unknown as typeof fetch;

    await expect(startModelPull(chat, { fetchFn: throwingPullFetch })).rejects.toThrow(/not reachable/i);
    expect(isPulling(chat)).toBe(false);
    const probe = await probeRequiredModels({ fetchFn: throwingPullFetch });
    expect(probe.models.find((m) => m.role === "chat")!.status).toBe("missing");
  });

  it("is idempotent: startModelPull on an already-pulling model does not start a second pull", async () => {
    const never = new ReadableStream<Uint8Array>({ start() {} }); // never emits
    const fetchFn = (async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith("/api/pull") && init?.method === "POST") {
        return new Response(never, { status: 200 });
      }
      throw new Error("unexpected");
    }) as unknown as typeof fetch;

    const first = await startModelPull(chat, { fetchFn });
    expect(first.status).toBe("pulling");
    const second = await startModelPull(chat, { fetchFn });
    expect(second.status).toBe("pulling");
    expect(isPulling(chat)).toBe(true);
  });
});
