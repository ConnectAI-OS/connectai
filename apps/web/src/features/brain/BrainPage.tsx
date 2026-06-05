/**
 * BrainPage: the query-first Brain surface.
 *
 * The durable knowledge-bank view is intentionally absent here. The page keeps
 * the live POST /query path, shows query as the primary workbench, and moves
 * past chats into a rail that opens only from the history button.
 *
 * PRIVACY: rendered citations stay derived statements and breadcrumb links.
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";

import { Icon } from "@/components/icons";
import ViewSourceLink from "@/components/ViewSourceLink";
import { ApiError } from "@/services/api";
import { answerQuestion } from "@/services/generated/api-client";
import type { QueryAnswer } from "@/services/generated/api-types";
import { declineText, hasConnectedSources } from "@/lib/declineText";

type Conversation = {
  id: string;
  title: string;
  stamp: string;
  preview: string;
  question?: string;
  answer?: QueryAnswer;
};

const SUGGESTIONS = [
  "What changed this week?",
  "What is our refund policy?",
  "What do we know about the board prep?",
];

const STARTER_CHATS: Conversation[] = [
  {
    id: "weekly-change",
    title: "Weekly change review",
    stamp: "Today",
    preview: "New sales activity, stale Slack source, and one policy gap.",
  },
  {
    id: "refund-policy",
    title: "Refund policy",
    stamp: "Yesterday",
    preview: "Approved policy context from customer support notes.",
  },
  {
    id: "board-prep",
    title: "Board prep",
    stamp: "Mon",
    preview: "Open investor thread, calendar context, and recent pipeline facts.",
  },
];

const EVIDENCE_CARDS = [
  {
    title: "Freshness",
    body: "Every answer shows the sync window before it asks you to trust the result.",
    tone: "accent",
  },
  {
    title: "Coverage",
    body: "ConnectAI says when the brain is still backfilling instead of pretending the record is complete.",
    tone: "slate",
  },
  {
    title: "Sources",
    body: "Citations stay one click away from the source breadcrumb and the derived statement.",
    tone: "gold",
  },
  {
    title: "Governance",
    body: "Suggested actions remain proposals. You decide what changes outside the product.",
    tone: "clay",
  },
];

function makeConversation(question: string, answer: QueryAnswer): Conversation {
  return {
    id: `${Date.now()}`,
    title: question.length > 42 ? `${question.slice(0, 39)}...` : question,
    stamp: "Now",
    preview: answer.declined ? "ConnectAI declined without enough grounding." : answer.answer,
    question,
    answer,
  };
}

function AnswerPanel({ answer }: { answer: QueryAnswer }) {
  const declined = answer.declined ? (answer.reason ?? "no-grounding") : null;

  return (
    <section className="query-answer-card" data-testid={declined ? "answer-declined" : "answer-grounded"}>
      <div className="query-answer-meta">
        <span className={`fresh${declined ? " declined" : ""}`}>
          <span className="dot" />
          {declined ? "declined" : "grounded"}
        </span>
        <span>{answer.freshness.label}</span>
        <span>{answer.coverage.backfilling ? "coverage backfilling" : "coverage ready"}</span>
      </div>

      {declined ? (
        <p data-testid={`decline-${declined}`}>{declineText(declined, hasConnectedSources(answer))}</p>
      ) : (
        <p>{answer.answer}</p>
      )}

      {answer.citations.length > 0 ? (
        <div className="query-citation-grid" data-testid="answer-citations">
          {answer.citations.map((citation, index) => (
            <article className="query-citation" key={index} data-testid={`citation-${index}`}>
              <div>
                <Icon name="file" size={14} stroke={1.8} />
                <strong>{citation.statement}</strong>
              </div>
              <ViewSourceLink breadcrumb={citation.breadcrumb} testId={`citation-source-${index}`} />
            </article>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export default function BrainPage() {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>(STARTER_CHATS);
  const [activeId, setActiveId] = useState<string | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);

  const activeConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === activeId) ?? null,
    [activeId, conversations],
  );

  useEffect(() => {
    if (!pageRef.current) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const ctx = gsap.context(() => {
      gsap.fromTo(
        ".query-reveal-word",
        { opacity: 0.22, y: 8 },
        { opacity: 1, y: 0, stagger: 0.045, duration: 0.48, ease: "power3.out" },
      );
      gsap.fromTo(
        ".query-evidence-card",
        { opacity: 0.7, scale: 0.96, y: 10 },
        { opacity: 1, scale: 1, y: 0, stagger: 0.06, duration: 0.52, ease: "power3.out", delay: 0.12 },
      );
    }, pageRef);

    return () => ctx.revert();
  }, []);

  async function ask(text?: string): Promise<void> {
    const trimmed = (text ?? question).trim();
    if (!trimmed || busy) return;

    setBusy(true);
    setError(null);
    setQuestion(trimmed);

    try {
      const result = await answerQuestion({ question: trimmed });
      const next = makeConversation(trimmed, result);
      setConversations((current) => [next, ...current]);
      setActiveId(next.id);
      setQuestion("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong answering that.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="query-workbench" ref={pageRef}>
      <header className="query-nav">
        <div className="query-nav-copy">
          <span className="query-nav-mark" aria-hidden="true" />
          <div>
            <strong>Brain query</strong>
            <span>Grounded answers from the company brain</span>
          </div>
        </div>
        <button
          className="query-history-button"
          type="button"
          aria-expanded={railOpen}
          aria-controls="past-chat-rail"
          onClick={() => setRailOpen((open) => !open)}
          data-testid="past-chat-rail-toggle"
        >
          <Icon name="clock" size={16} stroke={1.9} />
          Past chats
        </button>
      </header>

      <main className="query-stage" aria-label="Brain query">
        <section className="query-hero">
          <div className="query-copy">
            <h2>
              <span className="query-reveal-word">Ask</span>{" "}
              <span className="query-reveal-word">your</span>{" "}
              <span className="query-reveal-word">company</span>{" "}
              <span className="query-reveal-word">anything.</span>
            </h2>
            <p>
              Query the brain across connected tools, with freshness, coverage, and source breadcrumbs visible before
              you act on an answer.
            </p>
          </div>

          <form
            className="query-composer"
            onSubmit={(event) => {
              event.preventDefault();
              void ask();
            }}
          >
            <Icon name="search" size={18} stroke={1.9} />
            <input
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="What changed this week?"
              aria-label="Ask your company anything"
              disabled={busy}
              data-testid="brain-ask-input"
            />
            <button
              className="query-submit"
              type="submit"
              disabled={busy || question.trim().length === 0}
              aria-label="Ask"
              data-testid="brain-ask-submit"
            >
              {busy ? (
                <span className="typing" aria-label="thinking">
                  <i />
                  <i />
                  <i />
                </span>
              ) : (
                <Icon name="arrow" size={18} stroke={2.2} />
              )}
            </button>
          </form>

          <div className="query-suggestions" aria-label="Suggested questions">
            {SUGGESTIONS.map((suggestion) => (
              <button key={suggestion} type="button" onClick={() => void ask(suggestion)} disabled={busy}>
                {suggestion}
              </button>
            ))}
          </div>
        </section>

        {error ? (
          <div className="query-error" role="alert" data-testid="brain-ask-error">
            {error}
          </div>
        ) : null}

        {activeConversation?.answer ? (
          <div className="query-thread">
            <div className="query-user-turn" data-testid="turn-question-0">
              {activeConversation.question}
            </div>
            <AnswerPanel answer={activeConversation.answer} />
          </div>
        ) : (
          <section className="query-evidence-bento" aria-label="Answer safeguards">
            {EVIDENCE_CARDS.map((card) => (
              <article className={`query-evidence-card ${card.tone}`} key={card.title}>
                <strong>{card.title}</strong>
                <p>{card.body}</p>
              </article>
            ))}
          </section>
        )}
      </main>

      <aside
        className={`past-chat-rail${railOpen ? " open" : ""}`}
        id="past-chat-rail"
        aria-hidden={!railOpen}
        data-testid="past-chat-rail"
      >
        {railOpen ? (
          <>
            <div className="past-chat-rail-head">
              <div>
                <strong>Past chats</strong>
                <span>{conversations.length} saved queries</span>
              </div>
              <button type="button" onClick={() => setRailOpen(false)} aria-label="Close past chats">
                <Icon name="x" size={16} stroke={1.9} />
              </button>
            </div>
            <div className="past-chat-list">
              {conversations.map((conversation) => (
                <button
                  className={conversation.id === activeId ? "active" : ""}
                  key={conversation.id}
                  type="button"
                  onClick={() => {
                    setActiveId(conversation.id);
                    setRailOpen(false);
                  }}
                >
                  <span>
                    <Icon name="clock" size={14} stroke={1.8} />
                    {conversation.stamp}
                  </span>
                  <strong>{conversation.title}</strong>
                  <small>{conversation.preview}</small>
                </button>
              ))}
            </div>
          </>
        ) : null}
      </aside>
      {railOpen ? (
        <button
          className="past-chat-scrim"
          type="button"
          aria-label="Close past chats"
          onClick={() => setRailOpen(false)}
        />
      ) : null}
    </div>
  );
}
