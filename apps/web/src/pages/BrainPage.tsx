import { useMemo, useState } from "react";
import type { BrainFact, BrainUpdateProposal, ProcedureVersion } from "@cobrain/contracts";
import { Button, Card, Pill, StatusBadge } from "@cobrain/ui";
import {
  Check,
  CircleDashed,
  GitCompareArrows,
  History,
  Inbox,
  LoaderCircle,
  Pencil,
  Plus,
  ShieldCheck,
  TriangleAlert,
  WifiOff,
  X
} from "lucide-react";
import {
  mockBrainFacts,
  mockBrainUpdateProposals,
  mockProcedureVersions,
  mockWorkspaceSummary,
  safeCitations
} from "@cobrain/fixtures";

type BrainCategory = BrainFact["category"];
type SurfaceState = "ready" | "loading" | "empty" | "degraded" | "disconnected";
type ProposalUiState = BrainUpdateProposal["status"] | "editing" | "edited";

const categories: Array<{
  id: BrainCategory;
  label: string;
}> = [
  { id: "voice", label: "Voice" },
  { id: "policies", label: "Policies" },
  { id: "entities", label: "Entities" },
  { id: "playbooks", label: "Playbooks" },
  { id: "autonomy_permissions", label: "Autonomy / permissions" }
];

const surfaceStates: Array<{
  id: SurfaceState;
  label: string;
}> = [
  { id: "ready", label: "Ready" },
  { id: "loading", label: "Loading" },
  { id: "empty", label: "Empty" },
  { id: "degraded", label: "Degraded" },
  { id: "disconnected", label: "Disconnected" }
];

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(value));
}

function titleCase(value: string) {
  return value.replaceAll("_", " ");
}

function proposalStateTone(state: ProposalUiState) {
  if (state === "approved") return "forest" as const;
  if (state === "rejected") return "danger" as const;
  if (state === "edited" || state === "editing") return "info" as const;
  return "ochre" as const;
}

function factStatusTone(status: BrainFact["status"]) {
  if (status === "current") return "forest" as const;
  if (status === "rejected" || status === "reverted") return "danger" as const;
  if (status === "unconfirmed" || status === "proposed") return "ochre" as const;
  return "outline" as const;
}

function getStatementAfter(proposal: BrainUpdateProposal) {
  return proposal.diff.find((item) => item.field === "statement" && item.after)?.after ?? "";
}

function getProposalCategory(proposal: BrainUpdateProposal): BrainCategory {
  const targetFact = mockBrainFacts.find((fact) => fact.id === proposal.targetId);
  const categoryDiff = proposal.diff.find((item) => item.field === "category" && item.after);
  const proposedCategory = categoryDiff?.after as BrainCategory | undefined;

  if (proposedCategory && categories.some((category) => category.id === proposedCategory)) {
    return proposedCategory;
  }

  return targetFact?.category ?? "voice";
}

function DiffRows({ diff }: { diff: BrainUpdateProposal["diff"] }) {
  return (
    <div className="brain-diff" aria-label="Fact diff">
      {diff
        .filter((item) => item.field !== "category")
        .map((item) => (
          <div className="brain-diff__row" key={`${item.op}-${item.field}-${item.before ?? item.after}`}>
            <span>{item.field}</span>
            <div>
              {item.before ? <del>{item.before}</del> : null}
              {item.after ? <ins>{item.after}</ins> : null}
            </div>
          </div>
        ))}
    </div>
  );
}

