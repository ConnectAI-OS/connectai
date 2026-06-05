/**
 * InsightCard: the take-action feed's atomic unit, on the two-axis A1 model.
 *
 * One card per insight. When the insight has a PENDING proposal it renders the
 * full two-column card:
 *  - the OBSERVE panel (left, the source axis): the derived observation + a
 *    breadcrumb evidence chip ("Gmail thread", "Granola meeting"), never raw
 *    content. The transcript case is the sharpest privacy test: we render only
 *    insight.observation (the derived takeaway) plus a "view in <source>" link.
 *  - the DRAFT panel (right, the action axis): an action-specific renderer keyed
 *    by `actionType` (email composer, calendar event editor, ...) over the
 *    derived `editableDraft` values + the declared `editableSchema`. Unknown
 *    actions degrade to a generic / legacy renderer.
 *
 * Approve runs the tool via decideProposal(APPROVE); Edit toggles the fields and
 * Approve then POSTs decideProposal(EDIT, editedDraft) over the SAME tool-bus
 * path the agent uses (M9 parity). The recipient/attendees are server-composed
 * and never editable here (the backend excludes them from editableDraft).
 *
 * The proposal testids (proposal-approve / proposal-reject / proposal-result /
 * proposal-ledger) are preserved so the founder-loop e2e keeps working.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useMemo, useRef, useState } from "react";

import { Icon } from "@/components/icons";
import { ApiError } from "@/services/api";
import {
  decideProposal,
  dismissInsight,
  draftFromInsight,
} from "@/services/generated/api-client";
import type { Insights, Proposals } from "@/services/generated/api-types";
import {
  rendererFor,
  sourceChipFrom,
  type DraftValues,
} from "@/features/feed/action-renderers";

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

function timeAgo(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "noticed recently";
  const mins = Math.max(1, Math.round((Date.now() - then) / 60000));
  if (mins < 60) return `noticed ${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `noticed ${hrs} hr ago`;
  return `noticed ${Math.round(hrs / 24)} d ago`;
}

function initialValues(proposal?: Proposal): DraftValues {
  if (proposal?.editableDraft && typeof proposal.editableDraft === "object") {
    return { ...(proposal.editableDraft as DraftValues) };
  }
  return {};
}

/** String-coerce a draft value for comparison (mirrors the renderer's strVal). */
function asStr(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  if (typeof value === "object") return "";
  return String(value);
}

/** Whether `values` diverges from the proposal's original derived draft. Computed
 *  (not a sticky flag), so reverting an edit back to the original clears it. */
function isEdited(proposal: Proposal | undefined, values: DraftValues): boolean {
  if (!proposal) return false;
  const init = initialValues(proposal);
  const keys = new Set([...Object.keys(init), ...Object.keys(values)]);
  for (const k of keys) {
    if (asStr(init[k]) !== asStr(values[k])) return true;
  }
  return false;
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
  const [values, setValues] = useState<DraftValues>(() => initialValues(proposal));
  const [ledgerId, setLedgerId] = useState<string | null>(null);

  // Guards for async work outliving the card: a card decided just before the feed
  // refetch removes it must not setState after unmount, and its post-success reload
  // timer must be cleared.
  const alive = useRef(true);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const timers = useRef<number[]>([]);
  useEffect(() => {
    // Reset to true on (re)mount: under React StrictMode the effect runs
    // setup -> cleanup -> setup, so a cleanup-only ref would stay false on the
    // remount and silently swallow every post-await setState (e.g. the approve
    // would never reach its "sent" state). Caught by the live founder-loop.
    alive.current = true;
    return () => {
      alive.current = false;
      timers.current.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  // Reseed the edit buffer when the server draft for THIS proposal id changes in
  // place (a refetch re-derived it), but never clobber an edit in progress.
  const draftSig = JSON.stringify(proposal?.editableDraft ?? null);
  useEffect(() => {
    // Keyed on the serialized draft only: reseed when the server draft CONTENT
    // changes (a refetch re-derived this same proposal id), not on every
    // proposal-object identity change. proposal is read fresh from this closure,
    // which is rebuilt whenever draftSig changes.
    if (!editingRef.current) setValues(initialValues(proposal));
  }, [draftSig]);

  // B1: the badge reads the real API pillar (with the keyword fallback inside).
  const pillar = pillarFor(insight, proposal?.actionType);
  const conf = confInfo(insight.confidence);
  const renderer = proposal ? rendererFor(proposal.actionType) : null;
  const src = sourceChipFrom(insight.breadcrumb);
  const resultVerb = renderer?.resultVerb ?? "Sent";
  // Only actions that publish a non-empty editable surface can be edited; for the
  // rest the backend fails EDIT closed, so the card is Approve-only.
  const editable = !!(proposal?.editableSchema && proposal.editableSchema.length > 0);
  const edited = useMemo(() => isEdited(proposal, values), [proposal, values]);

  function changeField(key: string, value: string) {
    setValues((v) => ({ ...v, [key]: value }));
  }

  async function decide(decision: "APPROVE" | "EDIT" | "REJECT") {
    if (!proposal) return;
    setBusy(true);
    try {
      const editedPayload = decision === "EDIT" ? values : undefined;
      const result = await decideProposal({ id: proposal.id }, { decision, editedPayload });
      if (!alive.current) return;
      setLedgerId(result.ledgerEntryId);
      if (decision === "REJECT") {
        setState("rejected");
        timers.current.push(window.setTimeout(onChanged, 400));
      } else {
        setState("sent");
        timers.current.push(window.setTimeout(onChanged, 1200));
      }
    } catch (err) {
      if (!alive.current) return;
      onError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function runInsight(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      if (alive.current) onChanged();
    } catch (err) {
      if (alive.current) {
        onError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
      }
    } finally {
      if (alive.current) setBusy(false);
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
            {resultVerb} and recorded in the action ledger.
            <small data-testid={proposal ? `proposal-ledger-${proposal.id}` : undefined}>
              {edited ? "Your edit was captured. ConnectAI proposed a brain update. " : "Approved as drafted. "}
              {ledgerId ? `ledger ${ledgerId}` : "recorded in the action ledger"}
            </small>
          </div>
        </div>
      </div>
    );
  }

  const DraftBody = renderer?.DraftBody;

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
            <a
              className="src"
              href={src.permalink ?? undefined}
              target={src.permalink ? "_blank" : undefined}
              rel={src.permalink ? "noreferrer" : undefined}
              data-testid="insight-source"
              aria-disabled={src.permalink ? undefined : true}
            >
              <Icon name={src.icon} size={12} stroke={2} />
              {src.label} {src.unit}
            </a>
          ) : null}
        </div>

        {proposal && renderer && DraftBody ? (
          <div className="draft">
            <div className="k">{editing ? "Edit the draft, then approve" : renderer.kicker}</div>
            <DraftBody
              proposal={proposal}
              values={values}
              editing={editing}
              onChange={changeField}
            />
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

        {proposal && renderer ? (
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
              {renderer.approveVerb}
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
