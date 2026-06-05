import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

import connectaiMark from "@/assets/connectai-mark.svg";
import { readStoredMode } from "@/context/ThemeModeContext";

gsap.registerPlugin(useGSAP);

type MockConversation = {
  id: string;
  title: string;
  stamp: string;
  question: string;
  preview: string;
  answer: string;
  sources: string[];
  action: string;
};

const mockConversations: MockConversation[] = [
  {
    id: "weekly-change",
    title: "Weekly change review",
    stamp: "Today",
    question: "What changed this week?",
    preview: "Pipeline moved, one renewal is at risk, and Slack needs attention.",
    answer:
      "Three things changed at Northwind Studio: Acme moved from proposal to legal review, Brightline asked for renewal terms two weeks early, and the Slack connector has not synced since Tuesday. The highest leverage move is a founder-written renewal note to Brightline today.",
    sources: ["Gmail", "Calendar", "Ledger"],
    action: "Draft Brightline renewal reply",
  },
  {
    id: "blocked-work",
    title: "Blocked work",
    stamp: "Yesterday",
    question: "Where are we blocked?",
    preview: "Two deals are waiting on the same pricing approval.",
    answer:
      "The main block is pricing approval. Acme and Harbor both asked for annual terms above the current discount threshold, and both threads are waiting on you. ConnectAI would group these as one approval decision before drafting either reply.",
    sources: ["Gmail", "Brain", "Policy"],
    action: "Review annual discount threshold",
  },
  {
    id: "investor-follow-up",
    title: "Investor follow-up",
    stamp: "Mon",
    question: "Draft investor follow-up",
    preview: "Dana has the latest metric, but not the calendar slot.",
    answer:
      "Dana from Sequoia has the May growth metric, but the thread does not include a next meeting option. Friday at 11:30 AM is still open. A concise follow-up should reference the 18 percent qualified-pipeline lift and offer that time.",
    sources: ["Gmail", "Calendar", "Brain"],
    action: "Prepare follow-up in founder voice",
  },
];

const connectionRows = [
  [
    "Gmail",
    "Calendar",
    "Slack",
    "Granola",
    "Notion",
    "HubSpot",
    "Salesforce",
    "Google Drive",
    "SharePoint",
    "Outlook",
  ],
  [
    "Calendly",
    "Zoom",
    "GitHub",
    "Linear",
    "Jira",
    "Stripe",
    "QuickBooks",
    "Intercom",
    "Attio",
    "Microsoft Teams",
  ],
];

const suggestions = mockConversations.map((conversation) => conversation.question);

function ArrowIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </svg>
  );
}

function BrainIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path d="M12 5a3 3 0 0 0-5.9-.6A2.7 2.7 0 0 0 4 8.8 2.8 2.8 0 0 0 4.6 14 3.2 3.2 0 0 0 8 18h4V5Z" />
      <path d="M12 5a3 3 0 0 1 5.9-.6A2.7 2.7 0 0 1 20 8.8a2.8 2.8 0 0 1-.6 5.2A3.2 3.2 0 0 1 16 18h-4" />
      <path d="M12 8v10" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function XIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

