/**
 * AskPage (S8, TASK-11; REQ-U4/E5, AC-5) rebuilt to the REFINED query surface
 * (CON-104c / CON-104). It renders the same shared `.query-*` design-system layer
 * apps/web's QueryWorkbench uses (promoted into @connectai/ui by CON-104b): the
 * frosted-glass composer (backdrop blur + gradient overlay + accent submit), the
 * suggestion chips, and a conversation thread of user / assistant bubbles. The query
 * BEHAVIOR is unchanged: a query bar + a transcript of question -> answer turns. On
 * submit it calls answerQuestion({ question }) (POST /query) and renders the routed
 * answer through @connectai/ui AnswerView (grounded answer + citations + freshness +
 * coverage, OR the typed `declined` / `clarifying` texture).
 *
 * SHARED LAYER, LOCAL SHELL: apps/web's QueryWorkbench is a full-viewport surface
 * (sidebar + 100vh stage + a position:fixed composer driven by shell CSS vars). The
 * console hosts Ask inside its scrolling MUI <main>, so we render the shared LEAF
 * classes (.query-composer / .query-suggestions / .query-thread / .query-turn) in
 * normal document flow under a small console-local `.ask-workbench` wrapper, rather
 * than the full-height .query-workbench grid. We also keep the console's single-shot
 * query model (no chat persistence / history rail): the self-host API has no chat
 * store, so the history machinery does not apply here.
 *
 * THE DECLINE / ERROR SPLIT (do NOT conflate): a `declined` answer is a TYPED
 * outcome the router returns in the 200 body; AnswerView renders it as a
 * first-class texture (never a toast). An ApiError (4xx/5xx, e.g. inference
 * unavailable) is thrown by the client and surfaced as a Snackbar toast (REQ-W4:
 * the API names the configured provider and never falls back to ConnectAI's
 * hosted inference; the console just surfaces the message).
 *
 * PROVIDER INDICATOR (REQ-E5, C-6, AC-5): a chip from GET /config inferenceMode
 * stating the answer ran on the operator's OWN inference (local Ollama or their BYO
 * hosted endpoint). The query physically runs on the operator's inference: the S3
 * guard fail-closes any ConnectAI-gateway path server-side; this console adds NO
 * inference path of its own, so the chip is an honest surface, not a claim.
 *
 * RACE DISCIPLINE (S7 review): a busy guard blocks concurrent submits; a mountedRef
 * guards the async setState so a turn that resolves after unmount is a no-op; an
 * AbortController cancels the in-flight query on unmount (an aborted reject is a no-op,
 * not an error toast), for parity with the Connections list fetch.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import gsap from "gsap";
import Snackbar from "@mui/material/Snackbar";
import Alert from "@mui/material/Alert";

import { AnswerView } from "@connectai/ui";

import { ApiError } from "@/services/api";
import { answerQuestion } from "@/services/generated/api-client";
import type { QueryAnswer } from "@/services/generated/api-types";
import { useRuntimeConfig, type ConsoleInferenceMode } from "@/context/RuntimeConfigContext";

type InferenceMode = ConsoleInferenceMode;

interface Turn {
  question: string;
  answer: QueryAnswer | null; // null while in flight
}

const SUGGESTIONS = [
  "What changed this week?",
  "What is our refund policy?",
  "What do we know about the board prep?",
];

// The provider indicator copy per inference mode. The self-host contract is
// endpoint-first: local = the configured endpoint is a host-local Ollama /v1,
// byo = the configured endpoint is the operator's own OpenAI-compatible service.
// "hosted" should never occur on a self-host console (the S3 guard forbids the
// ConnectAI gateway); if /config somehow reports it, we name the misconfiguration
// rather than implying our inference ran.
const PROVIDER_INDICATOR: Record<InferenceMode, string> = {
  local: "answered by: your configured endpoint (local Ollama /v1)",
  byo: "answered by: your configured endpoint (BYO)",
  hosted: "inference misconfigured: self-host must use your own provider",
  unknown: "configured endpoint unknown: runtime config unavailable",
};

// True when the environment has no usable matchMedia (jsdom / SSR) OR the operator
// asked to reduce motion. We treat "no matchMedia" as reduce-motion so the GSAP
// entrance never runs in tests and degrades gracefully where the API is absent.
function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function SearchGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="1.9" />
      <path d="m20 20-3.2-3.2" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

function ArrowGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M5 12h13" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path d="m12 5 7 7-7 7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// A small geometric ConnectAI-evoking mark for the assistant avatar (the console has
// no bundled brand asset; an inline glyph keeps the bubble self-contained).
function AssistantMark() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="9" cy="12" r="5.4" stroke="var(--accent)" strokeWidth="1.8" />
      <circle cx="15.5" cy="12" r="5.4" stroke="var(--accent)" strokeWidth="1.8" opacity="0.55" />
    </svg>
  );
}

function ProviderIndicator({ mode }: { mode: InferenceMode }) {
  const isMisconfig = mode === "hosted" || mode === "unknown";
  return (
    <span
      className="ask-provider-chip"
      data-testid="provider-indicator"
      data-variant={isMisconfig ? "warn" : "ok"}
    >
      {PROVIDER_INDICATOR[mode]}
    </span>
  );
}

// The pending-answer bubble: the shared `.query-answer-stream` texture with the
// typing dots, so an in-flight turn reads as the assistant "Searching the brain"
// rather than an empty card (perceived-performance lens).
function PendingAnswer() {
  return (
    <section className="query-answer-stream" data-testid="ask-pending" aria-live="polite">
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

export default function AskPage() {
  const { inferenceMode } = useRuntimeConfig();
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [threadEntrance, setThreadEntrance] = useState(0);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Cancel any in-flight query on unmount; the aborted reject is treated as a
      // no-op below (parity with the Connections list fetch).
      abortRef.current?.abort();
    };
  }, []);

  const hasThread = turns.length > 0;

  // Entrance: stagger the hero headline words in once on mount (the shared
  // `.query-reveal-word` motion from apps/web), guarded by reduced-motion.
  useEffect(() => {
    if (prefersReducedMotion() || !pageRef.current) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        ".query-reveal-word",
        { opacity: 0.22, y: 8 },
        { opacity: 1, y: 0, stagger: 0.045, duration: 0.48, ease: "power3.out" },
      );
    }, pageRef);
    return () => ctx.revert();
  }, []);

  // Entrance: blur-in the thread the first time a turn appears (and on each fresh
  // submit), mirroring the apps/web thread entrance.
  useEffect(() => {
    if (!hasThread || prefersReducedMotion() || !threadRef.current) return;
    gsap.fromTo(
      threadRef.current,
      { opacity: 0, y: 10, filter: "blur(2px)" },
      { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.22, ease: "power3.out", overwrite: "auto" },
    );
  }, [hasThread, threadEntrance]);

  // Keep the latest turn in view as the transcript grows.
  useLayoutEffect(() => {
    const thread = threadRef.current;
    if (thread) thread.scrollTop = thread.scrollHeight;
  }, [turns.length]);

  const submit = async (q: string): Promise<void> => {
    const trimmed = q.trim();
    // Guard concurrent submits: a clarify-chip click while a turn is in flight would
    // otherwise append a second turn that races on the closure-captured index.
    if (!trimmed || busy) return;
    setBusy(true);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const index = turns.length;
    if (index === 0) setThreadEntrance((n) => n + 1);
    setTurns((prev) => [...prev, { question: trimmed, answer: null }]);
    setQuestion("");
    try {
      const result = await answerQuestion({ question: trimmed }, { signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      setTurns((prev) => prev.map((t, i) => (i === index ? { ...t, answer: result } : t)));
    } catch (err) {
      // An aborted query (unmount / superseding submit) is a no-op, never a toast.
      if (controller.signal.aborted || !mountedRef.current) return;
      // An ApiError IS a toast (distinct from a declined, which is a render).
      setToast(
        err instanceof ApiError
          ? err.message
          : "Something went wrong answering that. Please try again.",
      );
      // Drop the in-flight turn so the transcript does not show a stuck spinner.
      setTurns((prev) => prev.filter((_, i) => i !== index));
    } finally {
      if (mountedRef.current && !controller.signal.aborted) setBusy(false);
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }));
    }
  };

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void submit(question);
  };

  return (
    <div className={`ask-workbench${hasThread ? " has-thread" : ""}`} ref={pageRef}>
      <div className="ask-hero">
        <div className="query-copy">
          <h2>
            <span className="query-reveal-word">Ask</span>{" "}
            <span className="query-reveal-word">your</span>{" "}
            <span className="query-reveal-word">company</span>{" "}
            <span className="query-reveal-word query-special-word">anything.</span>
          </h2>
          <p>Every answer is grounded in your connected sources and runs on your own inference.</p>
        </div>
        <div className="ask-provider-row">
          <ProviderIndicator mode={inferenceMode} />
        </div>
      </div>

      {hasThread ? (
        <div className="query-thread" ref={threadRef} data-testid="ask-transcript">
          {turns.map((turn, i) => (
            <div className={`query-turn${turn.answer ? "" : " is-pending"}`} key={i}>
              <div className="query-user-turn" data-testid={`turn-question-${i}`}>
                <p>{turn.question}</p>
              </div>
              <div className="query-assistant-turn">
                <div className="query-assistant-avatar" aria-hidden="true">
                  <AssistantMark />
                </div>
                {turn.answer ? (
                  // A clarify chip resumes by submitting its label. Only the LAST turn's
                  // clarify is interactive; a past clarify in scrollback is display-only.
                  <AnswerView
                    answer={turn.answer}
                    onClarifyOption={i === turns.length - 1 ? (opt) => void submit(opt.label) : undefined}
                  />
                ) : (
                  <PendingAnswer />
                )}
              </div>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>
      ) : null}

      <form className="query-composer" onSubmit={handleSubmit}>
        <SearchGlyph />
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="What changed this week?"
          aria-label="Ask your company anything"
          data-testid="ask-input"
          disabled={busy}
        />
        <button
          className="query-submit"
          type="submit"
          disabled={busy || question.trim().length === 0}
          aria-label="Ask"
          data-testid="ask-submit"
        >
          {busy ? (
            <span className="typing" aria-label="thinking">
              <i />
              <i />
              <i />
            </span>
          ) : (
            <ArrowGlyph />
          )}
        </button>
      </form>

      <div className="query-suggestions" aria-label="Suggested questions">
        {SUGGESTIONS.map((suggestion) => (
          <button key={suggestion} type="button" onClick={() => void submit(suggestion)} disabled={busy}>
            {suggestion}
          </button>
        ))}
      </div>

      <Snackbar
        open={toast !== null}
        autoHideDuration={6000}
        onClose={() => setToast(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Alert severity="error" onClose={() => setToast(null)} data-testid="ask-error-toast">
          {toast}
        </Alert>
      </Snackbar>
    </div>
  );
}
