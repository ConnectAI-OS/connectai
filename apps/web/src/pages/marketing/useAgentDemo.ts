/**
 * useAgentDemo: React port of the DCLogic state machine from Marketing.dc.html.
 *
 * Orchestrates the agent demo animation loop:
 *   phase 0 idle -> typeQuery (after 650ms)
 *   phase 1 typing -> submit (after full query + 480ms)
 *   phase 2 submitted -> phase 3 (after 650ms)
 *   phase 3 tool call visible, spinner -> phase 4 (at 2150ms from submit)
 *   phase 4 sources shown -> streamAnswer (at 2950ms from submit)
 *   phase 5 streaming answer -> runActions (after stream done + 550ms)
 *   phase 6 actions running -> phase 7 done (a1 run/done, a2 run/done)
 *   phase 7 settled -> restart (after 7200ms)
 *
 * Returns all values renderVals() produced in the original DCLogic.
 *
 * No em dashes (CLAUDE.md).
 */

import { useCallback, useEffect, useRef, useState } from "react";

export type Tool = "cursor" | "claude" | "codex";
type A1A2State = "idle" | "run" | "done";

interface DemoState {
  tool: Tool;
  phase: number;
  typed: number;
  ans: number;
  a1: A1A2State;
  a2: A1A2State;
  openFaq: number;
}

export interface FaqItem {
  q: string;
  a: string;
  open: boolean;
  chev: string;
  onToggle: () => void;
}

export interface Badge {
  name: string;
  imgUrl: string;
  top: string;
  left: string;
  delay: string;
  duration: string;
}

export interface AgentDemoValues {
  isCursor: boolean;
  isClaude: boolean;
  isCodex: boolean;
  fullQuery: string;
  composerText: string;
  composerEmpty: boolean;
  showCaret: boolean;
  answerText: string;
  showUser: boolean;
  showTool: boolean;
  searching: boolean;
  showSources: boolean;
  showAnswer: boolean;
  answerStreaming: boolean;
  showActions: boolean;
  a1Run: boolean;
  a1Done: boolean;
  a2Run: boolean;
  a2Done: boolean;
  ann1Active: boolean;
  ann2Active: boolean;
  ann3Active: boolean;
  faqs: FaqItem[];
  badges: Badge[];
  setTool: (t: Tool) => void;
}

const FULL_QUERY =
  "what is the latest status of the deal with Acme Corp and lets start on the next piece";

const FULL_ANSWER =
  "Dan met with Acme yesterday — they're ready to sign. The $48k Q3 renewal is contract-sent and the SSO blocker just cleared, so the open piece is the invoice: Stripe shows it still unsent, and Dan owns the follow-up.";

const FAQ_DATA: [string, string][] = [
  [
    "What is ConnectAI?",
    "The self-improving company OS. It connects the tools your business already uses, derives a durable brain from the work, and lets any agent you use query and act on it — grounded in your real history, governed by your approval.",
  ],
  [
    "Do I have to document anything to build the brain?",
    "No. Connecting is seeding. ConnectAI ingests from your tools and synthesizes the entities and relationships across them automatically — no documentation workshops, nothing to maintain. The brain stays current as the work happens.",
  ],
  [
    "Which agents and tools does it work with?",
    "Anything that speaks MCP — Cursor, Claude, Codex, and any custom agent on an MCP client. Connect once and every agent queries the same brain, so they stop drifting into separate, contradictory answers.",
  ],
  [
    "How do I know the answers are right?",
    "Every answer shows its sources and an “as-of” timestamp, drawn from your real Slack, Granola, Gmail and the rest — not the model’s best guess. When it isn’t sure, it declines instead of inventing.",
  ],
  [
    "Does ConnectAI change anything in my tools?",
    "No — it’s read-only by design. ConnectAI reads and synthesizes; it never writes to your tools or sends anything. It hands your agents grounded, cited answers, and you decide what to do with them.",
  ],
  [
    "How does it get better at my business?",
    "Every correction teaches it — a better label, a fixed relationship, the right owner. It carries that forward, so the shared knowledge gets sharper every week.",
  ],
  [
    "Where does my data live? Can I self-host?",
    "Yes. Run the whole stack on your own infrastructure with one command — Postgres, the vault, the API, local inference. Nothing phones home, and inference can stay entirely local. The brain stores synthesized intelligence and breadcrumbs, not an archive of your private messages.",
  ],
  [
    "How do I get started?",
    "Self-host free, or start a 14-day cloud trial — no card required. Connect your first tool and the brain starts forming on the first sync.",
  ],
];

