import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";

import { Icon } from "@/components/icons";
import { ApiError } from "@/services/api";
import { createChat, createChatMessage, deleteChat, getChat, listChats } from "@/services/generated/api-client";
import type { ChatDetail, ChatSummary, QueryAnswer } from "@/services/generated/api-types";
import { declineText, hasConnectedSources } from "@/lib/declineText";

type Conversation = {
  id: string;
  title: string;
  stamp: string;
  preview: string;
  turns: ConversationTurn[];
};

type ConversationTurn = {
  question: string;
  answer: QueryAnswer;
};

const SUGGESTIONS = [
  "What changed this week?",
  "What is our refund policy?",
  "What do we know about the board prep?",
];

function makeSummaryConversation(chat: ChatSummary): Conversation {
  return {
    id: chat.id,
    title: chat.title,
    stamp: stampFromDate(chat.updatedAt),
    preview: chat.preview,
    turns: [],
  };
}

function makeDetailConversation(chat: ChatDetail): Conversation {
  if (Array.isArray(chat.turns) && chat.turns.length > 0) {
    return {
      id: chat.id,
      title: chat.title,
      stamp: stampFromDate(chat.updatedAt),
      preview: chat.preview,
      turns: chat.turns.map((turn) => ({ question: turn.question, answer: turn.answer })),
    };
  }

  const turns: ConversationTurn[] = [];
  for (let index = 0; index < chat.messages.length; index += 1) {
    const message = chat.messages[index];
    if (message?.role !== "USER") continue;
    const answer = chat.messages.slice(index + 1).find((candidate) => candidate.role === "ASSISTANT");
    if (!answer?.answerSnapshot) continue;
    turns.push({ question: message.content, answer: answer.answerSnapshot });
  }
  return {
    id: chat.id,
    title: chat.title,
    stamp: stampFromDate(chat.updatedAt),
    preview: chat.preview,
    turns,
  };
}

function stampFromDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function AnswerPanel({ answer }: { answer: QueryAnswer }) {
  const declined = answer.declined ? (answer.reason ?? "no-grounding") : null;

  return (
    <section className="query-answer-card" data-testid={declined ? "answer-declined" : "answer-grounded"}>
      <div className="query-answer-brand">
        <Icon name="spark" size={14} stroke={1.8} />
        ConnectAI
      </div>
      {declined ? (
        <p data-testid={`decline-${declined}`}>{declineText(declined, hasConnectedSources(answer))}</p>
      ) : (
        <p>{answer.answer}</p>
      )}
    </section>
  );
}

type QueryWorkbenchProps = {
  showHistory?: boolean;
  className?: string;
  submitTo?: string;
  showIntro?: boolean;
  inputPlaceholder?: string;
};

