/**
 * InsightCard: the take-action feed's atomic unit, rebuilt to the Claude Design
 * handoff (the two-column observe / draft `.insight` card).
 *
 * One card per insight. When the insight has a PENDING proposal it renders the
 * full card: the observation on the left, the proposal's derived draft on the
 * right (editable for emails), and a foot with Reject / Edit / Approve wired to
 * decideProposal (APPROVE | EDIT | REJECT). A read-only insight (no proposal)
 * renders the observation plus Dismiss (and a Draft action when actionable).
 *
 * The proposal testids (proposal-approve / proposal-reject / proposal-result)
 * are preserved so the founder-loop e2e keeps working.
 *
 * PRIVACY: only derived statements + breadcrumb labels render, never raw bodies.
 * No em dashes (CLAUDE.md).
 */

import { useState } from "react";

import { Icon } from "@/components/icons";
import { providerLabel } from "@/hooks/useFreshness";
import { ApiError } from "@/services/api";
import {
  decideProposal,
  dismissInsight,
  draftFromInsight,
} from "@/services/generated/api-client";
import type { Insights, Proposals } from "@/services/generated/api-types";

type Insight = Insights["insights"][number];
type Proposal = Proposals["proposals"][number];

type Pillar = { key: "sales" | "ops" | "marketing" | "finance"; label: string };

// B1: the real pillar from the API (set by the detector at synthesis). Maps the
// enum to the badge {key,label}. Keyed by the generated enum union (not a loose
// string) so a new backend pillar without a badge mapping is a COMPILE error here.
const API_PILLAR: Record<NonNullable<Insight["pillar"]>, Pillar> = {
  SALES: { key: "sales", label: "Sales" },
  OPS: { key: "ops", label: "Operations" },
  FINANCE: { key: "finance", label: "Finance" },
  MARKETING: { key: "marketing", label: "Marketing" },
};

// The badge pillar: prefer the real API field (B1); fall back to a keyword
// heuristic for pre-B1 rows the synthesizer has not classified.
function pillarFor(insight: Insight, actionType?: string): Pillar {
  if (insight.pillar) return API_PILLAR[insight.pillar];
  const t = `${insight.insightType} ${actionType ?? ""}`.toLowerCase();
  if (t.includes("email") || t.includes("reply") || t.includes("send") || t.includes("lead")) {
    return { key: "sales", label: "Sales" };
  }
  if (t.includes("invoice") || t.includes("refund") || t.includes("billing") || t.includes("payment")) {
    return { key: "finance", label: "Finance" };
  }
  if (t.includes("campaign") || t.includes("launch") || t.includes("marketing")) {
    return { key: "marketing", label: "Marketing" };
  }
  return { key: "ops", label: "Operations" };
}

function confInfo(confidence: number): { key: "high" | "review"; label: string } {
  return confidence >= 0.66
    ? { key: "high", label: "High confidence" }
    : { key: "review", label: "Review carefully" };
}

function actionLabel(actionType: string): string {
  if (actionType.includes("calendar") || actionType.includes("event") || actionType.includes("schedule")) {
    return "Approve and schedule";
  }
  if (actionType.includes("email") || actionType.includes("send")) return "Approve and send";
  return "Approve";
}

function sourceLabel(breadcrumb: unknown): string | null {
  const arr = Array.isArray(breadcrumb) ? breadcrumb : breadcrumb ? [breadcrumb] : [];
  for (const b of arr) {
    if (b && typeof b === "object") {
      const provider = (b as Record<string, unknown>)["provider"];
      if (typeof provider === "string" && provider) return providerLabel(provider.toUpperCase());
    }
  }
  return null;
}