const CDN = (slug: string, hex: string) =>
  `https://cdn.simpleicons.org/${slug}/${hex}`;

const SLACK_SVG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 122.8 122.8"><path d="M25.8 77.6c0 7.1-5.8 12.9-12.9 12.9S0 84.7 0 77.6s5.8-12.9 12.9-12.9h12.9v12.9z" fill="#E01E5A"/><path d="M32.3 77.6c0-7.1 5.8-12.9 12.9-12.9s12.9 5.8 12.9 12.9v32.3c0 7.1-5.8 12.9-12.9 12.9s-12.9-5.8-12.9-12.9V77.6z" fill="#E01E5A"/><path d="M45.2 25.8c-7.1 0-12.9-5.8-12.9-12.9S38.1 0 45.2 0s12.9 5.8 12.9 12.9v12.9H45.2z" fill="#36C5F0"/><path d="M45.2 32.3c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9H12.9C5.8 58.1 0 52.3 0 45.2s5.8-12.9 12.9-12.9h32.3z" fill="#36C5F0"/><path d="M97 45.2c0-7.1 5.8-12.9 12.9-12.9s12.9 5.8 12.9 12.9-5.8 12.9-12.9 12.9H97V45.2z" fill="#2EB67D"/><path d="M90.5 45.2c0 7.1-5.8 12.9-12.9 12.9s-12.9-5.8-12.9-12.9V12.9C64.7 5.8 70.5 0 77.6 0s12.9 5.8 12.9 12.9v32.3z" fill="#2EB67D"/><path d="M77.6 97c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9-12.9-5.8-12.9-12.9V97h12.9z" fill="#ECB22E"/><path d="M77.6 90.5c-7.1 0-12.9-5.8-12.9-12.9s5.8-12.9 12.9-12.9h32.3c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9H77.6z" fill="#ECB22E"/></svg>',
  );

const OPENAI_SVG =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#1a1a1a"><path d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-3.99 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.52 2.9A5.98 5.98 0 0 0 13.26 22a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07zm-9.02 12.6a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.79.79 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.5 4.5zM3.6 18.3a4.47 4.47 0 0 1-.53-3.01l.14.09 4.79 2.76a.78.78 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06l-4.84 2.79a4.5 4.5 0 0 1-6.15-1.65zM2.34 7.9a4.48 4.48 0 0 1 2.37-1.97V11.6a.79.79 0 0 0 .39.68l5.84 3.37-2.02 1.17a.08.08 0 0 1-.07 0l-4.84-2.8A4.5 4.5 0 0 1 2.34 7.9zm16.6 3.86-5.84-3.39L15.12 7.2a.07.07 0 0 1 .07 0l4.84 2.79a4.5 4.5 0 0 1-.68 8.12v-5.67a.79.79 0 0 0-.4-.68zm2.01-3.02-.14-.09-4.78-2.78a.78.78 0 0 0-.79 0L9.4 9.25V6.92a.07.07 0 0 1 .03-.06l4.84-2.79a4.5 4.5 0 0 1 6.68 4.66zM8.3 12.87l-2.02-1.17a.08.08 0 0 1-.04-.05V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08L8.7 5.46a.79.79 0 0 0-.4.68zm1.1-2.37L12 8.99l2.6 1.5v3l-2.6 1.5-2.6-1.5z"/></svg>',
  );

