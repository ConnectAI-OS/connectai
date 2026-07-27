// GraphPage component tests (jsdom). GraphCanvas is MOCKED with a DOM stub
// (canvas is never touched in jsdom); the api shim's getBrainGraph is mocked.
// Covers: loading -> rendered, mode pill, group toggles + counts, display
// toggles, forces sliders, timeline, debounced search refetch + match list,
// node click -> detail panel (kind/provider/permalink), expand (seed fetch,
// merge, exhausted), empty state, truncated banner, and the render-payload
// privacy sweep. No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, waitFor } from "@testing-library/react";

import type { BrainGraph, GraphNode } from "@/features/graph/api";
import type { GroupVisibility, ViewNode } from "@/features/graph/graph-model";

const getBrainGraph = vi.fn();

vi.mock("@/features/graph/api", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/features/graph/api")>();
  return { ...mod, getBrainGraph: (...a: unknown[]) => getBrainGraph(...a) };
});

// The stub renders each node id as a button (the canvas is not DOM) plus the
// groups prop, so group-toggle plumbing is assertable without a canvas.
vi.mock("@/features/graph/GraphCanvas", () => ({
  default: ({
    nodes,
    groups,
    onNodeSelect,
  }: {
    nodes: ViewNode[];
    groups: GroupVisibility;
    onNodeSelect: (id: string) => void;
  }) => (
    <div data-testid="graph-canvas-stub">
      <div data-testid="stub-groups">{JSON.stringify(groups)}</div>
      {nodes.map((n) => (
        <button
          key={n.id}
          type="button"
          data-testid={`stub-node-${n.id}`}
          onClick={() => onNodeSelect(n.id)}
        >
          {n.id}
        </button>
      ))}
    </div>
  ),
}));

import GraphPage from "@/features/graph/GraphPage";
import { ThemeModeProvider } from "@/context/ThemeModeContext";
import { renderWithProviders, assertNoForbiddenFieldInDom } from "@/test/render";

// Forbidden raw values planted ADJACENT to the payload (extra fields the API
// must never emit and the page must never render).
const FORBIDDEN_NAME = "Maya Okonjo";
const FORBIDDEN_ADDRESS = "maya@northbeam-logistics.com";
const FORBIDDEN_BODY = "Please wire the Q2 invoice to the new account";

function node(partial: Partial<GraphNode> & Pick<GraphNode, "id" | "type">): GraphNode {
  return {
    label: partial.id,
    kind: "KIND",
    provider: null,
    occurredAt: null,
    weight: 1,
    factCount: 0,
    breadcrumb: { provider: "gmail", externalId: `ext-${partial.id}` },
    ...partial,
  } as GraphNode;
}

const BASE: BrainGraph = {
  nodes: [
    {
      ...node({ id: "entity:1", type: "entity", label: "acct-7f3a", kind: "CUSTOMER", factCount: 2, weight: 3 }),
      // Mock-adjacent forbidden fields: must never reach the DOM.
      rawName: FORBIDDEN_NAME,
      rawAddress: FORBIDDEN_ADDRESS,
    } as unknown as GraphNode,
    {
      ...node({
        id: "episode:1",
        type: "episode",
        label: "Renewal thread",
        kind: "EMAIL_THREAD",
        provider: "GMAIL",
        occurredAt: "2026-06-01T10:00:00.000Z",
        weight: 2,
        breadcrumb: {
          provider: "gmail",
          externalId: "msg-9",
          permalink: "https://mail.example/thread/9",
        },
      }),
      rawBody: FORBIDDEN_BODY,
    } as unknown as GraphNode,
    node({ id: "fact:1", type: "fact", label: "Renews on net-30 terms", kind: "POLICY" }),
  ],
  edges: [
    { source: "entity:1", target: "episode:1", kind: "PARTICIPATES", weight: 1 },
    { source: "fact:1", target: "episode:1", kind: "HAS_FACT", weight: 1 },
  ],
  truncated: false,
};

