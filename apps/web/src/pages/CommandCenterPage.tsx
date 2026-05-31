import { useMemo, useState } from "react";
import type {
  ActionCardSection,
  ActionCardType,
  InsightActionCard,
  LiveWorkItem
} from "@cobrain/contracts";
import {
  Button,
  Card,
  ConfidenceMeter,
  Pill,
  ProvenanceTrail
} from "@cobrain/ui";
import {
  mockConnections,
  mockInsightCards,
  mockLiveWorkItems
} from "@cobrain/fixtures";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  BadgeCheck,
  Brain,
  CalendarCheck,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock3,
  CreditCard,
  FileSearch,
  Gauge,
  Instagram,
  Lightbulb,
  ListChecks,
  Mail,
  Megaphone,
  PauseCircle,
  Pencil,
  PlugZap,
  ReceiptText,
  RotateCcw,
  Search,
  Sparkles,
  UsersRound,
  XCircle
} from "lucide-react";

type LocalDecision = "approved" | "rejected" | "snoozed" | "resolved";

interface CardUiState {
  decision?: LocalDecision;
  draft: string;
  editing: boolean;
}

const sectionOrder: ActionCardSection[] = [
  "needs_you_now",
  "proposed_actions",
  "learning",
  "awareness"
];

const sectionCopy: Record<ActionCardSection, { title: string; description: string }> = {
  needs_you_now: {
    title: "Needs you now",
    description: "Owner decisions that are urgent or high-stakes enough to stay in front."
  },
  proposed_actions: {
    title: "Ready to approve",
    description: "Drafts and plans CoBrain can prepare, but not send without review."
  },
  learning: {
    title: "Learning queue",
    description: "New operating memory that stays reversible until the owner accepts it."
  },
  awareness: {
    title: "Watch list",
    description: "Useful source gaps and signals that do not need action yet."
  }
};

const cardTypeCopy: Record<ActionCardType, { label: string; icon: JSX.Element; tone: "forest" | "ochre" | "info" | "outline" }> = {
  email_reply: { label: "Email reply", icon: <Mail size={14} />, tone: "ochre" },
  calendar: { label: "Calendar", icon: <CalendarDays size={14} />, tone: "forest" },
  brain_update: { label: "Brain update", icon: <Brain size={14} />, tone: "info" },
  connection_recommendation: { label: "Connection", icon: <PlugZap size={14} />, tone: "outline" },
  browser_planned_action: { label: "Browser plan", icon: <FileSearch size={14} />, tone: "ochre" },
  generic_insight: { label: "Insight", icon: <Lightbulb size={14} />, tone: "info" }
};

const pulseMetrics = [
  {
    label: "Cash in - 7D",
    value: "$9,840",
    detail: "+$2,140 - 3 deposits cleared",
    icon: <CreditCard size={16} />,
    trend: "up"
  },
  {
    label: "Outstanding",
    value: "$3,320",
    detail: "1 overdue - INV-211 - 16 days",
    icon: <ReceiptText size={16} />,
    trend: "warn"
  },
  {
    label: "Reply time",
    value: "1.4h",
    detail: "-42% vs. your 30-day avg",
    icon: <Clock3 size={16} />,
    trend: "up"
  },
  {
    label: "Open inquiries",
    value: "5",
    detail: "2 cold - 2 unanswered >24h",
    icon: <UsersRound size={16} />,
    trend: "warn"
  },
  {
    label: "Hours saved - wk",
    value: "6.5h",
    detail: "+1.2h - 31 actions handled",
    icon: <Gauge size={16} />,
    trend: "up"
  }
];

const quickActions = [
  "Draft replies to 2 cold leads",
  "Chase INV-211",
  "Summarize my week"
];

const jumpTargets = [
  { label: "Leads & customers", icon: <UsersRound size={16} />, route: "/communication" },
  { label: "Invoices & cash", icon: <ReceiptText size={16} />, route: "/cash" },
  { label: "Campaigns & content", icon: <Megaphone size={16} />, route: "/campaigns" },
  { label: "Tasks & operations", icon: <ListChecks size={16} />, route: "/operations" },
  { label: "Calendar", icon: <CalendarCheck size={16} />, route: "/calendar" }
];