export function buildBadges(): Badge[] {
  const items: [string, string, string, string, string, string][] = [
    ["Slack", SLACK_SVG, "13%", "4%", "0s", "13s"],
    ["Gmail", CDN("gmail", "EA4335"), "31%", "2%", "1.6s", "14s"],
    ["HubSpot", CDN("hubspot", "FF7A59"), "50%", "5%", "2.6s", "15s"],
    ["Stripe", CDN("stripe", "635BFF"), "69%", "3%", "0.4s", "13.5s"],
    ["Notion", CDN("notion", "111111"), "86%", "9%", "2.0s", "14.5s"],
    ["Zoom", CDN("zoom", "0B5CFF"), "9%", "22%", "1.2s", "15.5s"],
    ["Calendly", CDN("calendly", "006BFF"), "90%", "27%", "2.8s", "13s"],
    ["GitHub", CDN("github", "181717"), "10%", "92%", "0.7s", "14s"],
    ["Linear", CDN("linear", "5E6AD2"), "28%", "95%", "2.3s", "15s"],
    ["QuickBooks", CDN("quickbooks", "2CA01C"), "48%", "92%", "1.0s", "13.5s"],
    ["Jira", CDN("jira", "0052CC"), "66%", "95%", "2.5s", "14.5s"],
    ["Intercom", CDN("intercom", "1F8DED"), "84%", "90%", "0.5s", "15s"],
    ["Calendar", CDN("googlecalendar", "4285F4"), "9%", "74%", "1.8s", "13s"],
    ["Discord", CDN("discord", "5865F2"), "90%", "70%", "1.4s", "14s"],
  ];
  return items.map(([name, imgUrl, top, left, delay, duration]) => ({
    name,
    imgUrl,
    top,
    left,
    delay,
    duration,
  }));
}

// Icon URLs for tab buttons
export const TAB_ICONS = {
  cursor: "https://cdn.simpleicons.org/cursor/1A1A1A",
  claude: "https://cdn.simpleicons.org/claude/D97757",
  codex: OPENAI_SVG,
};

const SETTLED_STATE: DemoState = {
  tool: "cursor",
  phase: 7,
  typed: FULL_QUERY.length,
  ans: FULL_ANSWER.length,
  a1: "done",
  a2: "done",
  openFaq: -1,
};

