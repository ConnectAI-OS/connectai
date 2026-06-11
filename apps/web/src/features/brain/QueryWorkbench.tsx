import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import gsap from "gsap";
import { Link } from "react-router-dom";

import connectaiMark from "@/assets/connectai-mark.svg";
import connectaiMarkPaper from "@/assets/connectai-mark-paper.svg";
import { Icon } from "@/components/icons";
import AnswerCaveat from "@/components/AnswerCaveat";
import DrillDownChips from "@/components/DrillDownChips";
import ClarifyChips, { type ClarifyOption } from "@/components/ClarifyChips";
import { ApiError } from "@/services/api";
import { createChat, createChatMessage, deleteChat, getChat, listChats } from "@/services/generated/api-client";
import type { ChatDetail, ChatSummary, QueryAnswer } from "@/services/generated/api-types";
import { declineText, declineAction, hasConnectedSources } from "@/lib/declineText";
import {
  ACTIVE_CHAT_CHANGED_EVENT,
  clearStoredActiveChatId,
  clearStoredPendingChat,
  NEW_CHAT_EVENT,
  readStoredActiveChatId,
  readStoredPendingChat,
  storeActiveChatId,
  storePendingChat,
} from "./activeChat";

type Conversation = {
  id: string;
  title: string;
  stamp: string;
  preview: string;
  turns: ConversationTurn[];
};

type ConversationTurn = {
  id: string;
  question: string;
  answer: QueryAnswer;
};

type OptimisticTurn = {
  id: string;
  question: string;
  pending: boolean;
};

const SUGGESTIONS = [
  "What changed this week?",
  "What is our refund policy?",
  "What do we know about the board prep?",
];

function titleFromQuestion(question: string): string {
  const compact = question.replace(/\s+/g, " ").trim();
  if (compact.length <= 64) return compact;
  return `${compact.slice(0, 61)}...`;
}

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
      turns: chat.turns.map((turn) => ({ id: turn.id, question: turn.question, answer: turn.answer })),
    };
  }

  const turns: ConversationTurn[] = [];
  for (let index = 0; index < chat.messages.length; index += 1) {
    const message = chat.messages[index];
    if (message?.role !== "USER") continue;
    const answer = chat.messages.slice(index + 1).find((candidate) => candidate.role === "ASSISTANT");
    if (!answer?.answerSnapshot) continue;
    turns.push({ id: message.turnId ?? message.id, question: message.content, answer: answer.answerSnapshot });
  }
  return {
    id: chat.id,
    title: chat.title,
    stamp: stampFromDate(chat.updatedAt),
    preview: chat.preview,
    turns,
  };
}

function turnSignature(turn: ConversationTurn): string {
  return `${turn.question}\u0000${turn.answer.answer}`;
}

function mergeConversationTurns(previous: Conversation | null, next: Conversation): Conversation {
  if (!previous || previous.id !== next.id) return next;

  const merged = [...previous.turns];
  const seenSignatures = new Set(merged.map(turnSignature));

  for (const turn of next.turns) {
    if (seenSignatures.has(turnSignature(turn))) continue;
    merged.push(turn);
    seenSignatures.add(turnSignature(turn));
  }

  if (next.turns.length >= previous.turns.length) {
    return { ...next, turns: merged.length === next.turns.length ? next.turns : merged };
  }

  return { ...next, turns: merged };
}

function stampFromDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// Exported as a test seam (the /brain answer surface) so the S3b caveat wiring is covered symmetrically
// with the /ask AnswerView, mirroring the S0 renderer convergence.
export function AnswerPanel({
  answer,
  onClarifyOption,
  onDeepen,
}: {
  answer: QueryAnswer;
  onClarifyOption?: (option: ClarifyOption) => void;
  // S4: re-query scoped to a provider ("search deeper in X"). Only the last turn wires it.
  onDeepen?: (provider: string) => void;
}) {
  const declined = answer.declined ? (answer.reason ?? "no-grounding") : null;
  const declinedAction = declined ? declineAction(declined) : null;
  // S3b: a stable id so a best-effort answer's paragraph references the caveat banner via aria-describedby.
  const caveatId = useId();

  // S4: a clarify is the loop asking one bounded question. Render the question + option chips, not a
  // grounded-answer paragraph; clicking a chip resumes by submitting its label.
  if (!declined && answer.clarifying) {
    return (
      <section className="query-answer-card" data-testid="answer-clarify-card">
        <ClarifyChips answer={answer} onOption={onClarifyOption} />
      </section>
    );
  }

  return (
    <section className="query-answer-text" data-testid={declined ? "answer-declined" : "answer-grounded"}>
      {declined ? (
        <p data-testid={`decline-${declined}`}>
          {declineText(declined, hasConnectedSources(answer))}
          {declinedAction ? (
            <>
              {" "}
              <Link to={declinedAction.to} data-testid="decline-action">
                {declinedAction.label}
              </Link>
            </>
          ) : null}
        </p>
      ) : (
        <>
          {/* S3b (D1): the caveat banner renders BEFORE the answer paragraph (announced first); the
              paragraph references it via aria-describedby. */}
          {answer.caveat ? <AnswerCaveat caveat={answer.caveat} id={caveatId} /> : null}
          <p {...(answer.caveat ? { "aria-describedby": caveatId } : {})}>{renderAnswerText(answer.answer)}</p>
        </>
      )}
      {/* S4: a thin pass (best-effort answer OR no-grounding decline with connected sources) offers
          per-provider drill-down. */}
      {onDeepen && answer.drillDown ? <DrillDownChips drillDown={answer.drillDown} onDeepen={onDeepen} /> : null}
    </section>
  );
}

function AssistantTurn({ children }: { children: ReactNode }) {
  return (
    <div className="query-assistant-turn">
      <div className="query-assistant-avatar" aria-hidden="true">
        <img src={connectaiMark} alt="" />
      </div>
      {children}
    </div>
  );
}

function renderAnswerText(text: string) {
  const setupUrl = /^(.*?)(?:\s+at\s+)(https?:\/\/\S+\/connections)\.(.*)$/i.exec(text);
  if (setupUrl) {
    return (
      <>
        {setupUrl[1]}{" "}
        <Link to="/connections">here</Link>
        .{setupUrl[3]}
      </>
    );
  }

  return text;
}

