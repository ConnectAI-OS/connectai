/**
 * BrainPage: the durable-asset surface, rebuilt to the Claude Design handoff.
 *
 * A segmented control toggles two sections (the kit IA):
 *   - Knowledge bank: the four categories (Voice / Policies / Entities /
 *     Playbooks) as kit `.brain-cat` cards. Voice/Policies/Playbooks are
 *     procedural records (listPolicies) grouped by the first-class `category`
 *     field (B3); Entities come from listBrainEntities. A pending banner surfaces
 *     PROPOSED learning.
 *   - Query: the ask surface (the canonical place to ask the brain), wired to
 *     the live answerQuestion. This is where Ask now lives.
 *
 * PRIVACY: only derived statements + breadcrumb labels render, never raw bodies.
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useRef, useState } from "react";

import { Icon, type IconName } from "@/components/icons";
import ViewSourceLink from "@/components/ViewSourceLink";
import { useAsync } from "@/hooks/useAsync";
import { ApiError } from "@/services/api";
import {
  answerQuestion,
  decidePolicy,
  listBrainEntities,
  listBrainSuggestions,
  listPolicies,
} from "@/services/generated/api-client";
import type { Policies, QueryAnswer } from "@/services/generated/api-types";
import { declineText, hasConnectedSources } from "@/lib/declineText";

type PolicyRow = Policies["policies"][number];
// A knowledge-bank row. PROPOSED procedural records carry their id so the
// owner can approve/edit/reject the learning inline (C2); entities have none.
type Item = { txt: string; meta: string; policyId?: string; proposed?: boolean; approved?: boolean };

function policyItem(p: PolicyRow): Item {
  return {
    txt: p.statement,
    meta: p.status === "APPROVED" ? `approved${p.validFrom ? ` ${p.validFrom.slice(0, 10)}` : ""}` : "proposed",
    policyId: p.id,
    proposed: p.status === "PROPOSED",
    approved: p.status === "APPROVED",
  };
}

// B5: the one-tap revert on a CONFIRMED (APPROVED) learning, wired to
// decidePolicy(REVERT) over the same path the agent uses (M9). Restores the prior
// version if one exists. The kit's hover-revealed `.revert` affordance.
function RevertAction({ item, onChanged, onError }: { item: Item; onChanged: () => void; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  async function revert() {
    if (!item.policyId) return;
    setBusy(true);
    try {
      await decidePolicy({ id: item.policyId }, { decision: "REVERT" });
      onChanged();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Could not revert that learning. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      className="revert"
      disabled={busy}
      data-testid={`learning-revert-${item.policyId}`}
      onClick={() => void revert()}
      type="button"
      title="Undo this learning"
    >
      revert
    </button>
  );
}

// The inline Approve / Edit / Reject controls for a PROPOSED learning change,
// wired to decidePolicy (CONFIRM / EDIT / REJECT) over the same path the agent
// uses (M9). Approving an edited statement sends EDIT with editedStatement.
function LearningActions({ item, onChanged, onError }: { item: Item; onChanged: () => void; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.txt);
  // `edited` is computed from the text diff ONLY, NOT from whether the editor is
  // expanded: collapsing the editor via "Done" must not silently drop the change
  // and fall back to CONFIRM with the original wording.
  const trimmed = text.trim();
  const edited = trimmed.length > 0 && trimmed !== item.txt.trim();
  // An open editor cleared to empty is an incomplete edit: block Approve rather
  // than silently confirming the original statement the owner was replacing.
  const emptyEdit = editing && trimmed.length === 0;

  // Guard async work that can outlive this row (a successful decide triggers a
  // reload that unmounts it; the owner can also leave the Knowledge bank section).
  const alive = useRef(true);
  const inFlight = useRef(false);
  useEffect(() => {
    // Reset to true on (re)mount: under React StrictMode the effect runs
    // setup -> cleanup -> setup, so a cleanup-only ref would stay false on the
    // remount and leave the row stuck busy after a decision (the same class of
    // bug the live founder-loop caught in InsightCard).
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function decide(decision: "CONFIRM" | "EDIT" | "REJECT") {
    if (!item.policyId || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await decidePolicy(
        { id: item.policyId },
        decision === "EDIT" ? { decision, editedStatement: trimmed } : { decision },
      );
      // Gate the parent callbacks on `alive` too (the comment's full intent): if
      // the owner left the Knowledge bank mid-flight, do not reload or set an error
      // banner on the unmounted KnowledgeBank.
      if (alive.current) onChanged();
    } catch (err) {
      if (alive.current) {
        onError(err instanceof ApiError ? err.message : "Could not record that decision. Please try again.");
      }
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }

  return (
    <div className="bi-actions" data-testid={`learning-${item.policyId}`}>
      {editing ? (
        <textarea
          className="bi-edit"
          value={text}
          rows={2}
          aria-label="Edit the learned statement"
          data-testid={`learning-edit-${item.policyId}`}
          onChange={(e) => setText(e.target.value)}
        />
      ) : null}
      <div className="bi-btns">
        <button
          className="btn btn-ghost"
          disabled={busy}
          data-testid={`learning-reject-${item.policyId}`}
          onClick={() => void decide("REJECT")}
          type="button"
        >
          Reject
        </button>
        <button
          className="btn btn-secondary"
          disabled={busy}
          data-testid={`learning-edit-toggle-${item.policyId}`}
          onClick={() => setEditing((v) => !v)}
          type="button"
        >
          <Icon name="edit" size={13} />
          {editing ? "Done" : "Edit"}
        </button>
        <button
          className="btn btn-primary"
          disabled={busy || emptyEdit}
          data-testid={`learning-approve-${item.policyId}`}
          onClick={() => void decide(edited ? "EDIT" : "CONFIRM")}
          type="button"
        >
          {edited ? "Save and approve" : "Approve"}
        </button>
      </div>
    </div>
  );
}

function KnowledgeBank() {
  const entities = useAsync((signal) => listBrainEntities({ signal }), []);
  const policies = useAsync((signal) => listPolicies({ status: "all" }, { signal }), []);
  const [error, setError] = useState<string | null>(null);

  const reload = () => {
    policies.reload();
    setError(null);
  };

  const policyRows = policies.data?.policies ?? [];
  // B3: group by the first-class category (the API derives it from the key for
  // pre-B3 rows, so it is always present) instead of parsing procedureKey prefixes.
  const voice = policyRows.filter((p) => p.category === "VOICE").map(policyItem);
  const playbooks = policyRows.filter((p) => p.category === "PLAYBOOK").map(policyItem);
  const rules = policyRows.filter((p) => p.category === "POLICY").map(policyItem);
  // B4: show the derived descriptor (top fact statement) as the entity text, the
  // kind as the meta; fall back to the opaque label when the entity has no fact.
  const entityItems: Item[] = (entities.data?.entities ?? []).map((e) => ({
    txt: e.descriptor ?? e.label,
    meta: e.kind,
  }));
  const pending = policyRows.filter((p) => p.status === "PROPOSED");

  const cats: ReadonlyArray<{ key: string; title: string; desc: string; icon: IconName; color: string; wash: string; items: Item[] }> = [
    { key: "voice", title: "Voice", desc: "How you write", icon: "spark", color: "var(--accent)", wash: "var(--accent-wash)", items: voice },
    { key: "policies", title: "Policies", desc: "The rules your business runs by", icon: "shield", color: "var(--slate)", wash: "var(--slate-wash)", items: rules },
    { key: "entities", title: "Entities", desc: "People, customers, accounts", icon: "user", color: "var(--clay)", wash: "var(--clay-wash)", items: entityItems },
    { key: "playbooks", title: "Playbooks", desc: "Repeatable plays ConnectAI learned", icon: "brain", color: "#a8780f", wash: "var(--gold-wash)", items: playbooks },
  ];

  return (
    <div>
      <div style={{ marginBottom: 18 }}>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>
          Everything ConnectAI has learned about your business, owner-approved, versioned, and one-tap
          revertible. Not a black box.
        </p>
      </div>

      {error ? (
        <div className="pending" role="alert" data-testid="learning-error" style={{ marginBottom: 14 }}>
          <span className="txt">{error}</span>
          <button className="btn btn-ghost" onClick={() => setError(null)} type="button">
            Dismiss
          </button>
        </div>
      ) : null}

      {pending.length > 0 ? (
        <div className="pending" data-testid="learning-pending-banner">
          <Icon name="spark" size={18} style={{ color: "#a8780f", flex: "none" }} />
          <div className="txt">
            <b>Pending:</b> {pending.length} learning {pending.length === 1 ? "change is" : "changes are"} waiting
            for your approval. Review and approve them below.
          </div>
        </div>
      ) : null}

      <div className="brain-grid">
        {cats.map((c) => (
          <div className="brain-cat" key={c.key}>
            <div className="bc-head">
              <div className="ic" style={{ background: c.wash, color: c.color }}>
                <Icon name={c.icon} size={17} stroke={1.9} />
              </div>
              <div>
                <h3>{c.title}</h3>
                <p>{c.desc}</p>
              </div>
              <span className="n">{c.items.length}</span>
            </div>
            <div className="bc-body">
              {c.items.length === 0 ? (
                <div className="brain-item">
                  <div className="txt muted">ConnectAI is still learning this from your tools.</div>
                </div>
              ) : (
                c.items.map((it, k) => (
                  <div className={`brain-item${it.proposed ? " proposed" : ""}`} key={it.policyId ?? k}>
                    <div className="txt">
                      {it.txt}
                      <small>{it.meta}</small>
                      {it.proposed && it.policyId ? (
                        <LearningActions item={it} onChanged={reload} onError={setError} />
                      ) : null}
                    </div>
                    {it.approved && it.policyId ? (
                      <RevertAction item={it} onChanged={reload} onError={setError} />
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// Evergreen fallback shown only until the brain-derived suggestions (B6) load.
// Kept in sync with the API evergreen list in brain.controller.ts
// (suggestedQuestions); if you change one, change both. The API is the source of
// truth once listBrainSuggestions resolves; this is purely the pre-load placeholder.
const FALLBACK_SUGGESTIONS = [
  "What changed this week?",
  "What is our refund policy?",
  "What did we agree at the last review?",
];

function QuerySection() {
  const [q, setQ] = useState("");
  const [asked, setAsked] = useState(false);
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState<QueryAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // B6: suggested questions derived from the brain (top entities + evergreen).
  const suggestionsResult = useAsync((signal) => listBrainSuggestions({ signal }), []);
  const suggestions = suggestionsResult.data?.suggestions?.length
    ? suggestionsResult.data.suggestions
    : FALLBACK_SUGGESTIONS;

  async function ask(text?: string) {
    const query = (text ?? q).trim();
    if (!query) return;
    setQ(query);
    setAsked(true);
    setLoading(true);
    setError(null);
    setAnswer(null);
    try {
      setAnswer(await answerQuestion({ question: query }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong answering that.");
    } finally {
      setLoading(false);
    }
  }

  const declined = answer?.declined ? (answer.reason ?? "no-grounding") : null;

  return (
    <div>
      <div className="ask-hero">
        <div className="eyebrow">Query and reflection</div>
        <h2>
          Ask your company <em>anything.</em>
        </h2>
      </div>
      <div className="ask-bar">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void ask();
          }}
          placeholder="What changed this week?"
          aria-label="Ask your company anything"
          data-testid="brain-ask-input"
        />
        <button className="go" onClick={() => void ask()} aria-label="Ask" data-testid="brain-ask-submit" type="button">
          <Icon name="arrow" size={18} stroke={2.2} />
        </button>
      </div>

      {!asked ? (
        <div className="suggest">
          {suggestions.map((s) => (
            <button key={s} className="chip" onClick={() => void ask(s)} type="button">
              {s}
            </button>
          ))}
        </div>
      ) : (
        <div className="answer">
          {loading ? (
            <span className="typing" aria-label="thinking">
              <i />
              <i />
              <i />
            </span>
          ) : error ? (
            <div className="ask-error" role="alert" data-testid="brain-ask-error">
              {error}
            </div>
          ) : answer ? (
            <>
              <div className="a-meta">
                <span className="fresh">
                  <span className="dot" />
                  {declined ? "declined" : "grounded"}
                </span>
                {/* D1: freshness-stamp testid for founder-loop parity (the Brain
                    Query is now the canonical ask surface; /ask is retired). */}
                <span data-testid="freshness-stamp">{answer.freshness.label}</span>
              </div>
              {declined ? (
                <p data-testid="answer-declined" data-reason={declined}>
                  {declineText(declined, hasConnectedSources(answer))}
                </p>
              ) : (
                <p data-testid="answer-grounded">{answer.answer}</p>
              )}
              {answer.citations.length > 0 ? (
                <div className="cites">
                  {answer.citations.map((c, i) => (
                    <span className="cite" key={i}>
                      <Icon name="file" size={11} stroke={1.8} />
                      <ViewSourceLink breadcrumb={c.breadcrumb} testId={`brain-cite-${i}`} />
                    </span>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default function BrainPage() {
  const [section, setSection] = useState<"knowledge" | "query">("knowledge");

  return (
    <div className="page wide">
      <div style={{ marginBottom: 18 }}>
        <div className="eyebrow">The durable asset</div>
        <h2
          style={{
            fontFamily: "var(--font-serif)",
            fontWeight: 500,
            fontSize: 30,
            letterSpacing: "-0.02em",
            color: "var(--fg-strong)",
            margin: "8px 0 16px",
          }}
        >
          The brain
        </h2>
        <div className="seg">
          <button
            className={`seg-btn${section === "knowledge" ? " active" : ""}`}
            onClick={() => setSection("knowledge")}
            data-testid="brain-seg-knowledge"
            type="button"
          >
            <Icon name="brain" size={15} stroke={1.9} />
            Knowledge bank
          </button>
          <button
            className={`seg-btn${section === "query" ? " active" : ""}`}
            onClick={() => setSection("query")}
            data-testid="brain-seg-query"
            type="button"
          >
            <Icon name="spark" size={15} stroke={1.9} />
            Query
          </button>
        </div>
      </div>

      {section === "knowledge" ? <KnowledgeBank /> : <QuerySection />}
    </div>
  );
}