export function useAgentDemo(reducedMotion: boolean): AgentDemoValues {
  const [state, setState] = useState<DemoState>(() =>
    reducedMotion
      ? { ...SETTLED_STATE }
      : { tool: "cursor", phase: 0, typed: 0, ans: 0, a1: "idle", a2: "idle", openFaq: -1 },
  );
  const timers = useRef<(ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>)[]>([]);

  const clearAll = useCallback(() => {
    timers.current.forEach((t) => {
      clearTimeout(t as ReturnType<typeof setTimeout>);
      clearInterval(t as ReturnType<typeof setInterval>);
    });
    timers.current = [];
  }, []);

  const after = useCallback((ms: number, fn: () => void) => {
    const t = setTimeout(fn, ms);
    timers.current.push(t);
    return t;
  }, []);

  // The choreography below mirrors DCLogic's start -> typeQuery -> submit ->
  // streamAnswer -> runActions chain, with runActionsWithLoop also scheduling
  // the loop restart so the demo replays. The restart goes through startRef
  // (assigned to startFull once it is defined below) so the demo loops
  // indefinitely, matching the mockup.
  const startRef = useRef<() => void>(() => {});

  const runActionsWithLoop = useCallback(() => {
    setState((s) => ({ ...s, phase: 6 }));
    after(450, () => setState((s) => ({ ...s, a1: "run" })));
    after(1550, () => setState((s) => ({ ...s, a1: "done" })));
    after(2200, () => setState((s) => ({ ...s, a2: "run" })));
    after(3300, () => setState((s) => ({ ...s, a2: "done", phase: 7 })));
    after(7200 + 3300, () => startRef.current());
  }, [after]);

  const streamAnswerFull = useCallback(() => {
    setState((s) => ({ ...s, phase: 5, ans: 0 }));
    const iv = setInterval(() => {
      setState((s) => {
        const n = s.ans + 2;
        if (n >= FULL_ANSWER.length) {
          clearInterval(iv);
          after(550, () => runActionsWithLoop());
          return { ...s, ans: FULL_ANSWER.length };
        }
        return { ...s, ans: n };
      });
    }, 16);
    timers.current.push(iv);
  }, [after, runActionsWithLoop]);

  const submitFull = useCallback(() => {
    setState((s) => ({ ...s, phase: 2 }));
    after(650, () => setState((s) => ({ ...s, phase: 3 })));
    after(2150, () => setState((s) => ({ ...s, phase: 4 })));
    after(2950, () => streamAnswerFull());
  }, [after, streamAnswerFull]);

  const typeQueryFull = useCallback(() => {
    setState((s) => ({ ...s, phase: 1 }));
    const iv = setInterval(() => {
      setState((s) => {
        const n = s.typed + 1;
        if (n >= FULL_QUERY.length) {
          clearInterval(iv);
          after(480, () => submitFull());
          return { ...s, typed: FULL_QUERY.length };
        }
        return { ...s, typed: n };
      });
    }, 33);
    timers.current.push(iv);
  }, [after, submitFull]);

  const startFull = useCallback(() => {
    clearAll();
    setState((s) => ({ ...s, phase: 0, typed: 0, ans: 0, a1: "idle", a2: "idle" }));
    after(650, () => typeQueryFull());
  }, [clearAll, after, typeQueryFull]);

  startRef.current = startFull;

  const setTool = useCallback(
    (t: Tool) => {
      setState((s) => {
        if (s.tool === t) return s;
        return { ...s, tool: t };
      });
      // restart after tool switch
      clearAll();
      // We use a tiny timeout so setState above flushes first
      const tid = setTimeout(() => startRef.current(), 0);
      timers.current.push(tid);
    },
    [clearAll],
  );

  // Initial mount: start if not reduced motion
  useEffect(() => {
    if (reducedMotion) return;
    startRef.current();
    return () => clearAll();
  }, [reducedMotion, clearAll]);

  const toggleFaq = useCallback((i: number) => {
    setState((s) => ({ ...s, openFaq: s.openFaq === i ? -1 : i }));
  }, []);

  const badges = buildBadges();

  const faqs: FaqItem[] = FAQ_DATA.map(([q, a], i) => ({
    q,
    a,
    open: state.openFaq === i,
    chev: state.openFaq === i ? "rotate(180deg)" : "rotate(0deg)",
    onToggle: () => toggleFaq(i),
  }));

  const composerText = state.phase <= 1 ? FULL_QUERY.slice(0, state.typed) : "";

  return {
    isCursor: state.tool === "cursor",
    isClaude: state.tool === "claude",
    isCodex: state.tool === "codex",
    fullQuery: FULL_QUERY,
    composerText,
    composerEmpty: state.phase === 0,
    showCaret: state.phase <= 1,
    answerText: FULL_ANSWER.slice(0, state.ans),
    showUser: state.phase >= 2,
    showTool: state.phase >= 3,
    searching: state.phase === 3,
    showSources: state.phase >= 4,
    showAnswer: state.phase >= 5,
    answerStreaming: state.phase === 5,
    showActions: state.phase >= 6,
    a1Run: state.a1 === "run",
    a1Done: state.a1 === "done",
    a2Run: state.a2 === "run",
    a2Done: state.a2 === "done",
    ann1Active: state.phase >= 2 && state.phase <= 3,
    ann2Active: state.phase >= 4 && state.phase <= 5,
    ann3Active: state.phase >= 6,
    faqs,
    badges,
    setTool,
  };
}