function PendingAnswerPanel() {
  return (
    <section className="query-answer-stream" data-testid="answer-pending" aria-live="polite">
      <span className="query-answer-stream-row">
        <span className="query-pending-text">Searching the brain</span>
        <span className="typing" aria-label="generating response">
          <i />
          <i />
          <i />
        </span>
      </span>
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
  const [activeTransition, setActiveTransition] = useState(0);
  const [threadEntrance, setThreadEntrance] = useState(0);
  const [pendingTurns, setPendingTurns] = useState<OptimisticTurn[]>(() => {
    const pending = readStoredPendingChat();
    return pending ? [{ id: "pending-restored", question: pending.question, pending: true }] : [];
  });
  const [restoringActiveChat, setRestoringActiveChat] = useState(() => Boolean(readStoredActiveChatId()));
  const pageRef = useRef<HTMLDivElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLFormElement | null>(null);
  const composerPreviousTopRef = useRef<number | null>(null);
  // Race guards: requestSeq invalidates a stale in-flight completion (the user
  // started a newer intent), and deletedIds prevents a soft-deleted chat from
  // being resurrected by an append that was already in flight when it was
  // deleted. Both are refs (not state): they gate effects, never render.
  const requestSeq = useRef(0);
  const deletedIds = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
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
  const renderTurns = useMemo(
    () => [...(activeConversation?.turns ?? []), ...pendingTurns],
    [activeConversation, pendingTurns],
  );
  const hasThread = renderTurns.length > 0;
  const hasThreadLayout = hasThread || restoringActiveChat;

  // S4 a11y: when a FRESH clarify turn arrives (its id is new), move focus to its first option chip, so
  // a screen reader announces the bounded question and the owner can answer by keyboard. Keyed on the
  // clarify turn id, so it fires once per clarify, not on every render.
  const lastTurn = renderTurns[renderTurns.length - 1];
  const lastClarifyTurnId =
    lastTurn && "answer" in lastTurn && lastTurn.answer.clarifying ? lastTurn.id : null;
  useEffect(() => {
    if (!lastClarifyTurnId) return;
    const chips = threadRef.current?.querySelectorAll<HTMLElement>('[data-testid="clarify-option-0"]');
    const chip = chips?.[chips.length - 1];
    if (chip && document.activeElement !== chip) chip.focus();
  }, [lastClarifyTurnId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const restoreStoredActiveChat = useCallback(
    async (options: { listedIds?: Set<string>; animateThread?: boolean } = {}) => {
      const storedId = readStoredActiveChatId();
      if (!storedId) {
        setRestoringActiveChat(false);
        return false;
      }

      if (options.listedIds && !options.listedIds.has(storedId)) {
        if (readStoredPendingChat()) {
          setRestoringActiveChat(false);
          return false;
        }
        clearStoredActiveChatId();
        setRestoringActiveChat(false);
        return false;
      }

      try {
        const detail = await getChat({ id: storedId });
        const next = makeDetailConversation(detail);
        const pending = readStoredPendingChat();
        if (next.turns.length > 0) {
          clearStoredPendingChat();
          setPendingTurns([]);
        } else if (pending) {
          setPendingTurns([{ id: "pending-restored", question: pending.question, pending: true }]);
        }
        setConversations((current) => [next, ...current.filter((conversation) => conversation.id !== next.id)]);
        setActiveId(next.id);
        setActiveTransition((current) => current + 1);
        if (options.animateThread ?? false) {
          setThreadEntrance((current) => current + 1);
        }
        setError(null);
        return true;
      } catch {
        if (!readStoredPendingChat()) {
          clearStoredActiveChatId();
        }
        return false;
      } finally {
        setRestoringActiveChat(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!showHistory || submitTo) return;
    let cancelled = false;
    void listChats()
      .then(async (result) => {
        if (cancelled) return;
        const summaries = result.chats.map(makeSummaryConversation);
        setConversations(summaries);
        const storedId = readStoredActiveChatId();
        if (!storedId) {
          const pending = readStoredPendingChat();
          const pendingChat = pending
            ? result.chats.find((chat) => chat.title === titleFromQuestion(pending.question))
            : null;
          if (pending && pendingChat) {
            storeActiveChatId(pendingChat.id, { notify: false });
            setActiveId(pendingChat.id);
            setPendingTurns([{ id: "pending-restored", question: pending.question, pending: true }]);
            setRestoringActiveChat(false);
            if (pendingChat.preview) {
              void restoreStoredActiveChat({ animateThread: false });
            }
            return;
          }
          setRestoringActiveChat(false);
          return;
        }
        const restored = await restoreStoredActiveChat({
          listedIds: new Set(result.chats.map((chat) => chat.id)),
        });
        if (cancelled || restored) return;
        if (readStoredPendingChat()) {
          setPendingTurns((current) => (
            current.length > 0 ? current : [{ id: "pending-restored", question: readStoredPendingChat()?.question ?? "", pending: true }]
          ));
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setRestoringActiveChat(false);
        setError(err instanceof ApiError ? err.message : "Could not load chats.");
      });
    return () => {
      cancelled = true;
    };
  }, [restoreStoredActiveChat, showHistory, submitTo]);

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
  }, [activeId, activeTransition]);

  useLayoutEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    thread.scrollTop = thread.scrollHeight;
  }, [renderTurns.length]);

  useEffect(() => {
    if (!hasThread) return;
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
  }, [hasThread, threadEntrance]);

  useEffect(() => {
    if (railOpen) {
      railCloseRef.current?.focus();
    } else if (railWasOpenRef.current) {
      // On rail close, land focus deterministically (never orphan to document.body when railClose
      // unmounts). S4: if the revealed chat ends on a clarify, hand focus to its first chip (the owner
      // should answer it); otherwise restore the toggle, falling back to the composer input when the
      // toggle has unmounted (the last chat was deleted, so the rail is gone). Self-contained so it does
      // not depend on the separate clarify-focus effect having fired this commit.
      if (lastClarifyTurnId) {
        const chips = threadRef.current?.querySelectorAll<HTMLElement>('[data-testid="clarify-option-0"]');
        chips?.[chips.length - 1]?.focus();
      } else {
        const fallback = railToggleRef.current ?? composerRef.current?.querySelector("input");
        (fallback as HTMLElement | null | undefined)?.focus();
      }
    }
    railWasOpenRef.current = railOpen;
  }, [railOpen, lastClarifyTurnId]);

  useEffect(() => {
    const handleNewChat = () => startNewChat();
    window.addEventListener(NEW_CHAT_EVENT, handleNewChat);
    return () => window.removeEventListener(NEW_CHAT_EVENT, handleNewChat);
  });

  useEffect(() => {
    const handleActiveChatChanged = () => {
      void restoreStoredActiveChat({ animateThread: false });
    };
    window.addEventListener(ACTIVE_CHAT_CHANGED_EVENT, handleActiveChatChanged);
    return () => window.removeEventListener(ACTIVE_CHAT_CHANGED_EVENT, handleActiveChatChanged);
  }, [restoreStoredActiveChat]);

  useEffect(() => {
    if (!activeId || !pendingTurns.some((turn) => turn.pending)) return;

    let cancelled = false;
    const refreshPendingChat = async () => {
      try {
        const detail = await getChat({ id: activeId });
        if (cancelled) return;
        const next = makeDetailConversation(detail);
        if (next.turns.length === 0) return;
        const completedPendingQuestions = new Set(
          pendingTurns
            .filter((pendingTurn) => pendingTurn.pending)
            .filter((pendingTurn) => next.turns.some((turn) => turn.question === pendingTurn.question))
            .map((pendingTurn) => pendingTurn.question),
        );
        if (completedPendingQuestions.size === 0) return;
        const merged = mergeConversationTurns(activeConversation, next);
        setPendingTurns((current) => {
          const remaining = current.filter((turn) => !completedPendingQuestions.has(turn.question));
          if (remaining.length === 0) clearStoredPendingChat();
          return remaining;
        });
        setConversations((current) => [merged, ...current.filter((conversation) => conversation.id !== merged.id)]);
        setActiveId(next.id);
        setActiveTransition((current) => current + 1);
      } catch {
        // Keep the pending turn visible; the normal request/error paths own user-facing errors.
      }
    };

    const interval = window.setInterval(() => {
      void refreshPendingChat();
    }, 2500);
    void refreshPendingChat();

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [activeConversation, activeId, pendingTurns]);

  function captureComposerPosition(): void {
    composerPreviousTopRef.current = composerRef.current?.getBoundingClientRect().top ?? null;
  }

  function commitActiveConversation(id: string, options: { animateThread?: boolean } = {}): void {
    storeActiveChatId(id, { notify: !mountedRef.current });
    setActiveId(id);
    setActiveTransition((current) => current + 1);
    if (options.animateThread ?? true) {
      setThreadEntrance((current) => current + 1);
    }
  }

  function startNewChat(): void {
    // Bump the sequence so any in-flight ask/open does not override the blank state.
    requestSeq.current += 1;
    captureComposerPosition();
    clearStoredActiveChatId();
    setActiveId(null);
    setRestoringActiveChat(false);
    setPendingTurns([]);
    setQuestion("");
    setError(null);
    setRailOpen(false);
  }

  // S4: `sourceTypes` scopes a drill-down re-query to one provider ("search deeper in X").
  async function ask(text?: string, sourceTypes?: string[]): Promise<void> {
    const promptText = (text ?? question).trim();
    if (!promptText || busy) return;

    if (submitTo) {
      window.location.assign(submitTo);
      return;
    }

    const mySeq = (requestSeq.current += 1);
    const shouldAnimateThreadEntrance = !hasThread;
    captureComposerPosition();
    setBusy(true);
    setError(null);
    if (!activeId) {
      storePendingChat(promptText);
    }
    const pendingId = `pending-${mySeq}`;
    setPendingTurns((current) => [...current, { id: pendingId, question: promptText, pending: true }]);
    setQuestion("");
    setActiveTransition((current) => current + 1);
    if (shouldAnimateThreadEntrance) {
      setThreadEntrance((current) => current + 1);
    }

    try {
      const scope = sourceTypes && sourceTypes.length > 0 ? { sourceTypes } : {};
      const result = activeId
        ? await createChatMessage({ id: activeId }, { question: promptText, ...scope })
        : await createChat({ question: promptText, ...scope });
      // fe-1: a newer intent (open/new/delete) superseded this request; drop the
      // stale completion so we do not yank the user back to this thread.
      if (requestSeq.current !== mySeq) return;
      // fe-0: the chat was soft-deleted while this append was in flight; do not
      // resurrect it. The persisted message is still recoverable via getChat.
      if (deletedIds.current.has(result.id)) return;
      if (!mountedRef.current) {
        storeActiveChatId(result.id);
        return;
      }
      const next = makeDetailConversation(result);
      const previous = activeConversation;
      const merged = mergeConversationTurns(previous, next);
      captureComposerPosition();
      clearStoredPendingChat();
      setPendingTurns((current) => current.filter((turn) => turn.id !== pendingId));
      setConversations((current) => [merged, ...current.filter((conversation) => conversation.id !== merged.id)]);
      commitActiveConversation(merged.id, { animateThread: false });
    } catch (err) {
      if (requestSeq.current !== mySeq) return;
      setPendingTurns((current) => (
        current.map((turn) => (turn.id === pendingId ? { ...turn, pending: false } : turn))
      ));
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
      setPendingTurns([]);
      setConversations((current) => [next, ...current.filter((conversation) => conversation.id !== next.id)]);
      commitActiveConversation(next.id);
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
        clearStoredActiveChatId();
        setActiveId(null);
        setPendingTurns([]);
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
      className={`query-workbench${hasThreadLayout ? " has-thread" : ""}${className ? ` ${className}` : ""}`}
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
                  <p>Grounded answers show coverage, freshness, and citations.</p>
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
                    History
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {!hasThreadLayout ? (
            <div className="query-empty-brand" data-testid="query-empty-brand">
              <div className="query-logo-lockup" aria-label="ConnectAI">
                <img src={connectaiMarkPaper} alt="" />
                <span>
                  Connect<b>AI</b>
                </span>
              </div>
            </div>
          ) : null}

          {hasThread ? (
            <div className="query-thread" ref={threadRef}>
              {renderTurns.map((turn, index) => (
                <div
                  className={`query-turn${"answer" in turn ? "" : " is-pending"}`}
                  key={turn.id}
                >
                  <div className="query-user-turn" data-testid={`turn-question-${index}`}>
                    <p>{turn.question}</p>
                  </div>
                  {"answer" in turn ? (
                    <AssistantTurn>
                      {/* S4: only the LAST turn's clarify is interactive (the one the resume is waiting on);
                         a past, already-answered clarify in scrollback renders display-only (no onOption),
                         so clicking its chip cannot submit a spurious turn. */}
                      <AnswerPanel
                        answer={turn.answer}
                        onClarifyOption={index === renderTurns.length - 1 ? (opt) => void ask(opt.label) : undefined}
                        // S4: only the LAST turn's drill-down re-queries (the same question, scoped to the provider).
                        onDeepen={index === renderTurns.length - 1 ? (provider) => void ask(turn.question, [provider]) : undefined}
                      />
                    </AssistantTurn>
                  ) : turn.pending ? (
                    <AssistantTurn>
                      <PendingAnswerPanel />
                    </AssistantTurn>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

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
                    <strong>Conversation history</strong>
                    <span>{conversations.length} saved conversations</span>
                  </div>
                  <div className="past-chat-rail-controls">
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
                  <button
                    className="past-chat-new"
                    type="button"
                    onClick={startNewChat}
                    data-testid="new-chat-button"
                  >
                    <Icon name="edit" size={16} stroke={1.9} />
                    <span>New chat</span>
                  </button>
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