function QueryPreview() {
  const [activeId, setActiveId] = useState(mockConversations[0].id);
  const [railOpen, setRailOpen] = useState(false);
  const activeConversation = useMemo(
    () => mockConversations.find((conversation) => conversation.id === activeId) ?? mockConversations[0],
    [activeId],
  );

  const selectConversation = (id: string) => {
    setActiveId(id);
    setRailOpen(false);
  };

  return (
    <section className="query-preview" aria-label="ConnectAI query preview">
      <div className="query-preview-main">
        <div className="query-preview-top">
          <div className="query-preview-title">
            <span>Query and reflection</span>
            <h2>
              Ask your company <em>anything.</em>
            </h2>
          </div>
          <button
            className="query-history-button"
            type="button"
            aria-expanded={railOpen}
            aria-controls="marketing-past-chat-rail"
            onClick={() => setRailOpen((open) => !open)}
          >
            <ClockIcon />
            Past chats
          </button>
        </div>

        <form
          className="query-composer"
          aria-label="Example company query"
          onSubmit={(event) => {
            event.preventDefault();
            selectConversation("weekly-change");
          }}
        >
          <input
            aria-label="Ask your company anything"
            value={activeConversation.question}
            readOnly
          />
          <button type="button" aria-label="Ask ConnectAI">
            <ArrowIcon />
          </button>
        </form>

        <div className="query-suggestions" aria-label="Example questions">
          {suggestions.map((suggestion) => {
            const conversation = mockConversations.find((item) => item.question === suggestion) ?? mockConversations[0];
            return (
            <button
              className={conversation.id === activeConversation.id ? "is-active" : ""}
              key={suggestion}
              type="button"
              onClick={() => selectConversation(conversation.id)}
            >
              {suggestion}
            </button>
            );
          })}
        </div>

        <div className="query-preview-thread" aria-live="polite">
          <div className="query-user-turn">{activeConversation.question}</div>
          <article className="query-answer-card">
            <div className="query-answer-byline">
              <BrainIcon />
              <span>ConnectAI</span>
            </div>
            <p>{activeConversation.answer}</p>
            <div className="query-source-row" aria-label="Sources">
              {activeConversation.sources.map((source) => (
                <span key={source}>{source}</span>
              ))}
            </div>
            <div className="query-proposed-action">
              <span>Proposed action</span>
              <strong>{activeConversation.action}</strong>
            </div>
          </article>
        </div>
      </div>

      {railOpen ? (
        <button
          className="query-past-scrim"
          type="button"
          aria-label="Close past chats"
          onClick={() => setRailOpen(false)}
        />
      ) : null}
      <aside
        className={`query-past-rail${railOpen ? " open" : ""}`}
        id="marketing-past-chat-rail"
        aria-hidden={!railOpen}
      >
        <div className="query-past-rail-head">
          <div>
            <strong>Past chats</strong>
            <span>{mockConversations.length} saved queries</span>
          </div>
          <button type="button" onClick={() => setRailOpen(false)} aria-label="Close past chats">
            <XIcon />
          </button>
        </div>
        <div className="query-past-list">
          {mockConversations.map((conversation) => (
            <button
              className={conversation.id === activeConversation.id ? "active" : ""}
              key={conversation.id}
              type="button"
              onClick={() => selectConversation(conversation.id)}
            >
              <span>
                <ClockIcon />
                {conversation.stamp}
              </span>
              <strong>{conversation.title}</strong>
              <small>{conversation.preview}</small>
            </button>
          ))}
        </div>
      </aside>
    </section>
  );
}

export default function MarketingPage() {
  const pageRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    document.documentElement.dataset.page = "marketing";
    document.documentElement.dataset.theme = "light";

    return () => {
      delete document.documentElement.dataset.page;
      document.documentElement.dataset.theme = readStoredMode();
    };
  }, []);

  useGSAP(
    () => {
      const page = pageRef.current;
      if (!page) return;

      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduceMotion) return;

      gsap.from(".query-hero-copy > *", {
        y: 18,
        opacity: 0,
        duration: 0.7,
        stagger: 0.07,
        ease: "power3.out",
      });

      gsap.fromTo(
        ".query-preview",
        { y: 24, opacity: 0.82, scale: 0.96 },
        { y: 0, opacity: 1, scale: 1, duration: 0.9, ease: "power3.out" },
      );
    },
    { scope: pageRef },
  );

  return (
    <main className="query-marketing-page" ref={pageRef}>
      <nav className="query-marketing-nav" aria-label="Marketing navigation">
        <a className="query-marketing-brand" href="#top">
          <img src={connectaiMark} alt="" />
          <span>
            Connect<b>AI</b>
          </span>
        </a>
        <div className="query-marketing-links" aria-label="Page sections">
          <a href="#access">Access</a>
        </div>
        <Link className="query-nav-button" to="/signup">
          Start free trial
        </Link>
      </nav>

      <section className="query-hero" id="top">
        <div className="query-marketing-wrap">
          <div className="query-hero-copy">
            <h1>Make your company queryable.</h1>
            <p>
              ConnectAI connects the tools your business already uses, builds a durable
              company brain, and gives you one place to ask what changed, what matters,
              and what needs approval.
            </p>
            <div className="query-hero-actions">
              <Link className="query-primary-button" to="/signup">
                Start free trial
              </Link>
              <Link className="query-secondary-button" to="/login">
                Open app
              </Link>
            </div>
          </div>

          <QueryPreview />
        </div>
      </section>

      <section className="query-tool-strip" aria-label="Connected and upcoming tools">
        <div className="query-tool-carousel">
          {connectionRows.map((row, rowIndex) => (
            <div className={`query-tool-track row-${rowIndex + 1}`} key={`row-${rowIndex + 1}`}>
              {[...row, ...row].map((tool, index) => (
                <strong aria-hidden={index >= row.length} key={`${tool}-${index}`}>
                  {tool}
                </strong>
              ))}
            </div>
          ))}
        </div>
      </section>

      <footer className="query-marketing-footer" id="access">
        <div className="query-marketing-wrap">
          <div>
            <h2>Ask from real business context.</h2>
            <p>Connect sources, query the brain, and approve the next action from one focused surface.</p>
          </div>
          <Link className="query-primary-button" to="/signup">
            Start free trial
          </Link>
        </div>
      </footer>
    </main>
  );
}