const connectionHealthRows = [
  { label: "Gmail", detail: "Synced 4 min ago", tone: "connected", icon: <Mail size={15} />, action: null },
  { label: "Google Calendar", detail: "Synced 4 min ago", tone: "connected", icon: <CalendarDays size={15} />, action: null },
  { label: "Square", detail: "Synced 11 min ago", tone: "connected", icon: <CreditCard size={15} />, action: null },
  { label: "Instagram", detail: "Re-auth needed - login expired", tone: "attention", icon: <Instagram size={15} />, action: "Fix" },
  { label: "QuickBooks", detail: "Not connected - 3 asks blocked", tone: "missing", icon: <ReceiptText size={15} />, action: "Connect" }
];

const priorityRank: Record<InsightActionCard["priority"], number> = {
  urgent: 0,
  proposed: 1,
  routine: 2
};

const decisionCopy: Record<LocalDecision, string> = {
  approved: "Resolved as approved. This mock records the owner decision locally and does not call a connector.",
  rejected: "Resolved as rejected. The proposal cannot execute from this local state.",
  snoozed: "Snoozed locally. No schedule or connector job was created.",
  resolved: "Resolved locally. No external action was proposed or executed."
};

function draftForCard(card: InsightActionCard) {
  return card.proposedAction?.payloadPreview.summary ?? "Read-only insight. No proposed external action.";
}

function createInitialCardState() {
  return mockInsightCards.reduce<Record<string, CardUiState>>((state, card) => {
    state[card.id] = {
      draft: draftForCard(card),
      editing: false
    };
    return state;
  }, {});
}

function groupCards(cards: InsightActionCard[]) {
  return sectionOrder.map((section) => ({
    section,
    cards: cards
      .filter((card) => card.section === section)
      .sort((left, right) => priorityRank[left.priority] - priorityRank[right.priority])
  }));
}

function activeProposalCount(cardStates: Record<string, CardUiState>) {
  return mockInsightCards.filter((card) => card.proposedAction && !cardStates[card.id]?.decision).length;
}

function humanize(value: string) {
  return value.replaceAll("_", " ");
}

function riskTone(card: InsightActionCard): "danger" | "ochre" | "forest" | "outline" {
  const risk = card.proposedAction?.riskLevel;
  if (card.priority === "urgent" || risk === "high") return "danger";
  if (risk === "medium" || card.priority === "proposed") return "ochre";
  if (risk === "low") return "forest";
  return "outline";
}

function riskLabel(card: InsightActionCard) {
  const risk = card.proposedAction?.riskLevel;
  if (card.priority === "urgent" || risk === "high") return "High stakes";
  if (risk === "medium") return "Review first";
  if (risk === "low") return "Low risk";
  return "For awareness";
}

function needsCountLabel(count: number) {
  return `${count} ${count === 1 ? "needs" : "need"} addressing`;
}

function LiveWorkRow({ item }: { item: LiveWorkItem }) {
  return (
    <div className="cc-work-row">
      <div className="cc-work-row__meta">
        <span className={`cc-work-dot cc-work-dot--${item.state}`} aria-hidden="true" />
        <span>{item.title}</span>
        {item.etaLabel ? <small>{item.etaLabel}</small> : null}
      </div>
      <div
        aria-label={`${item.title} progress`}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={item.progress}
        className="cc-work-row__progress"
        role="progressbar"
      >
        <span style={{ width: `${item.progress}%` }} />
      </div>
    </div>
  );
}

interface InsightActionCardViewProps {
  card: InsightActionCard;
  state: CardUiState;
  onDecision: (cardId: string, decision: LocalDecision) => void;
  onDraftChange: (cardId: string, draft: string) => void;
  onEditToggle: (cardId: string) => void;
  onUndo: (cardId: string) => void;
}