function timeAgo(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "noticed recently";
  const mins = Math.max(1, Math.round((Date.now() - then) / 60000));
  if (mins < 60) return `noticed ${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `noticed ${hrs} hr ago`;
  return `noticed ${Math.round(hrs / 24)} d ago`;
}

function editedPayloadFor(proposal: Proposal, body: string): unknown {
  const base =
    proposal.editableDraft && typeof proposal.editableDraft === "object"
      ? (proposal.editableDraft as Record<string, unknown>)
      : {};
  return { ...base, body };
}

type InsightCardProps = {
  insight: Insight;
  proposal?: Proposal;
  onChanged: () => void;
  onError: (message: string) => void;
};

export default function InsightCard({ insight, proposal, onChanged, onError }: InsightCardProps) {
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<"open" | "sent" | "rejected">("open");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(proposal?.draftSummary ?? "");
  const [edited, setEdited] = useState(false);
  const [ledgerId, setLedgerId] = useState<string | null>(null);

  const pillar = pillarFor(insight, proposal?.actionType);
  const conf = confInfo(insight.confidence);
  const action = proposal ? actionLabel(proposal.actionType) : null;
  const editable = proposal?.actionType === "draft_and_send_email";
  const src = sourceLabel(insight.breadcrumb);

  async function decide(decision: "APPROVE" | "EDIT" | "REJECT") {
    if (!proposal) return;
    setBusy(true);
    try {
      const editedPayload = decision === "EDIT" ? editedPayloadFor(proposal, draft) : undefined;
      const result = await decideProposal({ id: proposal.id }, { decision, editedPayload });
      setLedgerId(result.ledgerEntryId);
      if (decision === "REJECT") {
        setState("rejected");
        window.setTimeout(onChanged, 400);
      } else {
        setState("sent");
        window.setTimeout(onChanged, 1200);
      }
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function runInsight(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      onChanged();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (state === "rejected") {
    return <div className="insight gone" aria-hidden="true" />;
  }

  if (state === "sent") {
    return (
      <div className="insight" data-testid={proposal ? `proposal-${proposal.id}` : undefined}>
        <div className="sent-state">
          <div className="check">
            <Icon name="check" size={17} />
          </div>
          <div className="txt" data-testid={proposal ? `proposal-result-${proposal.id}` : undefined}>
            {action?.includes("schedule") ? "Scheduled" : "Sent"} and recorded in the action ledger.
            <small data-testid={proposal ? `proposal-ledger-${proposal.id}` : undefined}>
              {edited ? "Your edit was captured. ConnectAI proposed a brain update. " : "Approved as drafted. "}
              {ledgerId ? `ledger ${ledgerId}` : "recorded in the action ledger"}
            </small>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="insight" data-testid={proposal ? `proposal-${proposal.id}` : `insight-${insight.id}`}>
      <div className="ins-head">
        <div className="ins-meta">
          <span className={`pillar ${pillar.key}`}>{pillar.label}</span>
          <span className={`conf ${conf.key}`}>
            <span className="dot" />
            {conf.label}
          </span>
        </div>
        <span className="ins-ts">{timeAgo(insight.createdAt)}</span>
      </div>

      <div className={proposal ? "ins-body" : undefined}>
        <div className="obs">
          <div className="k">Noticed</div>
          <p>{insight.observation}</p>
          {src ? (
            <span className="src">
              <Icon name="arrow" size={12} stroke={2} />
              {src}
            </span>
          ) : null}
        </div>

        {proposal ? (
          <div className="draft">
            <div className="k">I'd {action?.toLowerCase().includes("schedule") ? "do this" : "send this"} in your voice</div>
            <div
              className={`editable${editing ? " editing" : ""}`}
              contentEditable={editing}
              suppressContentEditableWarning
              onInput={(event) => {
                setDraft(event.currentTarget.textContent ?? "");
                setEdited(true);
              }}
            >
              {proposal.draftSummary}
            </div>
          </div>
        ) : null}
      </div>

      <div className="ins-foot">
        {edited ? (
          <span className="saved">
            <Icon name="check" size={13} />
            edit captured, teaches your brain
          </span>
        ) : (
          <span className="why">Why: {insight.rationale}</span>
        )}

        {proposal ? (
          <>
            <button
              className="btn btn-ghost"
              disabled={busy}
              data-testid={`proposal-reject-${proposal.id}`}
              onClick={() => void decide("REJECT")}
              type="button"
            >
              Reject
            </button>
            {editable ? (
              <button
                className="btn btn-secondary"
                disabled={busy}
                data-testid={`proposal-edit-${proposal.id}`}
                onClick={() => setEditing((value) => !value)}
                type="button"
              >
                <Icon name="edit" size={14} />
                {editing ? "Done" : "Edit"}
              </button>
            ) : null}
            <button
              className="btn btn-primary"
              disabled={busy}
              data-testid={`proposal-approve-${proposal.id}`}
              onClick={() => void decide(edited ? "EDIT" : "APPROVE")}
              type="button"
            >
              {action}
            </button>
          </>
        ) : (
          <>
            {insight.actionable && !insight.hasPendingProposal ? (
              <button
                className="btn btn-secondary"
                disabled={busy}
                data-testid={`insight-draft-${insight.id}`}
                onClick={() => void runInsight(() => draftFromInsight({ id: insight.id }))}
                type="button"
              >
                Draft a reply
              </button>
            ) : null}
            <button
              className="btn btn-ghost"
              disabled={busy}
              data-testid={`insight-dismiss-${insight.id}`}
              onClick={() => void runInsight(() => dismissInsight({ id: insight.id }))}
              type="button"
            >
              Dismiss
            </button>
          </>
        )}
      </div>
    </div>
  );
}
