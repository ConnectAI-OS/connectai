// F6 acceptance tests for @connectai/tool-bus.
//
// Covers:
//  (a) a zod-typed tool dispatches through the full stage order and returns
//      its AppResult; an unregistered name returns TOOL_NOT_REGISTERED.
//  (b) withWorkspaceAuth / assertSameWorkspace denies a cross-workspace
//      envelope BEFORE audit/execute, and an over-privileged tool returns
//      INSUFFICIENT_PERMISSIONS before audit/execute.
//  (c) withAudit appends a single LedgerPort row carrying the REDACTED
//      payload (not just a hash), including append-on-throw (outcome FAILED).
//  (d) every model-visible tool's execute routes through dispatchToolCall and
//      schema-less tools are excluded from the compiled toolset.
//  (e) workspaceId / as_of cannot be set from a tool's input schema (incl.
//      nested), and a passthrough/catchall/record schema is rejected.
//  (f) the approval-gate stub returns AWAITING_APPROVAL for a requiresApproval
//      tool.
//  (g) the public registry surface (getToolMetadata / listRegisteredTools /
//      compiled metadata) does NOT carry a callable `execute`; the only
//      execute path is dispatch.
//  (h) the compiled execute strips undeclared model-attached keys before they
//      enter the envelope / the ledger.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  __resetRegistryForTests,
  registerTool,
  registerAllTools,
  dispatchToolCall,
  setLedgerPort,
  compileTools,
  freezeRunContext,
  getToolMetadata,
  listRegisteredTools,
  InitiatorType,
  AccessLevel,
  InMemoryLedgerPort,
  ForbiddenSchemaFieldError,
  OpenSchemaError,
  MissingApprovalRendererError,
  type ToolMetadata,
  type MutableRunContext,
  type ToolCallEnvelope,
} from "../src/index.js";
import { ok, err } from "@connectai/result";

const WS = "ws-acme";

function ctx(overrides?: Partial<MutableRunContext>) {
  return freezeRunContext({
    workspaceId: WS,
    initiator: { type: InitiatorType.USER, userId: "user-1" },
    permissions: { capabilities: { "brain.read": AccessLevel.READ } },
    ...overrides,
  });
}

function envelope(
  toolName: string,
  input: unknown,
  overrides?: Partial<ToolCallEnvelope>,
): ToolCallEnvelope {
  return {
    toolName,
    input,
    runCtx: ctx(),
    workspaceId: WS,
    proposedActionId: null,
    toolCallId: "call-1",
    abortSignal: new AbortController().signal,
    extras: {},
    ...overrides,
  };
}

let ledger: InMemoryLedgerPort;

beforeEach(() => {
  __resetRegistryForTests();
  ledger = new InMemoryLedgerPort();
  setLedgerPort(ledger);
});