function StateSurface({
  state,
  onStageAdd
}: {
  state: SurfaceState;
  onStageAdd: () => void;
}) {
  if (state === "ready") return null;

  if (state === "loading") {
    return (
      <Card accent="info">
        <div className="card-heading">
          <Pill tone="info" icon={<LoaderCircle size={14} />}>
            Loading
          </Pill>
          <StatusBadge status="unknown" />
        </div>
        <h2>Deriving the latest safe brain state</h2>
        <div className="brain-skeleton-list" aria-label="Company Brain loading">
          <span />
          <span />
          <span />
        </div>
      </Card>
    );
  }

  if (state === "empty") {
    return (
      <Card>
        <div className="card-heading">
          <Pill tone="outline" icon={<CircleDashed size={14} />}>
            Empty
          </Pill>
          <StatusBadge status="unknown" />
        </div>
        <h2>No approved facts in this category</h2>
        <p>The inbox can hold proposed derived facts until the owner accepts or rejects them.</p>
        <div className="section-gap">
          <Button icon={<Plus size={15} />} onClick={onStageAdd} size="sm">
            Stage proposed fact
          </Button>
        </div>
      </Card>
    );
  }

  if (state === "disconnected") {
    return (
      <Card accent="danger">
        <div className="card-heading">
          <Pill tone="danger" icon={<WifiOff size={14} />}>
            Disconnected
          </Pill>
          <StatusBadge health="needs_attention" />
        </div>
        <h2>Connection required before current brain reads</h2>
        <p>Only last-known derived knowledge can be shown. No provider re-fetch or external action is available.</p>
        <div className="section-gap">
          <Button disabled icon={<ShieldCheck size={15} />} size="sm">
            Reconnect approval not wired
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <Card accent="ochre">
      <div className="card-heading">
        <Pill tone="ochre" icon={<TriangleAlert size={14} />}>
          Degraded
        </Pill>
        <StatusBadge status="stale" />
      </div>
      <h2>Showing last-good derived state</h2>
      <p>{mockWorkspaceSummary.brainSeed.fullHistoryBackfill.note}</p>
    </Card>
  );
}

export function BrainPage() {
  const [selectedCategory, setSelectedCategory] = useState<BrainCategory>("voice");
  const [surfaceState, setSurfaceState] = useState<SurfaceState>("ready");
  const [localProposals, setLocalProposals] = useState<BrainUpdateProposal[]>(mockBrainUpdateProposals);
  const [proposalStates, setProposalStates] = useState<Record<string, ProposalUiState>>(() =>
    Object.fromEntries(mockBrainUpdateProposals.map((proposal) => [proposal.id, proposal.status]))
  );
  const [editingProposalId, setEditingProposalId] = useState<string | null>(null);
  const [draftOverrides, setDraftOverrides] = useState<Record<string, string>>({});
  const [revertRequests, setRevertRequests] = useState<Record<string, boolean>>({});
  const newFactDraft = "Route policy-looking updates through owner review before making them authoritative.";

  const categoryCounts = useMemo(
    () =>
      Object.fromEntries(
        categories.map((category) => [
          category.id,
          mockBrainFacts.filter((fact) => fact.category === category.id && fact.status !== "superseded").length
        ])
      ) as Record<BrainCategory, number>,
    []
  );

  const selectedFacts = useMemo(
    () =>
      mockBrainFacts
        .filter((fact) => fact.category === selectedCategory && fact.status !== "superseded")
        .sort((a, b) => a.statement.localeCompare(b.statement)),
    [selectedCategory]
  );

  const historyFacts = useMemo(
    () =>
      mockBrainFacts
        .filter((fact) => fact.category === selectedCategory)
        .sort((a, b) => b.version - a.version),
    [selectedCategory]
  );

  const historyProcedures = useMemo(() => {
    if (!["policies", "playbooks", "autonomy_permissions"].includes(selectedCategory)) return [];
    return [...mockProcedureVersions].sort((a, b) => b.version - a.version);
  }, [selectedCategory]);

  function setProposalState(proposalId: string, state: ProposalUiState) {
    setProposalStates((current) => ({
      ...current,
      [proposalId]: state
    }));
    if (state !== "editing") {
      setEditingProposalId(null);
    }
  }

  function stageAddProposal() {
    const statement = newFactDraft.trim();
    if (!statement) return;

    const id = `local_add_${selectedCategory}_${localProposals.length + 1}`;
    const proposal: BrainUpdateProposal = {
      id,
      targetType: "brain_fact",
      targetId: `new_${selectedCategory}_${localProposals.length + 1}`,
      status: "pending",
      diff: [
        {
          op: "add",
          field: "category",
          after: selectedCategory
        },
        {
          op: "add",
          field: "statement",
          after: statement
        }
      ],
      rationale: "Owner-staged derived fact. It remains proposed until accepted by the workspace owner.",
      citations: [safeCitations[0]],
      createdAt: "2026-05-29T16:00:00.000Z"
    };

    setLocalProposals((current) => [proposal, ...current]);
    setProposalStates((current) => ({
      ...current,
      [proposal.id]: "pending"
    }));
    setEditingProposalId(proposal.id);
    setDraftOverrides((current) => ({
      ...current,
      [proposal.id]: statement
    }));
  }

  function stageEditProposal(fact: BrainFact) {
    const id = `local_edit_${fact.id}`;
    const existing = localProposals.some((proposal) => proposal.id === id);
    const proposal: BrainUpdateProposal = {
      id,
      targetType: "brain_fact",
      targetId: fact.id,
      status: "pending",
      diff: [
        {
          op: "add",
          field: "category",
          after: fact.category
        },
        {
          op: "change",
          field: "statement",
          before: fact.statement,
          after: fact.statement
        }
      ],
      rationale: "Owner-staged edit. It remains a proposed update until accepted.",
      citations: fact.provenance,
      createdAt: "2026-05-29T16:00:00.000Z"
    };

    if (!existing) {
      setLocalProposals((current) => [proposal, ...current]);
    }
    setProposalStates((current) => ({
      ...current,
      [id]: "editing"
    }));
    setDraftOverrides((current) => ({
      ...current,
      [id]: fact.statement
    }));
    setEditingProposalId(id);
  }

  function saveEditedProposal(proposal: BrainUpdateProposal) {
    const override = draftOverrides[proposal.id]?.trim();
    if (!override) return;

    setLocalProposals((current) =>
      current.map((item) =>
        item.id === proposal.id
          ? {
              ...item,
              diff: item.diff.map((diff) =>
                diff.field === "statement"
                  ? {
                      ...diff,
                      after: override
                    }
                  : diff
              )
            }
          : item
      )
    );
    setProposalState(proposal.id, "edited");
  }

  const activeCategory = categories.find((category) => category.id === selectedCategory) ?? categories[0];
  const totalFactCount = mockBrainFacts.filter((fact) => fact.status !== "superseded").length;
  const currentVersion = Math.max(...mockBrainFacts.map((fact) => fact.version));
  const revertCount = mockBrainFacts.filter((fact) => fact.status === "reverted").length;
  const visibleProposals = localProposals.slice(0, 2);

  return (
    <section className="brain-page">
      <header className="brain-hero">
        <span className="cb-eyebrow">What CoBrain believes about your business</span>
        <h1>Your Company Brain</h1>
        <p>
          Every worker reads this before it drafts a thing. It is built from your tools and sharpened by your edits,
          and every change is versioned, diffable, and reversible.
        </p>
        <div className="brain-hero-stats" aria-label="Company Brain summary">
          <span><strong>{totalFactCount}</strong> facts</span>
          <span><strong>v{currentVersion}</strong> current version</span>
          <span><strong>{revertCount}</strong> reverts ever</span>
        </div>
      </header>

      <section className="brain-proposal-section" aria-label="Proposed Brain updates">
        <div className="brain-section-title">
          <div>
            <h2>Proposed updates</h2>
            <span>{visibleProposals.length} to review</span>
          </div>
          <Pill tone="outline" icon={<Inbox size={14} />}>
            From recent edits
          </Pill>
        </div>

        <div className="brain-proposal-list">
          {visibleProposals.map((proposal) => {
            const state = proposalStates[proposal.id] ?? proposal.status;
            const editing = editingProposalId === proposal.id || state === "editing";
            const statementAfter = draftOverrides[proposal.id] ?? getStatementAfter(proposal);

            return (
              <article className="brain-proposal-card" key={proposal.id}>
                <div className="brain-proposal-card__meta">
                  <Pill tone={proposalStateTone(state)}>Proposed update</Pill>
                  <span>{titleCase(getProposalCategory(proposal))} - {formatDate(proposal.createdAt)}</span>
                  <Pill tone="outline">v{currentVersion + 1}</Pill>
                </div>
                <h3>{statementAfter || proposal.rationale}</h3>
                {editing ? (
                  <textarea
                    aria-label="Edit proposed fact statement"
                    onChange={(event) =>
                      setDraftOverrides((current) => ({
                        ...current,
                        [proposal.id]: event.target.value
                      }))
                    }
                    value={statementAfter}
                  />
                ) : (
                  <DiffRows diff={proposal.diff} />
                )}
                <div className="brain-proposal-card__source">
                  <ShieldCheck size={14} />
                  <span>{proposal.rationale}</span>
                </div>
                <div className="brain-proposal-card__actions">
                  <Button icon={<X size={15} />} onClick={() => setProposalState(proposal.id, "rejected")} size="sm" variant="ghost">
                    Dismiss
                  </Button>
                  {editing ? (
                    <Button icon={<Check size={15} />} onClick={() => saveEditedProposal(proposal)} size="sm" variant="secondary">
                      Save edit
                    </Button>
                  ) : (
                    <Button icon={<Pencil size={15} />} onClick={() => setProposalState(proposal.id, "editing")} size="sm" variant="secondary">
                      Edit first
                    </Button>
                  )}
                  <Button icon={<Check size={15} />} onClick={() => setProposalState(proposal.id, "approved")} size="sm" variant="primary">
                    Apply update
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <div className="brain-browser">
        <aside className="brain-category-rail">
          <span className="cb-eyebrow">Categories</span>
          <div className="brain-category-tabs" role="tablist" aria-label="Brain categories">
            {categories.map((category) => {
              const active = selectedCategory === category.id;
              return (
                <button
                  aria-selected={active}
                  className={`brain-category-tab ${active ? "is-active" : ""}`}
                  key={category.id}
                  onClick={() => setSelectedCategory(category.id)}
                  role="tab"
                  type="button"
                >
                  <span>{category.label}</span>
                  <strong>{categoryCounts[category.id]}</strong>
                </button>
              );
            })}
          </div>

          <div className="brain-state-compact" role="group" aria-label="Brain state surfaces">
            <div className="brain-state-compact__header">
              <span>Surface state</span>
              <Pill tone="outline">{surfaceState}</Pill>
            </div>
            {surfaceStates.map((state) => (
              <button
                className={`brain-state-button ${surfaceState === state.id ? "is-active" : ""}`}
                key={state.id}
                onClick={() => setSurfaceState(state.id)}
                type="button"
              >
                {state.label}
              </button>
            ))}
          </div>
        </aside>

        <main className="brain-fact-column">
          {surfaceState !== "ready" && surfaceState !== "degraded" ? (
            <StateSurface state={surfaceState} onStageAdd={stageAddProposal} />
          ) : selectedFacts.length > 0 ? (
            <Card className="brain-fact-board">
              <div className="brain-fact-board__header">
                <span className="brain-category-icon"><ShieldCheck size={21} /></span>
                <div>
                  <h2>{activeCategory.label}</h2>
                  <p>What CoBrain uses when it drafts in this area.</p>
                </div>
                <Button icon={<Plus size={15} />} onClick={stageAddProposal} size="sm" variant="secondary">
                  Add fact
                </Button>
              </div>
              <div className="brain-fact-list">
                {selectedFacts.map((fact) => (
                  <article className="brain-fact-row" key={fact.id}>
                    <span className={`brain-fact-row__dot brain-fact-row__dot--${fact.status}`} />
                    <div>
                      <strong>{fact.statement}</strong>
                      <small>v{fact.version} - {titleCase(fact.status)} - valid from {formatDate(fact.validFrom)}</small>
                    </div>
                    <div className="brain-fact-row__meta">
                      <StatusBadge status={fact.status === "current" ? "ready" : "pending"} />
                      <button onClick={() => stageEditProposal(fact)} type="button">Editable belief</button>
                    </div>
                  </article>
                ))}
              </div>
              <div className="brain-fact-board__footer">
                <Pill tone="forest" icon={<ShieldCheck size={14} />}>
                  Editable belief
                </Pill>
                <Pill tone="outline" icon={<TriangleAlert size={14} />}>
                  Hard rule - never crossed
                </Pill>
                <button type="button">Version history</button>
              </div>
            </Card>
          ) : (
            <StateSurface state="empty" onStageAdd={stageAddProposal} />
          )}

          <Card className="brain-history-card">
            <div className="card-heading">
              <h2>Version history</h2>
              <Pill tone="forest" icon={<History size={14} />}>
                reversible
              </Pill>
            </div>
            <div className="brain-history">
              {historyFacts.map((fact) => (
                <div className="brain-history-row" key={fact.id}>
                  <GitCompareArrows size={15} />
                  <span>
                    <strong>Fact v{fact.version}</strong>
                    <small>{titleCase(fact.status)} from {formatDate(fact.validFrom)}</small>
                  </span>
                  {fact.status === "superseded" ? (
                    <button
                      className={`brain-revert-button ${revertRequests[fact.id] ? "is-staged" : ""}`}
                      onClick={() =>
                        setRevertRequests((current) => ({
                          ...current,
                          [fact.id]: true
                        }))
                      }
                      type="button"
                    >
                      {revertRequests[fact.id] ? "Staged" : "Revert"}
                    </button>
                  ) : (
                    <Pill tone={factStatusTone(fact.status)}>{fact.status}</Pill>
                  )}
                </div>
              ))}
              {historyProcedures.map((procedure: ProcedureVersion) => (
                <div className="brain-history-row" key={procedure.id}>
                  <GitCompareArrows size={15} />
                  <span>
                    <strong>{procedure.title} v{procedure.version}</strong>
                    <small>{titleCase(procedure.status)} from {formatDate(procedure.effectiveAt)}</small>
                  </span>
                  <Pill tone={procedure.status === "current" ? "forest" : "outline"}>{procedure.status}</Pill>
                </div>
              ))}
            </div>
          </Card>
        </main>
      </div>
    </section>
  );
}
