import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from "react";
import {
  Button,
  ConfidenceMeter,
  Drawer,
  Pill,
  ProvenanceTrail,
  StatusBadge
} from "@cobrain/ui";
import {
  declinedAnswer,
  mockAnswer,
  mockInsightCards,
  mockLiveWorkItems,
  mockWorkspaceSummary,
  safeCitations
} from "@cobrain/fixtures";
import type {
  AnswerEnvelope,
  Citation,
  LedgerEntry,
  LiveWorkItem,
  ProposedAction
} from "@cobrain/contracts";
import {
  ArrowLeft,
  BarChart3,
  ClipboardList,
  DatabaseZap,
  Eye,
  Layers,
  ListChecks,
  LockKeyhole,
  Search,
  Send,
  ShieldCheck,
  X
} from "lucide-react";

export type DrawerRequest =
  | { id: string; type: "answer"; title: string; answer: AnswerEnvelope; query: string }
  | { id: string; type: "action"; title: string; action: ProposedAction }
  | { id: string; type: "source"; title: string; citation: Citation }
  | { id: string; type: "metrics"; title: string }
  | { id: string; type: "live_work"; title: string; items: LiveWorkItem[] }
  | { id: string; type: "ledger"; title: string; entry: LedgerEntry };

export type OpenDrawer = (request: DrawerRequest) => void;

export function createLedgerDrawer(entry: LedgerEntry): DrawerRequest {
  return {
    id: `drawer_ledger_${entry.id}`,
    type: "ledger",
    title: "Ledger Detail",
    entry
  };
}

export function createLiveWorkDrawer(): DrawerRequest {
  return {
    id: "drawer_live_work",
    type: "live_work",
    title: "Live Work Queue",
    items: mockLiveWorkItems
  };
}

function createSourceDrawer(citation: Citation): DrawerRequest {
  return {
    id: `drawer_source_${citation.id}`,
    type: "source",
    title: "Source Breadcrumb",
    citation
  };
}

function createActionDrawer(action: ProposedAction): DrawerRequest {
  return {
    id: `drawer_action_${action.id}`,
    type: "action",
    title: "Manual Action Draft",
    action
  };
}

function createMetricsDrawer(): DrawerRequest {
  return {
    id: "drawer_metrics",
    type: "metrics",
    title: "Metrics and Views"
  };
}

function createAnswerDrawer(query: string): DrawerRequest {
  const answer = query.toLowerCase().includes("invoice") ? declinedAnswer : mockAnswer;
  return {
    id: "drawer_answer",
    type: "answer",
    title: "Ask CoBrain",
    answer,
    query: query.trim() || mockAnswer.question
  };
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onOpenDrawer: OpenDrawer;
}