const EXPANDED: BrainGraph = {
  nodes: [node({ id: "fact:2", type: "fact", label: "Prefers Tuesday check-ins", kind: "POLICY" })],
  edges: [{ source: "fact:2", target: "episode:1", kind: "HAS_FACT", weight: 1 }],
  truncated: false,
};

function renderGraphPage() {
  return renderWithProviders(
    <ThemeModeProvider>
      <GraphPage />
    </ThemeModeProvider>,
  );
}

describe("GraphPage", () => {
  beforeEach(() => {
    getBrainGraph.mockReset();
    getBrainGraph.mockImplementation((params: { q?: string; seed?: string } = {}) => {
      if (params.seed) return Promise.resolve(EXPANDED);
      return Promise.resolve(BASE);
    });
  });

  it("shows the loading state, then the graph, HUD stats, and controls", async () => {
    renderGraphPage();
    expect(screen.getByTestId("graph-loading")).toBeInTheDocument();

    expect(await screen.findByTestId("stub-node-entity:1")).toBeInTheDocument();
    expect(screen.queryByTestId("graph-loading")).not.toBeInTheDocument();
    // 3 API nodes + 1 synthesized GMAIL source hub.
    expect(screen.getByTestId("stub-node-source:GMAIL")).toBeInTheDocument();
    expect(screen.getByText(/4 nodes/)).toBeInTheDocument();
    // Timeline + forces + display toggles (full mode).
    expect(screen.getByTestId("graph-timeline")).toHaveAttribute("max", "96");
    expect(screen.getByTestId("graph-play")).toBeInTheDocument();
    expect(screen.getByTestId("graph-force-rep")).toBeInTheDocument();
    expect(screen.getByTestId("graph-force-link")).toBeInTheDocument();
    expect(screen.getByTestId("graph-force-grav")).toBeInTheDocument();
    expect(screen.getByTestId("graph-reheat")).toBeInTheDocument();
    expect(screen.getByTestId("graph-toggle-related")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("graph-toggle-spin")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("graph-toggle-labels")).toHaveAttribute("aria-pressed", "true");
  });

  it("mode pill switches full <-> embed with aria-pressed semantics", async () => {
    renderGraphPage();
    await screen.findByTestId("stub-node-entity:1");

    expect(screen.getByTestId("graph-mode-full")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("graph-mode-embed")).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByTestId("graph-mode-embed"));
    expect(screen.getByTestId("graph-mode-embed")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("graph-embed")).toBeInTheDocument();
    expect(screen.getByText("The company brain")).toBeInTheDocument();
    // The full-mode rail is unmounted in embed mode.
    expect(screen.queryByTestId("graph-force-rep")).not.toBeInTheDocument();
    // The embed "Expand ->" chip returns to full mode.
    fireEvent.click(screen.getByTestId("graph-expand-mode"));
    expect(screen.getByTestId("graph-mode-full")).toHaveAttribute("aria-pressed", "true");
  });

  it("group toggles show counts and flip the groups passed to the canvas", async () => {
    renderGraphPage();
    await screen.findByTestId("stub-node-entity:1");

    expect(screen.getByTestId("graph-group-count-fact")).toHaveTextContent("1");
    expect(screen.getByTestId("graph-group-count-doc")).toHaveTextContent("1");
    expect(screen.getByTestId("graph-group-count-source")).toHaveTextContent("1");

    const factToggle = screen.getByTestId("graph-group-fact");
    expect(factToggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(factToggle);
    expect(factToggle).toHaveAttribute("aria-pressed", "false");
    expect(JSON.parse(screen.getByTestId("stub-groups").textContent ?? "{}").fact).toBe(false);
    fireEvent.click(factToggle);
    expect(JSON.parse(screen.getByTestId("stub-groups").textContent ?? "{}").fact).toBe(true);
  });

  it("search triggers a debounced refetch with q and lists clickable matches", async () => {
    renderGraphPage();
    await screen.findByTestId("stub-node-entity:1");

    fireEvent.change(screen.getByTestId("graph-search-input"), { target: { value: "renewal" } });
    await waitFor(() =>
      expect(getBrainGraph).toHaveBeenCalledWith({ q: "renewal" }, expect.anything()),
    );

    const list = await screen.findByTestId("graph-match-list");
    expect(list).toBeInTheDocument();
    fireEvent.click(await screen.findByTestId("graph-match-episode:1"));

    // Selecting a match opens the detail panel and clears the search box.
    expect(await screen.findByTestId("graph-detail")).toBeInTheDocument();
    expect(screen.getByTestId("graph-search-input")).toHaveValue("");
  });

  it("node click opens the detail panel with kind, provider, and permalink", async () => {
    renderGraphPage();
    await screen.findByTestId("stub-node-episode:1");

    fireEvent.click(screen.getByTestId("stub-node-episode:1"));
    const detail = await screen.findByTestId("graph-detail");
    expect(detail).toBeInTheDocument();
    expect(screen.getByTestId("graph-detail-kind")).toHaveTextContent("EMAIL_THREAD");
    expect(screen.getByTestId("graph-detail-title")).toHaveTextContent("Renewal thread");
    expect(screen.getByTestId("graph-detail-meta")).toHaveTextContent("GMAIL");
    expect(screen.getByTestId("graph-detail-permalink")).toHaveAttribute(
      "href",
      "https://mail.example/thread/9",
    );
    expect(screen.getByTestId("graph-detail-permalink")).toHaveAttribute(
      "rel",
      expect.stringContaining("noopener"),
    );

    fireEvent.click(screen.getByTestId("graph-detail-close"));
    expect(screen.queryByTestId("graph-detail")).not.toBeInTheDocument();
  });

  it("expand refetches with seed and merges the new nodes into the graph", async () => {
    renderGraphPage();
    await screen.findByTestId("stub-node-entity:1");

    fireEvent.click(screen.getByTestId("stub-node-entity:1"));
    fireEvent.click(await screen.findByTestId("graph-detail-expand"));

    await waitFor(() =>
      expect(getBrainGraph).toHaveBeenCalledWith({ seed: "entity:1" }),
    );
    expect(await screen.findByTestId("stub-node-fact:2")).toBeInTheDocument();
    expect(screen.queryByTestId("graph-detail-nolinks")).not.toBeInTheDocument();
  });

  it("a second expand that merges nothing new shows 'No further connections'", async () => {
    renderGraphPage();
    await screen.findByTestId("stub-node-entity:1");

    fireEvent.click(screen.getByTestId("stub-node-entity:1"));
    fireEvent.click(await screen.findByTestId("graph-detail-expand"));
    await screen.findByTestId("stub-node-fact:2");

    fireEvent.click(screen.getByTestId("graph-detail-expand"));
    expect(await screen.findByTestId("graph-detail-nolinks")).toHaveTextContent(
      "No further connections",
    );
  });

  it("never renders forbidden raw fields (names, addresses, bodies)", async () => {
    const { container } = renderGraphPage();
    await screen.findByTestId("stub-node-entity:1");
    fireEvent.click(screen.getByTestId("stub-node-episode:1"));
    await screen.findByTestId("graph-detail");

    assertNoForbiddenFieldInDom(container, {
      names: [FORBIDDEN_NAME],
      addresses: [FORBIDDEN_ADDRESS],
      bodies: [FORBIDDEN_BODY],
    });
  });

  it("shows the empty state when the brain has no graph yet", async () => {
    getBrainGraph.mockResolvedValue({ nodes: [], edges: [], truncated: false });
    renderGraphPage();
    expect(await screen.findByTestId("graph-empty")).toBeInTheDocument();
    expect(screen.getByText("Nothing in the brain yet.")).toBeInTheDocument();
  });

  it("shows the truncated banner when the API truncated the graph", async () => {
    getBrainGraph.mockResolvedValue({ ...BASE, truncated: true });
    renderGraphPage();
    expect(await screen.findByTestId("graph-truncated-banner")).toBeInTheDocument();
  });
});