function InsightActionCardView({
  card,
  state,
  onDecision,
  onDraftChange,
  onEditToggle,
  onUndo
}: InsightActionCardViewProps) {
  const type = cardTypeCopy[card.cardType];
  const decision = state.decision;
  const action = card.proposedAction;
  const canEdit = Boolean(action?.canEdit && !decision);
  const provider = action?.externalSystem ?? card.citations[0]?.provider ?? "system";
  const primaryActionLabel = action
    ? action.actionType === "gmail_send"
      ? "Approve & send"
      : "Approve"
    : "Resolve";

  return (
    <Card accent={card.priority === "urgent" ? "ochre" : card.cardType === "brain_update" ? "info" : "neutral"} className="cc-action-card">
      <div className="cc-card-topline">
        <div className="cc-card-topline__labels">
          <Pill tone={type.tone} icon={type.icon}>
            {type.label}
          </Pill>
          <span className="cc-card-source">{humanize(provider)} - {card.freshness.state}</span>
        </div>
        <div className="cc-card-topline__labels">
          <Pill tone={riskTone(card)}>{riskLabel(card)}</Pill>
          <button className="cc-soft-chip" type="button">Source</button>
          <button className="cc-soft-chip" type="button">Why this?</button>
        </div>
      </div>

      <div className="cc-card-body">
        <span className="cc-pane-label">CoBrain noticed</span>
        <h3>{card.title}</h3>
        <p>{card.noticed}</p>

        <div className="cc-proposal-line">
          <span>Proposes</span>
          <strong>{action ? action.operation : state.draft}</strong>
        </div>

        {action ? (
          <div className={`cc-draft-preview ${state.editing ? "is-editing" : ""}`}>
            <div className="cc-draft-preview__header">
              <span>
                {type.icon}
                {action.connectedAccountLabel}
              </span>
              <small>{humanize(action.externalSystem)}</small>
            </div>
            <textarea
              aria-label={`${card.title} editable proposed action`}
              className="cc-action-draft"
              onChange={(event) => onDraftChange(card.id, event.target.value)}
              readOnly={!state.editing || Boolean(decision)}
              value={state.draft}
            />
          </div>
        ) : (
          <div className="cc-read-only-action">
            <Lightbulb size={18} />
            <span>{state.draft}</span>
          </div>
        )}

        <div className="cc-owner-note">
          <Sparkles size={15} />
          <span>{card.rationale}</span>
        </div>

        <details className="cc-card-details">
          <summary>Evidence and redactions</summary>
          {action ? (
            <div className="field-list cc-action-fields">
              {action.payloadPreview.fields.map((field) => (
                <span className="field-list__wide" key={field.label}>
                  <strong>{field.label}:</strong> {field.redacted ? "Redacted" : field.value}
                </span>
              ))}
            </div>
          ) : null}
          <ProvenanceTrail citations={card.citations} />
        </details>
      </div>

      {decision ? (
        <div className="cc-resolution">
          <BadgeCheck size={16} />
          <span>{decisionCopy[decision]}</span>
          <Button icon={<RotateCcw size={14} />} onClick={() => onUndo(card.id)} size="sm" variant="ghost">
            Undo
          </Button>
        </div>
      ) : null}

      <div className="cc-card-footer">
        <ConfidenceMeter confidence={card.confidence} />
        <div className="cc-card-controls" aria-label={`${card.title} controls`}>
          <Button
            disabled={Boolean(decision)}
            icon={<PauseCircle size={14} />}
            onClick={() => onDecision(card.id, "snoozed")}
            size="sm"
            variant="ghost"
          >
            Snooze
          </Button>
          <Button
            disabled={Boolean(decision)}
            icon={<XCircle size={14} />}
            onClick={() => onDecision(card.id, "rejected")}
            size="sm"
            variant="danger"
          >
            Reject
          </Button>
          <Button
            disabled={!canEdit}
            icon={<Pencil size={14} />}
            onClick={() => onEditToggle(card.id)}
            size="sm"
            variant={state.editing ? "primary" : "secondary"}
          >
            {state.editing ? "Save edit" : "Edit"}
          </Button>
          <Button
            disabled={Boolean(decision)}
            icon={<Check size={14} />}
            onClick={() => onDecision(card.id, action ? "approved" : "resolved")}
            size="sm"
            variant="primary"
          >
            {primaryActionLabel}
          </Button>
        </div>
      </div>
    </Card>
  );
}

interface NeedsYouNowQueueProps {
  cards: InsightActionCard[];
  cardStates: Record<string, CardUiState>;
  onDecision: (cardId: string, decision: LocalDecision) => void;
  onUndo: (cardId: string) => void;
}