export function CommandPalette({ open, onClose, onOpenDrawer }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const proposal = mockInsightCards.find((card) => card.proposedAction)?.proposedAction;

  const commands = useMemo(() => {
    const items = [
      {
        id: "ask",
        title: "Ask CoBrain anything",
        description: "Open a mock-backed grounded answer or decline state.",
        icon: <Search size={16} />,
        run: () => onOpenDrawer(createAnswerDrawer(query))
      },
      {
        id: "manual-action",
        title: "Start manual action draft",
        description: "Create a review-only draft. Nothing can execute here.",
        icon: <Send size={16} />,
        run: () => {
          if (proposal) onOpenDrawer(createActionDrawer(proposal));
        }
      },
      {
        id: "source",
        title: "Inspect source",
        description: "Inspect a redacted source breadcrumb and safe placeholder.",
        icon: <Eye size={16} />,
        run: () => onOpenDrawer(createSourceDrawer(safeCitations[0]))
      },
      {
        id: "metrics",
        title: "Inspect metrics/views",
        description: "Open coverage, freshness, and workspace counters.",
        icon: <BarChart3 size={16} />,
        run: () => onOpenDrawer(createMetricsDrawer())
      },
      {
        id: "live-work",
        title: "Inspect live work queue",
        description: "Open seeding and backfill work without changing state.",
        icon: <ListChecks size={16} />,
        run: () => onOpenDrawer(createLiveWorkDrawer())
      }
    ];
    const normalized = query.trim().toLowerCase();
    if (!normalized) return items;
    return items.filter((item) => `${item.title} ${item.description}`.toLowerCase().includes(normalized) || item.id === "ask");
  }, [onOpenDrawer, proposal, query]);

  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setActiveIndex(0);
    window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      previousFocusRef.current?.focus();
    };
  }, [open]);

  const runCommand = useCallback((index: number) => {
    const command = commands[index];
    if (!command) return;
    command.run();
    onClose();
  }, [commands, onClose]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => Math.min(current + 1, commands.length - 1));
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) => Math.max(current - 1, 0));
    }
    if (event.key === "Enter") {
      event.preventDefault();
      runCommand(activeIndex);
    }
  };

  if (!open) return null;

  return (
    <div className="command-palette-backdrop" onKeyDown={handleKeyDown} role="presentation">
      <section aria-label="Command palette" aria-modal="true" className="command-palette" role="dialog">
        <div className="command-palette__search">
          <Search size={18} />
          <input
            aria-activedescendant={commands[activeIndex]?.id}
            aria-controls="command-palette-results"
            aria-label="Ask CoBrain or search commands"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Ask CoBrain or inspect a safe view"
            ref={inputRef}
            role="combobox"
            value={query}
          />
          <button aria-label="Close command palette" className="cb-icon-button" onClick={onClose} type="button">
            <X size={16} />
          </button>
        </div>
        <div className="command-palette__hint">
          <Pill tone="outline">Mock backed</Pill>
          <span>External mutations require explicit owner approval outside this scaffold.</span>
        </div>
        <div className="command-palette__list" id="command-palette-results" role="listbox">
          {commands.map((command, index) => (
            <button
              aria-selected={index === activeIndex}
              className={`command-palette__item ${index === activeIndex ? "is-active" : ""}`}
              id={command.id}
              key={command.id}
              onClick={() => runCommand(index)}
              onMouseEnter={() => setActiveIndex(index)}
              role="option"
              type="button"
            >
              <span className="command-palette__item-icon">{command.icon}</span>
              <span>
                <strong>{command.title}</strong>
                <small>{command.description}</small>
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

interface DrawerStackProps {
  stack: DrawerRequest[];
  onBack: () => void;
  onClose: () => void;
  onOpenDrawer: OpenDrawer;
}

export function DrawerStack({ stack, onBack, onClose, onOpenDrawer }: DrawerStackProps) {
  const top = stack[stack.length - 1];
  const depth = stack.length;

  return (
    <Drawer key={top?.id ?? "drawer_empty"} onClose={onClose} open={Boolean(top)} title={top?.title ?? "Drawer"}>
      {top ? (
        <div className="drawer-stack">
          <div className="drawer-stack__bar">
            <Pill tone="outline" icon={<Layers size={14} />}>
              Stack {depth}
            </Pill>
            {depth > 1 ? (
              <Button icon={<ArrowLeft size={14} />} onClick={onBack} size="sm" variant="ghost">
                Back
              </Button>
            ) : null}
          </div>
          <DrawerContent drawer={top} onOpenDrawer={onOpenDrawer} />
        </div>
      ) : null}
    </Drawer>
  );
}

function DrawerContent({ drawer, onOpenDrawer }: { drawer: DrawerRequest; onOpenDrawer: OpenDrawer }) {
  if (drawer.type === "ledger") {
    const citation = safeCitations.find((item) => item.breadcrumb.sourceRefHash === drawer.entry.breadcrumb?.sourceRefHash);
    return (
      <div className="drawer-detail">
        <div className="drawer-detail__meta">
          <Pill tone="outline">{formatStage(drawer.entry.stage)}</Pill>
          <Pill tone={statusTone(drawer.entry.status)}>{drawer.entry.status}</Pill>
        </div>
        <h3>{drawer.entry.title}</h3>
        <p>{drawer.entry.redactedInputSummary}</p>
        {drawer.entry.outcomeSummary ? <p className="muted-copy">{drawer.entry.outcomeSummary}</p> : null}
        <div className="field-list">
          <span>Actor</span>
          <strong>{formatActor(drawer.entry.actor)}</strong>
          <span>Connector</span>
          <strong>{drawer.entry.connector ?? "system"}</strong>
          <span>Integrity hash</span>
          <strong>{drawer.entry.integrityHash}</strong>
        </div>
        <SourcePlaceholder label={drawer.entry.breadcrumb?.safeLabel} hash={drawer.entry.breadcrumb?.sourceRefHash} />
        {citation ? (
          <Button icon={<ShieldCheck size={15} />} onClick={() => onOpenDrawer(createSourceDrawer(citation))} variant="secondary">
            Inspect source breadcrumb
          </Button>
        ) : null}
      </div>
    );
  }

  if (drawer.type === "source") {
    const { citation } = drawer;
    return (
      <div className="drawer-detail">
        <div className="drawer-detail__meta">
          <Pill tone="outline">{citation.provider}</Pill>
          <StatusBadge status={citation.freshness.state} />
        </div>
        <h3>{citation.title}</h3>
        <p>{citation.derivedSummary}</p>
        <SourcePlaceholder label={citation.breadcrumb.safeLabel} hash={citation.breadcrumb.sourceRefHash} />
        <div className="field-list">
          <span>Source type</span>
          <strong>{citation.breadcrumb.sourceType.replace("_", " ")}</strong>
          <span>Captured</span>
          <strong>{new Date(citation.breadcrumb.capturedAt).toLocaleString()}</strong>
          <span>Privacy</span>
          <strong>derived durable, raw ephemeral</strong>
        </div>
      </div>
    );
  }

  if (drawer.type === "action") {
    return (
      <div className="drawer-detail">
        <div className="drawer-detail__meta">
          <Pill tone="ochre" icon={<LockKeyhole size={14} />}>
            Approval required
          </Pill>
          <Pill tone="outline">{drawer.action.externalSystem}</Pill>
        </div>
        <h3>{drawer.action.operation}</h3>
        <p>{drawer.action.payloadPreview.summary}</p>
        <div className="field-list">
          {drawer.action.payloadPreview.fields.map((field) => (
            <span className="field-list__wide" key={field.label}>
              <strong>{field.label}:</strong> {field.value}
            </span>
          ))}
        </div>
        <Button disabled icon={<LockKeyhole size={15} />} variant="primary">
          Owner approval service required
        </Button>
      </div>
    );
  }

  if (drawer.type === "metrics") {
    return (
      <div className="drawer-detail">
        <div className="drawer-detail__meta">
          <Pill tone="forest" icon={<DatabaseZap size={14} />}>
            Current view
          </Pill>
          <StatusBadge status={mockWorkspaceSummary.brainSeed.state === "degraded" ? "degraded" : "fresh"} />
        </div>
        <h3>Workspace coverage</h3>
        <p>{mockWorkspaceSummary.brainSeed.fullHistoryBackfill.note}</p>
        <div className="metric-grid">
          <span>
            <strong>{mockWorkspaceSummary.counts.pendingApprovals}</strong>
            <small>Pending approvals</small>
          </span>
          <span>
            <strong>{mockWorkspaceSummary.counts.ledgerEntriesToday}</strong>
            <small>Ledger rows today</small>
          </span>
          <span>
            <strong>{mockWorkspaceSummary.brainSeed.fullHistoryBackfill.percent}%</strong>
            <small>Backfill</small>
          </span>
          <span>
            <strong>{mockWorkspaceSummary.counts.liveWorkItems}</strong>
            <small>Live work items</small>
          </span>
        </div>
      </div>
    );
  }

  if (drawer.type === "live_work") {
    return (
      <div className="drawer-detail">
        <div className="drawer-detail__meta">
          <Pill tone="info" icon={<ClipboardList size={14} />}>
            Read only
          </Pill>
          <Pill tone="outline">No queue mutation</Pill>
        </div>
        <div className="list">
          {drawer.items.map((item) => (
            <div className="list-row list-row--stacked" key={item.id}>
              <span>
                <strong>{item.title}</strong>
                <small>{item.provider ?? "system"} - {item.etaLabel ?? "No ETA"}</small>
              </span>
              <Pill tone={item.state === "working" ? "forest" : "outline"}>{item.state}</Pill>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="drawer-detail">
      <div className="drawer-detail__meta">
        <StatusBadge status={drawer.answer.freshness.state} />
        <Pill tone="outline">Mock answer</Pill>
      </div>
      <h3>{drawer.query}</h3>
      <p>{drawer.answer.mode === "grounded" ? drawer.answer.answer : drawer.answer.declineReason}</p>
      <div className="section-gap">
        <ConfidenceMeter confidence={drawer.answer.confidence} />
        {drawer.answer.citations.length > 0 ? <ProvenanceTrail citations={drawer.answer.citations} /> : null}
      </div>
      {drawer.answer.citations[0] ? (
        <Button icon={<ShieldCheck size={15} />} onClick={() => onOpenDrawer(createSourceDrawer(drawer.answer.citations[0]))} variant="secondary">
          Inspect cited source
        </Button>
      ) : null}
    </div>
  );
}

function SourcePlaceholder({ label, hash }: { label?: string; hash?: string }) {
  return (
    <div aria-label="Redacted source placeholder" className="source-placeholder">
      <span>Redacted source placeholder</span>
      <strong>{label ?? "No live source preview available"}</strong>
      <small>{hash ?? "Live refetch required for provider details"}</small>
    </div>
  );
}

function formatActor(actor: LedgerEntry["actor"]) {
  return actor.replace("_", " ");
}

function formatStage(stage: LedgerEntry["stage"]) {
  return stage === "founder_decision" ? "owner decision" : stage;
}

function statusTone(status: LedgerEntry["status"]): "forest" | "danger" | "ochre" | "outline" {
  if (status === "approved" || status === "executed") return "forest";
  if (status === "failed" || status === "rejected") return "danger";
  if (status === "edited" || status === "snoozed" || status === "pending") return "ochre";
  return "outline";
}