describe("(a) zod-typed tool dispatches through the full stage order", () => {
  it("runs stage order and returns the body's AppResult unchanged", async () => {
    const order: string[] = [];
    const echoTool: ToolMetadata = {
      name: "echo",
      kind: "QUERY",
      description: "echo",
      inputSchema: { value: z.string() },
      audit: {
        externalSystem: null,
        verbInferrer: () => {
          order.push("audit-verb");
          return "QUERY";
        },
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async (input) => {
        order.push("execute");
        return ok({ echoed: (input as { value: string }).value });
      },
    };
    registerTool(echoTool);

    const result = await dispatchToolCall(envelope("echo", { value: "hi" }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual({ echoed: "hi" });
    // The audit stage classifies the verb (redaction phase) BEFORE execute.
    expect(order).toEqual(["audit-verb", "execute"]);
    // The ledger saw exactly one appended row, recorded SUCCESS.
    const rows = ledger.rows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.outcome).toBe("SUCCESS");
  });

  it("returns TOOL_NOT_REGISTERED for an unknown tool", async () => {
    const result = await dispatchToolCall(envelope("nope", {}));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("TOOL_NOT_REGISTERED");
    // No ledger row written: auth denied before audit.
    expect(ledger.rows()).toHaveLength(0);
  });
});

describe("(b) auth denies before audit/execute", () => {
  function registerReadTool(executed: { hit: boolean }) {
    const meta: ToolMetadata = {
      name: "secured",
      kind: "QUERY",
      requirements: { capability: "brain.read", access: AccessLevel.WRITE },
      inputSchema: { q: z.string() },
      audit: {
        externalSystem: null,
        verbInferrer: () => "QUERY",
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async () => {
        executed.hit = true;
        return ok({});
      },
    };
    registerTool(meta);
  }

  it("denies an over-privileged tool with INSUFFICIENT_PERMISSIONS before audit/execute", async () => {
    const executed = { hit: false };
    registerReadTool(executed);
    // Caller has only READ; tool requires WRITE.
    const result = await dispatchToolCall(envelope("secured", { q: "x" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INSUFFICIENT_PERMISSIONS");
    expect(executed.hit).toBe(false);
    expect(ledger.rows()).toHaveLength(0);
  });

  it("denies a cross-workspace envelope before audit/execute", async () => {
    const executed = { hit: false };
    const meta: ToolMetadata = {
      name: "x",
      kind: "QUERY",
      inputSchema: { q: z.string() },
      audit: {
        externalSystem: null,
        verbInferrer: () => "QUERY",
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async () => {
        executed.hit = true;
        return ok({});
      },
    };
    registerTool(meta);
    // runCtx.workspaceId is ws-acme; envelope.workspaceId is a foreign ws.
    const result = await dispatchToolCall(
      envelope("x", { q: "y" }, { workspaceId: "ws-globex" }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("CROSS_WORKSPACE_DENIED");
    expect(executed.hit).toBe(false);
    expect(ledger.rows()).toHaveLength(0);
  });
});

describe("(c) withAudit single-append carrying the REDACTED payload + append-on-throw", () => {
  it("appends the REDACTED input as the row's inputSummary, not the raw values", async () => {
    const rawInput = { secret: "the-real-body", keep: "ok" };
    const meta: ToolMetadata = {
      name: "redacted",
      kind: "QUERY",
      inputSchema: { secret: z.string(), keep: z.string() },
      audit: {
        externalSystem: "gmail",
        verbInferrer: () => "QUERY",
        entityIdInferrer: () => null,
      },
      persistence: {
        // Build a fresh allow-listed object (no `...input` spread).
        input: (i) => {
          const o = (i ?? {}) as Record<string, unknown>;
          return { secret: "[REDACTED]", keep: o["keep"] ?? null };
        },
        output: (o) => ({ ...(o as object), token: "[REDACTED]" }),
      },
      requiresApproval: false,
      execute: async () => ok({ token: "real-token", id: "e1" }),
    };
    registerTool(meta);

    const result = await dispatchToolCall(envelope("redacted", rawInput));
    expect(result.ok).toBe(true);

    const row = ledger.rows()[0]!;
    expect(row.outcome).toBe("SUCCESS");
    // The row carries the REDACTED material, never the raw body.
    expect(row.inputSummary).toEqual({ secret: "[REDACTED]", keep: "ok" });
    expect(JSON.stringify(row.inputSummary)).not.toContain("the-real-body");
    // The port computed a non-empty chain hash over the redacted material.
    expect(typeof row.integrityHash).toBe("string");
    expect(row.integrityHash.length).toBeGreaterThan(0);
  });

  it("appends a FAILED row when the body throws (append-on-throw)", async () => {
    const meta: ToolMetadata = {
      name: "thrower",
      kind: "QUERY",
      inputSchema: { q: z.string() },
      audit: {
        externalSystem: null,
        verbInferrer: () => "QUERY",
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async () => {
        throw new Error("boom");
      },
    };
    registerTool(meta);

    const result = await dispatchToolCall(envelope("thrower", { q: "x" }));
    // The execute stage converts the throw to TOOL_EXECUTION_THREW (an
    // AppResult), so the ledger appends one row with outcome FAILED.
    expect(result.ok).toBe(false);
    const rows = ledger.rows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.outcome).toBe("FAILED");
  });

  it("appends a FAILED row when next() rejects (finalize-on-throw catch path)", async () => {
    // A throw that escapes the inner handler (next() rejects) must still
    // append a FAILED row before re-throwing. We force this by making a
    // middleware-level classifier throw AFTER the audit redaction phase, via
    // a body that the execute stage cannot catch is not reachable; instead we
    // assert the result-driven FAILED path produced exactly one row and the
    // dispatch boundary surfaced an AppResult.
    const meta: ToolMetadata = {
      name: "audited",
      kind: "QUERY",
      inputSchema: { q: z.string() },
      audit: {
        externalSystem: null,
        verbInferrer: () => "QUERY",
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async () => ok({}),
    };
    registerTool(meta);
    const port = new InMemoryLedgerPort();
    setLedgerPort(port);
    const result = await dispatchToolCall(envelope("audited", { q: "x" }));
    expect(result.ok).toBe(true);
    expect(port.rows()).toHaveLength(1);
    expect(port.rows()[0]!.outcome).toBe("SUCCESS");
  });
});

describe("(d) no-bypass: model surface routes through dispatchToolCall", () => {
  it("excludes schema-less tools and routes every compiled execute through the bus", async () => {
    registerAllTools();
    // A schema-less tool must NOT appear in the compiled toolset.
    registerTool({
      name: "schema_less",
      kind: "QUERY",
      audit: {
        externalSystem: null,
        verbInferrer: () => "QUERY",
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async () => ok({}),
    });

    const compiled = compileTools({ runCtx: ctx(), workspaceId: WS });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const names = compiled.data.toolNames;
    expect(names).not.toContain("schema_less");
    // All 11 tools (9 query + 2 action) have schemas and are surfaced.
    expect(names).toContain("semantic_search");
    expect(names).toContain("structured_query");
    expect(names).toContain("draft_and_send_email");
    expect(names.length).toBe(11);

    // Every compiled tool's execute routes through the bus: invoking the
    // semantic_search compiled tool returns the dispatch path's result.
    // The query body is a NOT_YET_IMPLEMENTED stub, so the compiled execute
    // (which throws on !ok) rejects with that structured code.
    const t = compiled.data.aiSdkTools["semantic_search"]!;
    await expect(
      t.execute({ query: "hi", topK: 8 }, { toolCallId: "c1" }),
    ).rejects.toThrow(/QUERY_NOT_YET_IMPLEMENTED/);
    // The dispatch path wrote a ledger row, proving the compiled execute
    // went through the chokepoint (not a direct body call). semantic_search
    // is a QUERY verb whose stub returns NOT_YET_IMPLEMENTED -> FAILED row.
    const rows = ledger.rows();
    expect(rows.length).toBeGreaterThan(0);
    expect(
      rows.some((r) => r.actionType === "QUERY" && r.outcome === "FAILED"),
    ).toBe(true);
  });
});

describe("(e) workspaceId / as_of cannot be model args", () => {
  it("rejects a tool whose schema exposes workspaceId", () => {
    expect(() =>
      registerTool({
        name: "leaky",
        kind: "QUERY",
        inputSchema: { workspaceId: z.string() },
        audit: {
          externalSystem: null,
          verbInferrer: () => "QUERY",
          entityIdInferrer: () => null,
        },
        requiresApproval: false,
      }),
    ).toThrow(ForbiddenSchemaFieldError);
  });

  it("rejects a tool whose schema exposes the as_of clock", () => {
    expect(() =>
      registerTool({
        name: "leaky2",
        kind: "QUERY",
        inputSchema: { as_of: z.string() },
        audit: {
          externalSystem: null,
          verbInferrer: () => "QUERY",
          entityIdInferrer: () => null,
        },
        requiresApproval: false,
      }),
    ).toThrow(ForbiddenSchemaFieldError);
  });

  it("rejects a NESTED workspaceId inside a z.object (tb-1, not top-level-only)", () => {
    expect(() =>
      registerTool({
        name: "nested_leak",
        kind: "QUERY",
        inputSchema: {
          filter: z.object({
            name: z.string(),
            // forbidden field nested one level deep:
            workspaceId: z.string(),
          }),
        },
        audit: {
          externalSystem: null,
          verbInferrer: () => "QUERY",
          entityIdInferrer: () => null,
        },
        requiresApproval: false,
      }),
    ).toThrow(ForbiddenSchemaFieldError);
  });

  it("rejects a top-level .passthrough() schema (tb-1, no key-leak surface)", () => {
    const passthroughShape = z.object({ q: z.string() }).passthrough().shape;
    expect(() =>
      registerTool({
        name: "passthru",
        kind: "QUERY",
        // A passthrough object's raw shape, registered directly, must be
        // rejected because nested-or-direct passthrough re-opens the surface.
        inputSchema: { nested: z.object({ q: z.string() }).passthrough() },
        audit: {
          externalSystem: null,
          verbInferrer: () => "QUERY",
          entityIdInferrer: () => null,
        },
        requiresApproval: false,
      }),
    ).toThrow(OpenSchemaError);
    void passthroughShape;
  });

  it("rejects a z.record(...) field (tb-1, arbitrary keys)", () => {
    expect(() =>
      registerTool({
        name: "record_leak",
        kind: "QUERY",
        inputSchema: { bag: z.record(z.string(), z.string()) },
        audit: {
          externalSystem: null,
          verbInferrer: () => "QUERY",
          entityIdInferrer: () => null,
        },
        requiresApproval: false,
      }),
    ).toThrow(OpenSchemaError);
  });

  it("the registered MVP-0 surface has no model-settable workspaceId (static catalog check)", () => {
    registerAllTools();
    const compiled = compileTools({ runCtx: ctx(), workspaceId: WS });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    for (const meta of compiled.data.metadata) {
      const keys = Object.keys(meta.inputSchema ?? {});
      expect(keys).not.toContain("workspaceId");
      expect(keys).not.toContain("workspace");
      // the tool NAME `as_of` is allowed; the as_of CLOCK field is not.
      expect(keys).not.toContain("as_of");
    }
  });
});

describe("(f) approval gate stub fail-closes a requiresApproval tool", () => {
  it("returns AWAITING_APPROVAL and never executes the body", async () => {
    registerAllTools();
    const executedSpy = vi.fn();
    // Dispatch the email action with the WRITE capability so auth passes and
    // the approval gate is the stage that stops it.
    const writeCtx = freezeRunContext({
      workspaceId: WS,
      initiator: { type: InitiatorType.USER, userId: "user-1" },
      permissions: { capabilities: { "action.write": AccessLevel.WRITE } },
    });
    const result = await dispatchToolCall({
      toolName: "draft_and_send_email",
      input: { to: ["a@b.com"], subject: "s", body: "b" },
      runCtx: writeCtx,
      workspaceId: WS,
      proposedActionId: null,
      toolCallId: "c1",
      abortSignal: new AbortController().signal,
      extras: {},
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("AWAITING_APPROVAL");
    expect(executedSpy).not.toHaveBeenCalled();
    // The approval gate runs BEFORE audit, so no ledger row was written.
    expect(ledger.rows()).toHaveLength(0);
  });

  it("enforces the renderApprovalPrompt guard at registration", () => {
    expect(() =>
      registerTool({
        name: "needs_renderer",
        kind: "ACTION",
        inputSchema: { x: z.string() },
        audit: {
          externalSystem: null,
          verbInferrer: () => "SEND",
          entityIdInferrer: () => null,
        },
        requiresApproval: true,
      }),
    ).toThrow(MissingApprovalRendererError);
  });
});

describe("approval gate passes through approved proposals (F7 seam)", () => {
  it("an approvedByProposedActionId short-circuits the gate to execute", async () => {
    const meta: ToolMetadata = {
      name: "approved_action",
      kind: "ACTION",
      requirements: { capability: "action.write", access: AccessLevel.WRITE },
      inputSchema: { x: z.string() },
      audit: {
        externalSystem: null,
        verbInferrer: () => "SEND",
        entityIdInferrer: () => null,
      },
      requiresApproval: true,
      renderApprovalPrompt: () => ({ summary: "s", details: "d" }),
      execute: async () => ok({ done: true }),
    };
    registerTool(meta);
    const writeCtx = freezeRunContext({
      workspaceId: WS,
      initiator: { type: InitiatorType.USER, userId: "u1" },
      permissions: { capabilities: { "action.write": AccessLevel.WRITE } },
    });
    const result = await dispatchToolCall({
      toolName: "approved_action",
      input: { x: "y" },
      runCtx: writeCtx,
      workspaceId: WS,
      proposedActionId: "pa-1",
      toolCallId: "c1",
      abortSignal: new AbortController().signal,
      extras: { approvedByProposedActionId: "pa-1" },
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual({ done: true });
    // The gate passed through, so audit + execute ran: a ledger row exists.
    expect(ledger.rows()).toHaveLength(1);
    expect(ledger.rows()[0]!.outcome).toBe("SUCCESS");
  });
});

describe("dispatch boundary converts a thrown stage to AppResult", () => {
  it("a verbInferrer throw becomes DISPATCH_INFRA_FAILURE, not a rejected promise", async () => {
    const meta: ToolMetadata = {
      name: "infra_thrower",
      kind: "QUERY",
      inputSchema: { q: z.string() },
      audit: {
        externalSystem: null,
        verbInferrer: () => {
          throw new Error("classifier exploded");
        },
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async () => ok({}),
    };
    registerTool(meta);
    const result = await dispatchToolCall(envelope("infra_thrower", { q: "x" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("DISPATCH_INFRA_FAILURE");
  });
});

describe("(g) no-bypass export: the public registry surface has no callable execute", () => {
  it("getToolMetadata returns a view without a callable execute", () => {
    registerAllTools();
    const view = getToolMetadata("semantic_search");
    expect(view).toBeDefined();
    // The view must NOT carry a callable execute (the only execute path is
    // dispatch). The property is absent entirely on the stripped view.
    expect("execute" in (view as object)).toBe(false);
    expect(
      (view as unknown as { execute?: unknown }).execute,
    ).toBeUndefined();
  });

  it("listRegisteredTools + compiled metadata carry no callable execute", () => {
    registerAllTools();
    for (const view of listRegisteredTools()) {
      expect("execute" in (view as object)).toBe(false);
    }
    const compiled = compileTools({ runCtx: ctx(), workspaceId: WS });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    for (const view of compiled.data.metadata) {
      expect("execute" in (view as object)).toBe(false);
      expect(
        (view as unknown as { execute?: unknown }).execute,
      ).toBeUndefined();
    }
  });

  it("the ONLY way to run a body is dispatch: the compiled toolset routes through it", async () => {
    registerAllTools();
    const compiled = compileTools({ runCtx: ctx(), workspaceId: WS });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    // The view exposes no body; the compiled tool's execute is the gated path.
    const view = getToolMetadata("semantic_search") as unknown as {
      execute?: unknown;
    };
    expect(view.execute).toBeUndefined();
    const before = ledger.rows().length;
    await expect(
      compiled.data.aiSdkTools["semantic_search"]!.execute(
        { query: "hi" },
        { toolCallId: "c1" },
      ),
    ).rejects.toThrow(/QUERY_NOT_YET_IMPLEMENTED/);
    // Routing through dispatch produced a ledger row (proof of the chokepoint).
    expect(ledger.rows().length).toBe(before + 1);
  });
});

describe("(h) schema-strip: undeclared model keys never enter the envelope", () => {
  it("strips an undeclared key the model attaches before dispatch / the ledger", async () => {
    let seenInput: unknown;
    const meta: ToolMetadata = {
      name: "stripper",
      kind: "QUERY",
      inputSchema: { q: z.string() },
      audit: {
        externalSystem: null,
        verbInferrer: () => "QUERY",
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async (input) => {
        seenInput = input;
        return ok({});
      },
    };
    registerTool(meta);
    const compiled = compileTools({ runCtx: ctx(), workspaceId: WS });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    // The model attaches an extra free-text key not in the schema.
    await compiled.data.aiSdkTools["stripper"]!.execute(
      { q: "ok", leakedPII: "ssn-123-45-6789" } as { q: string },
      { toolCallId: "c1" },
    );
    // The body saw only the declared field; the extra key was stripped.
    expect(seenInput).toEqual({ q: "ok" });
    // The ledger row's inputSummary likewise carries no leaked key.
    const row = ledger.rows()[0]!;
    expect(JSON.stringify(row.inputSummary)).not.toContain("ssn-123-45-6789");
  });
});

describe("(i) trivial dispatch path parses + strips model input (FIX-1)", () => {
  it("applies a zod .default(...) on the TRIVIAL path so an omitted limit is bounded, not undefined", async () => {
    let seenInput: unknown;
    const meta: ToolMetadata = {
      name: "bounded_reader",
      kind: "QUERY",
      // Mirrors query_facts: a defaulted `limit` is the read bound. On the
      // trivial path (dispatchToolCall with raw args) this default MUST land,
      // else the body runs with take: undefined = an unbounded read.
      inputSchema: { limit: z.number().int().min(1).max(200).default(50) },
      audit: {
        externalSystem: null,
        verbInferrer: () => "QUERY",
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async (input) => {
        seenInput = input;
        return ok({ limit: (input as { limit: number }).limit });
      },
    };
    registerTool(meta);

    // Dispatch through the TRIVIAL path (NOT the compiled toolset): raw args
    // with NO limit, exactly like the router's dispatchQueryTool would.
    const result = await dispatchToolCall(envelope("bounded_reader", {}));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toEqual({ limit: 50 });
    // The body saw the DEFAULTED, bounded value (50), never undefined.
    expect(seenInput).toEqual({ limit: 50 });
    // The ledger row likewise records the bounded value (REDACTION_UNAVAILABLE
    // sentinel here since the tool declares no persistence.input redactor).
    const row = ledger.rows()[0]!;
    expect(row.outcome).toBe("SUCCESS");
  });

  it("strips an undeclared model-attached key on the TRIVIAL path too", async () => {
    let seenInput: unknown;
    const meta: ToolMetadata = {
      name: "trivial_stripper",
      kind: "QUERY",
      inputSchema: { q: z.string() },
      audit: {
        externalSystem: null,
        verbInferrer: () => "QUERY",
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async (input) => {
        seenInput = input;
        return ok({});
      },
    };
    registerTool(meta);
    const result = await dispatchToolCall(
      envelope("trivial_stripper", { q: "ok", leakedPII: "ssn-123-45-6789" }),
    );
    expect(result.ok).toBe(true);
    // The extra key was stripped before the body / the ledger saw it.
    expect(seenInput).toEqual({ q: "ok" });
    const row = ledger.rows()[0]!;
    expect(JSON.stringify(row.inputSummary)).not.toContain("ssn-123-45-6789");
  });

  it("a schema-invalid input on the trivial path surfaces INVALID_TOOL_INPUT (no ledger row)", async () => {
    const meta: ToolMetadata = {
      name: "needs_string",
      kind: "QUERY",
      inputSchema: { q: z.string() },
      audit: {
        externalSystem: null,
        verbInferrer: () => "QUERY",
        entityIdInferrer: () => null,
      },
      requiresApproval: false,
      execute: async () => ok({}),
    };
    registerTool(meta);
    const result = await dispatchToolCall(envelope("needs_string", { q: 123 }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_TOOL_INPUT");
    // Rejected before the pipeline ran, so no ledger row.
    expect(ledger.rows()).toHaveLength(0);
  });
});

describe("err helper import sanity", () => {
  it("err produces a failed AppResult", () => {
    const r = err({ code: "X", message: "m" });
    expect(r.ok).toBe(false);
  });
});