function NeedsYouNowQueue({ cards, cardStates, onDecision, onUndo }: NeedsYouNowQueueProps) {
  const unresolvedCount = cards.filter((card) => !cardStates[card.id]?.decision).length;

  return (
    <Card accent="ochre" className="cc-needs-panel">
      <div className="cc-section-heading">
        <div>
          <h2>
            <span className="cc-urgent-dot" />
            {sectionCopy.needs_you_now.title}
          </h2>
          <p>{sectionCopy.needs_you_now.description}</p>
        </div>
        <Pill tone={unresolvedCount > 0 ? "danger" : "forest"}>{needsCountLabel(unresolvedCount)}</Pill>
      </div>

      <div aria-label="Needs you now item pills" className="cc-needs-pill-list">
        {cards.map((card) => {
          const decision = cardStates[card.id]?.decision ?? "pending";
          const type = cardTypeCopy[card.cardType];

          return (
            <div className="cc-need-pill-row" key={card.id}>
              <button
                className="cc-need-pill"
                data-decision-state={decision}
                type="button"
                onClick={() => {
                  if (decision === "pending") {
                    onDecision(card.id, card.proposedAction ? "approved" : "resolved");
                  }
                }}
              >
                <span className="cc-need-pill__type">{type.icon}{type.label}</span>
                <strong>{card.title}</strong>
                <small>{riskLabel(card)}</small>
              </button>
              <div className="cc-need-pill-actions" aria-label={`${card.title} quick decisions`}>
                {decision === "pending" ? (
                  <>
                    <button
                      aria-label={`Accept ${card.title}`}
                      className="cc-pill-action cc-pill-action--accept"
                      onClick={() => onDecision(card.id, card.proposedAction ? "approved" : "resolved")}
                      type="button"
                    >
                      <Check size={14} />
                      <span>Accept</span>
                    </button>
                    <button
                      aria-label={`Deny ${card.title}`}
                      className="cc-pill-action cc-pill-action--deny"
                      onClick={() => onDecision(card.id, "rejected")}
                      type="button"
                    >
                      <XCircle size={14} />
                      <span>Deny</span>
                    </button>
                    <button
                      aria-label={`Skip ${card.title}`}
                      className="cc-pill-action cc-pill-action--skip"
                      onClick={() => onDecision(card.id, "snoozed")}
                      type="button"
                    >
                      <PauseCircle size={14} />
                      <span>Skip</span>
                    </button>
                  </>
                ) : (
                  <button
                    aria-label={`Undo ${card.title}`}
                    className="cc-pill-action cc-pill-action--undo"
                    onClick={() => onUndo(card.id)}
                    type="button"
                  >
                    <RotateCcw size={14} />
                    <span>Undo</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function CommandCenterRail({
  connectedSources,
  proposalCount,
  unresolvedNeeds
}: {
  connectedSources: number;
  proposalCount: number;
  unresolvedNeeds: number;
}) {
  return (
    <aside className="cc-right-rail" aria-label="Command Center shortcuts and health">
      <Card className="cc-rail-card">
        <div className="cc-rail-heading">
          <span>Jump into</span>
        </div>
        <div className="cc-jump-list">
          {jumpTargets.map((target) => (
            <Link className="cc-jump-row" key={target.label} to={target.route}>
              <span className="cc-jump-row__icon">{target.icon}</span>
              <strong>{target.label}</strong>
              <ChevronRight size={15} />
            </Link>
          ))}
        </div>
        <p className="cc-rail-note">Contextual workspaces, not departments. Pillars are filters here, never nav.</p>
      </Card>

      <Card className="cc-rail-card">
        <div className="cc-rail-heading">
          <span>Connection health</span>
          <Link className="cc-rail-link" to="/connections">Manage</Link>
        </div>
        <div className="cc-health-list">
          {connectionHealthRows.map((connection) => (
            <div className="cc-health-row" key={connection.label}>
              <span className={`cc-health-row__icon cc-health-row__icon--${connection.tone}`}>{connection.icon}</span>
              <span>
                <strong>{connection.label}</strong>
                <small>{connection.detail}</small>
              </span>
              {connection.action ? (
                <button className="cc-health-action" type="button">{connection.action}</button>
              ) : (
                <span className="cc-health-dot" />
              )}
            </div>
          ))}
        </div>
        <p className="cc-rail-note">Connecting accounting would unblock 3 stalled actions this week.</p>
      </Card>

      <Card className="cc-rail-card cc-rail-card--summary">
        <div>
          <strong>{unresolvedNeeds}</strong>
          <span>needs owner review</span>
        </div>
        <div>
          <strong>{proposalCount}</strong>
          <span>ready proposals</span>
        </div>
        <div>
          <strong>{connectedSources}/{mockConnections.length}</strong>
          <span>sources connected</span>
        </div>
      </Card>
    </aside>
  );
}

export function CommandCenterPage() {
  const [cardStates, setCardStates] = useState(createInitialCardState);
  const groupedCards = useMemo(() => groupCards(mockInsightCards), []);
  const connectedSources = mockConnections.filter((connection) => connection.health === "connected").length;
  const unresolvedNeeds = mockInsightCards.filter(
    (card) => card.section === "needs_you_now" && !cardStates[card.id]?.decision
  ).length;
  const proposalCount = activeProposalCount(cardStates);

  function handleDecision(cardId: string, decision: LocalDecision) {
    setCardStates((current) => ({
      ...current,
      [cardId]: {
        ...current[cardId],
        decision,
        editing: false
      }
    }));
  }

  function handleDraftChange(cardId: string, draft: string) {
    setCardStates((current) => ({
      ...current,
      [cardId]: {
        ...current[cardId],
        draft
      }
    }));
  }

  function handleEditToggle(cardId: string) {
    setCardStates((current) => ({
      ...current,
      [cardId]: {
        ...current[cardId],
        editing: !current[cardId]?.editing
      }
    }));
  }

  function handleUndo(cardId: string) {
    const card = mockInsightCards.find((item) => item.id === cardId);
    if (!card) return;
    setCardStates((current) => ({
      ...current,
      [cardId]: {
        decision: undefined,
        draft: draftForCard(card),
        editing: false
      }
    }));
  }

  return (
    <section className="command-center">
      <header className="cc-header">
        <div>
          <span className="cb-eyebrow">Thursday - May 29, 2026</span>
          <h1>Good morning, Marin.</h1>
          <p>
            CoBrain watched your tools overnight. <strong>{proposalCount} things need a decision</strong> - {unresolvedNeeds} cannot wait.
            Everything else is handled or scheduled.
          </p>
        </div>
        <Button icon={<CheckCircle2 size={15} />} size="sm" variant="secondary">
          Approve all high-confidence
        </Button>
      </header>

      <form className="cc-command-bar" onSubmit={(event) => event.preventDefault()}>
        <Search size={19} />
        <label htmlFor="cc-command-input">Ask CoBrain</label>
        <input
          disabled
          id="cc-command-input"
          placeholder="Ask CoBrain a question, or tell it what to do..."
          type="text"
        />
        <kbd>⌘K</kbd>
      </form>

      <div className="cc-quick-actions" aria-label="Suggested commands">
        {quickActions.map((action) => (
          <button key={action} type="button">
            {action}
          </button>
        ))}
      </div>

      <div className="cc-pulse-strip" aria-label="Pulse metrics">
        {pulseMetrics.map((metric) => (
          <div className={`cc-pulse-metric cc-pulse-metric--${metric.trend}`} key={metric.label}>
            <small>{metric.icon}{metric.label}<ChevronRight size={12} /></small>
            <strong>{metric.value}</strong>
            <span>{metric.detail}</span>
          </div>
        ))}
      </div>

      <section className="cc-live-bar" aria-label="Live work status">
        <div className="cc-live-bar__status">
          <span className="cc-work-dot cc-work-dot--working" aria-hidden="true" />
          <div>
            <h2>CoBrain is on it</h2>
            <p>{mockLiveWorkItems.filter((item) => item.state === "working").length} working - 2 scheduled - 2 need attention</p>
          </div>
        </div>
        <div className="cc-work-list">
          {mockLiveWorkItems.slice(0, 2).map((item) => (
            <LiveWorkRow item={item} key={item.id} />
          ))}
        </div>
        <button className="cc-view-all" type="button">
          View all
          <ArrowRight size={14} />
        </button>
      </section>

      <div className="cc-content-grid">
        <main className="cc-feed">
          {groupedCards.map(({ section, cards }) => (
            section === "needs_you_now" ? (
              <section aria-label="Needs you now decision queue" className="cc-feed-section" key={section}>
                <NeedsYouNowQueue cards={cards} cardStates={cardStates} onDecision={handleDecision} onUndo={handleUndo} />
              </section>
            ) : (
              <section className="cc-feed-section" key={section}>
                <div className="cc-section-heading">
                  <div>
                    <h2>{sectionCopy[section].title}</h2>
                    <p>{sectionCopy[section].description}</p>
                  </div>
                  <Pill tone="outline">{cards.length}</Pill>
                </div>
                <div className="cc-section-cards">
                  {cards.map((card) => (
                    <InsightActionCardView
                      card={card}
                      key={card.id}
                      onDecision={handleDecision}
                      onDraftChange={handleDraftChange}
                      onEditToggle={handleEditToggle}
                      onUndo={handleUndo}
                      state={cardStates[card.id] ?? { draft: draftForCard(card), editing: false }}
                    />
                  ))}
                </div>
              </section>
            )
          ))}
        </main>
        <CommandCenterRail connectedSources={connectedSources} proposalCount={proposalCount} unresolvedNeeds={unresolvedNeeds} />
      </div>
    </section>
  );
}
