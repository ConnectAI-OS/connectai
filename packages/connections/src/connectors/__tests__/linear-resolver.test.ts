import { beforeEach, describe, expect, it, vi } from "vitest";
import { ok } from "@connectai/result";
import type { Connector } from "@connectai/connectors-core";

const linearConnector = {
  capabilities: () => ({
    connectorId: "linear",
    provider: "LINEAR",
    reads: ["issue.item"],
    actions: [],
    scopes: ["read"],
  }),
  read: vi.fn(),
  act: vi.fn(),
  healthCheck: vi.fn(),
} as unknown as Connector;

type BuildLinearConnectorArgs = {
  workspaceId: string;
  providerAccountId: string;
  synthesize?: (input: {
    title: string;
    description?: string | null;
    comments: readonly string[];
    context: {
      priority?: number | null;
      priorityLabel?: string | null;
      estimate?: number | null;
      stateType?: string | null;
      projectId?: string | null;
      projectState?: string | null;
      cycleId?: string | null;
      cycleNumber?: number | null;
      teamId?: string | null;
      labelNames?: string[];
    };
  }) => Promise<string>;
};

const buildLinearConnector = vi.fn(async (args: BuildLinearConnectorArgs) => {
  void args;
  return ok({ registry: {}, linear: linearConnector });
});

vi.mock("../linear/server.js", () => ({ buildLinearConnector }));

describe("resolveLiveConnector Linear wiring", () => {
  beforeEach(() => {
    buildLinearConnector.mockClear();
  });

  it("maps ExternalProvider.LINEAR to connector id linear and read kind issue.item", async () => {
    const { resolveLiveConnector } = await import("../resolve-live-connector.js");

    const resolved = await resolveLiveConnector({
      workspaceId: "w1",
      providerAccountId: "pa1",
      provider: "LINEAR" as never,
      fetcher: (async () => new Response("{}")) as typeof fetch,
    });

    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.data.connectorId).toBe("linear");
      expect(resolved.data.readKind).toBe("issue.item");
      expect(resolved.data.connector).toBe(linearConnector);
    }
    expect(buildLinearConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "w1",
        providerAccountId: "pa1",
      }),
    );
  });

  it("adapts Linear structured issue context into the generic text synthesizer", async () => {
    const synthesizedTexts: string[] = [];
    const textSynthesize = async (input: { text: string }): Promise<string> => {
      synthesizedTexts.push(input.text);
      return "derived Linear issue summary";
    };
    const { resolveLiveConnector } = await import("../resolve-live-connector.js");

    const resolved = await resolveLiveConnector({
      workspaceId: "w1",
      providerAccountId: "pa1",
      provider: "LINEAR" as never,
      fetcher: (async () => new Response("{}")) as typeof fetch,
      synthesizers: { textSynthesize },
    });

    expect(resolved.ok).toBe(true);
    const buildArgs = buildLinearConnector.mock.calls[0]![0]!;
    expect(buildArgs.synthesize).toEqual(expect.any(Function));
    if (!buildArgs.synthesize) {
      throw new Error("expected Linear synthesize adapter");
    }

    await buildArgs.synthesize({
      title: "Raw blocker title",
      description: "Raw blocker description",
      comments: ["Raw comment with escalation details"],
      context: {
        priority: 1,
        priorityLabel: "Urgent",
        estimate: 3,
        stateType: "started",
        projectId: "proj_payments",
        projectState: "active",
        cycleId: "cycle_current",
        cycleNumber: 42,
        teamId: "team_eng",
        labelNames: ["customer-escalation"],
      },
    });

    expect(synthesizedTexts).toHaveLength(1);
    const text = synthesizedTexts[0]!;
    expect(text).toContain("Issue title");
    expect(text).toContain("Raw blocker title");
    expect(text).toContain("Priority: 1 (Urgent)");
    expect(text).toContain("Estimate: 3");
    expect(text).toContain("Workflow state type: started");
    expect(text).toContain("Project id: proj_payments");
    expect(text).toContain("Project state: active");
    expect(text).toContain("Cycle number: 42");
    expect(text).toContain("Team id: team_eng");
    expect(text).toContain("Labels (do not copy verbatim): customer-escalation");
    expect(text).toContain("Comment 1");
  });
});