export default function QueryWorkbench({
  showHistory = true,
  className = "",
  submitTo,
  showIntro = true,
  inputPlaceholder = "What changed this week?",
}: QueryWorkbenchProps) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLFormElement | null>(null);
  const composerPreviousTopRef = useRef<number | null>(null);
  // Race guards: requestSeq invalidates a stale in-flight completion (the user
  // started a newer intent), and deletedIds prevents a soft-deleted chat from
  // being resurrected by an append that was already in flight when it was
  // deleted. Both are refs (not state): they gate effects, never render.
  const requestSeq = useRef(0);
  const deletedIds = useRef<Set<string>>(new Set());
  // Off-canvas rail focus management (a11y): move focus into the rail on open,
  // restore it to the toggle on close.
  const railToggleRef = useRef<HTMLButtonElement | null>(null);
  const railCloseRef = useRef<HTMLButtonElement | null>(null);
  const railWasOpenRef = useRef(false);

  const activeConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === activeId) ?? null,
    [activeId, conversations],
  );
  const hasSavedChats = conversations.length > 0;

  useEffect(() => {
    if (!showHistory || submitTo) return;
    let cancelled = false;
    void listChats()
      .then((result) => {
        if (!cancelled) setConversations(result.chats.map(makeSummaryConversation));
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : "Could not load chats.");
      });
    return () => {
      cancelled = true;
    };
  }, [showHistory, submitTo]);

  useEffect(() => {
    if (!showIntro) return;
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
    }, pageRef);

    return () => ctx.revert();
  }, [showIntro]);

  useLayoutEffect(() => {
    if (!composerRef.current) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      composerPreviousTopRef.current = null;
      return;
    }

    const previousTop = composerPreviousTopRef.current;
    composerPreviousTopRef.current = null;
    if (previousTop === null) return;

    const nextTop = composerRef.current.getBoundingClientRect().top;
    const delta = previousTop - nextTop;
    if (Math.abs(delta) < 1) return;

    gsap.fromTo(
      composerRef.current,
      { y: delta },
      { y: 0, duration: 0.24, ease: "power3.out", overwrite: "auto" },
    );
  }, [activeId]);

  useEffect(() => {
    if (!activeId) return;
    if (!pageRef.current) return;
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const thread = pageRef.current.querySelector(".query-thread");
    if (!thread) return;
    gsap.fromTo(
      thread,
      { opacity: 0, y: 10, filter: "blur(2px)" },
      { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.22, ease: "power3.out", overwrite: "auto" },
    );
  }, [activeId]);

  useEffect(() => {
    if (railOpen) {
      railCloseRef.current?.focus();
    } else if (railWasOpenRef.current) {
      // Restore focus to the toggle, or fall back to the composer input when the
      // toggle has unmounted (the last chat was deleted, so the rail is gone).
      const fallback = railToggleRef.current ?? composerRef.current?.querySelector("input");
      (fallback as HTMLElement | null | undefined)?.focus();
    }
    railWasOpenRef.current = railOpen;
  }, [railOpen]);

  function captureComposerPosition(): void {
    composerPreviousTopRef.current = composerRef.current?.getBoundingClientRect().top ?? null;
  }

  function startNewChat(): void {
    // Bump the sequence so any in-flight ask/open does not override the blank state.
    requestSeq.current += 1;
    captureComposerPosition();
    setActiveId(null);
    setQuestion("");
    setError(null);
    setRailOpen(false);
  }

  async function ask(text?: string): Promise<void> {
    const promptText = (text ?? question).trim();
    if (!promptText || busy) return;

    if (submitTo) {
      window.location.assign(submitTo);
      return;
    }

    const mySeq = (requestSeq.current += 1);
    setBusy(true);
    setError(null);
    setQuestion(promptText);

    try {
      const result = activeId
        ? await createChatMessage({ id: activeId }, { question: promptText })
        : await createChat({ question: promptText });
      // fe-1: a newer intent (open/new/delete) superseded this request; drop the
      // stale completion so we do not yank the user back to this thread.
      if (requestSeq.current !== mySeq) return;
      // fe-0: the chat was soft-deleted while this append was in flight; do not
      // resurrect it. The persisted message is still recoverable via getChat.
      if (deletedIds.current.has(result.id)) return;
      const next = makeDetailConversation(result);
      captureComposerPosition();
      setConversations((current) => [next, ...current.filter((conversation) => conversation.id !== next.id)]);
      setActiveId(next.id);
      setQuestion("");
    } catch (err) {
      if (requestSeq.current !== mySeq) return;
      setError(err instanceof ApiError ? err.message : "Something went wrong answering that.");
    } finally {
      // Only one ask runs at a time (guarded above), so always clear busy.
      setBusy(false);
    }
  }

  async function openConversation(id: string): Promise<void> {
    const mySeq = (requestSeq.current += 1);
    captureComposerPosition();
    try {
      const detail = await getChat({ id });
      // A newer intent superseded this open; drop the stale result.
      if (requestSeq.current !== mySeq) return;
      const next = makeDetailConversation(detail);
      setConversations((current) => [next, ...current.filter((conversation) => conversation.id !== next.id)]);
      setActiveId(next.id);
      setRailOpen(false);
      setError(null);
    } catch (err) {
      if (requestSeq.current !== mySeq) return;
      setError(err instanceof ApiError ? err.message : "Could not load that chat.");
    }
  }

  async function removeConversation(id: string): Promise<void> {
    // Mark deleted synchronously so any in-flight append to this chat bails
    // (fe-0) and bump the sequence so stale ask/open completions are dropped.
    deletedIds.current.add(id);
    requestSeq.current += 1;
    try {
      await deleteChat({ id });
      captureComposerPosition();
      setConversations((current) => {
        const next = current.filter((conversation) => conversation.id !== id);
        if (next.length === 0) setRailOpen(false);
        return next;
      });
      if (activeId === id) {
        setActiveId(null);
        setQuestion("");
      }
      setError(null);
    } catch (err) {
      // Delete failed: allow a retry by clearing the tombstone guard.
      deletedIds.current.delete(id);
      setError(err instanceof ApiError ? err.message : "Could not delete that chat.");
    }
  }

  return (
    <div
      className={`query-workbench${activeConversation?.turns.length ? " has-thread" : ""}${className ? ` ${className}` : ""}`}
      ref={pageRef}
    >
      <main className="query-stage" aria-label="Query">
        <section className="query-hero">
          {showIntro || showHistory ? (
            <div className="query-hero-top">
              {showIntro ? (
                <div className="query-copy">
                  <h2>
                    <span className="query-reveal-word">Ask</span>{" "}
                    <span className="query-reveal-word">your</span>{" "}
                    <span className="query-reveal-word">company</span>{" "}
                    <span className="query-reveal-word query-special-word">anything.</span>
                  </h2>
                  <p>Ask across connected tools and get a plain-language answer.</p>
                </div>
              ) : (
                <span aria-hidden="true" />
              )}
              {showHistory && hasSavedChats ? (
                <div className="query-top-actions">
                  <button
                    ref={railToggleRef}
                    className="query-history-button"
                    type="button"
                    aria-expanded={railOpen}
                    aria-controls="past-chat-rail"
                    onClick={() => setRailOpen((open) => !open)}
                    data-testid="past-chat-rail-toggle"
                  >
                    <Icon name="clock" size={16} stroke={1.9} />
                    Chats
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {!activeConversation?.turns.length ? (
            <div className="query-empty-brand" data-testid="query-empty-brand">
              <div className="query-empty-mark">
                <Icon name="spark" size={22} stroke={1.8} />
              </div>
              <strong>ConnectAI</strong>
              <span>Ask across connected tools, then keep the conversation here.</span>
            </div>
          ) : null}

          {activeConversation?.turns.length ? (
            <div className="query-thread" key={activeConversation.id}>
              {activeConversation.turns.map((turn, index) => (
                <div className="query-turn" key={`${activeConversation.id}-${index}`}>
                  <div className="query-user-turn" data-testid={`turn-question-${index}`}>
                    <p>{turn.question}</p>
                  </div>
                  <AnswerPanel answer={turn.answer} />
                </div>
              ))}
            </div>
          ) : null}

          <div className="query-compact-brand" aria-hidden={!activeConversation?.turns.length}>
            <Icon name="spark" size={15} stroke={1.8} />
            <span>ConnectAI</span>
          </div>

          <form
            className="query-composer"
            ref={composerRef}
            onSubmit={(event) => {
              event.preventDefault();
              void ask();
            }}
          >
            <Icon name="search" size={18} stroke={1.9} />
            <input
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder={inputPlaceholder}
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
      </main>

      {showHistory && hasSavedChats ? (
        <>
          <aside
            className={`past-chat-rail${railOpen ? " open" : ""}`}
            id="past-chat-rail"
            aria-hidden={!railOpen}
            data-testid="past-chat-rail"
            onKeyDown={(event) => {
              if (event.key === "Escape") setRailOpen(false);
            }}
          >
            {railOpen ? (
              <>
                <div className="past-chat-rail-head">
                  <div>
                    <strong>Chats</strong>
                    <span>{conversations.length} saved queries</span>
                  </div>
                  <div className="past-chat-rail-controls">
                    <button
                      type="button"
                      onClick={startNewChat}
                      aria-label="New chat"
                      data-testid="new-chat-button"
                    >
                      <Icon name="edit" size={16} stroke={1.9} />
                    </button>
                    <button
                      ref={railCloseRef}
                      type="button"
                      onClick={() => setRailOpen(false)}
                      aria-label="Close past chats"
                    >
                      <Icon name="x" size={16} stroke={1.9} />
                    </button>
                  </div>
                </div>
                <div className="past-chat-list">
                  {conversations.map((conversation) => (
                    <div
                      className={conversation.id === activeId ? "active" : ""}
                      key={conversation.id}
                    >
                      <button
                        type="button"
                        aria-label={`Open ${conversation.title}`}
                        onClick={() => void openConversation(conversation.id)}
                      >
                        <span>
                          <Icon name="clock" size={14} stroke={1.8} />
                          {conversation.stamp}
                        </span>
                        <strong>{conversation.title}</strong>
                        <small>{conversation.preview}</small>
                      </button>
                      <button
                        className="past-chat-delete"
                        type="button"
                        aria-label={`Delete ${conversation.title}`}
                        onClick={() => void removeConversation(conversation.id)}
                      >
                        <Icon name="x" size={14} stroke={1.9} />
                      </button>
                    </div>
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
        </>
      ) : null}
    </div>
  );
}
