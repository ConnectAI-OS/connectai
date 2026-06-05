import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { ScrollTrigger } from "gsap/ScrollTrigger";

import connectaiMark from "@/assets/connectai-mark-paper.svg";
import { readStoredMode } from "@/context/ThemeModeContext";

gsap.registerPlugin(ScrollTrigger, useGSAP);

const recentQueries = [
  ["What changed this week?", "Today"],
  ["Where are we blocked?", "Yesterday"],
  ["Draft investor follow-up", "Mon"],
];

const connectedTools = ["Gmail", "Calendar", "Slack", "Granola", "Notion", "HubSpot"];

const suggestions = [
  "What changed this week?",
  "Which leads need a reply?",
  "What should I approve next?",
];

const proofCards = [
  {
    title: "Ask from the company brain",
    body: "Query across approved sources, open Signals, facts, policies, and past decisions from one familiar prompt.",
    className: "query-proof-card is-large",
  },
  {
    title: "Grounded replies",
    body: "Answers show sources, freshness, and where coverage is thin.",
    className: "query-proof-card",
  },
  {
    title: "Actions wait",
    body: "ConnectAI can draft the next move, but you approve before anything leaves.",
    className: "query-proof-card",
  },
];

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

function QueryPreview() {
  return (
    <section className="query-preview" aria-label="ConnectAI query preview">
      <aside className="query-preview-rail" aria-label="Recent queries">
        <button className="query-new-button" type="button">
          + New query
        </button>
        <span>Recent</span>
        <div className="query-recent-list">
          {recentQueries.map(([title, time], index) => (
            <button
              className={`query-recent-item${index === 0 ? " is-active" : ""}`}
              key={title}
              type="button"
            >
              <BrainIcon />
              <span>
                <strong>{title}</strong>
                <small>{time}</small>
              </span>
            </button>
          ))}
        </div>
      </aside>

      <div className="query-preview-main">
        <div className="query-preview-title">
          <span>Query and reflection</span>
          <h2>
            Ask your company <em>anything.</em>
          </h2>
        </div>

        <form className="query-composer" aria-label="Example company query">
          <input aria-label="Ask your company anything" placeholder="What changed this week?" />
          <button type="button" aria-label="Ask ConnectAI">
            <ArrowIcon />
          </button>
        </form>

        <div className="query-suggestions" aria-label="Example questions">
          {suggestions.map((suggestion) => (
            <button key={suggestion} type="button">
              {suggestion}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function MarketingPage() {
  const pageRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    document.documentElement.dataset.page = "marketing";
    document.documentElement.dataset.theme = "dark";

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

      gsap.utils.toArray<HTMLElement>(".query-proof-card, .query-governance-item").forEach((item) => {
        gsap.fromTo(
          item,
          { y: 26, opacity: 0.55, scale: 0.98 },
          {
            y: 0,
            opacity: 1,
            scale: 1,
            ease: "power3.out",
            scrollTrigger: {
              trigger: item,
              start: "top 86%",
              end: "bottom 58%",
              scrub: true,
            },
          },
        );
      });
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
          <a href="#proof">How it works</a>
          <a href="#governance">Governance</a>
          <a href="#access">Access</a>
        </div>
        <Link className="query-nav-button" to="/signup">
          Start free trial
        </Link>
      </nav>

      <section className="query-hero" id="top">
        <div className="query-marketing-wrap">
          <div className="query-hero-copy">
            <h1>Ask your company what changed.</h1>
            <p>
              ConnectAI reads the tools your business already uses, builds a durable company
              brain, and turns scattered context into grounded answers and proposed actions.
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

      <section className="query-tool-strip" aria-label="Connected tools">
        <div className="query-tool-track">
          {[...connectedTools, ...connectedTools].map((tool, index) => (
            <strong key={`${tool}-${index}`}>{tool}</strong>
          ))}
        </div>
      </section>

      <section className="query-proof-section" id="proof">
        <div className="query-marketing-wrap">
          <div className="query-section-copy">
            <h2>One query surface for the operating picture.</h2>
            <p>
              The page is intentionally close to the product: a prompt, recent context,
              source-aware replies, and clear ownership of every action.
            </p>
          </div>

          <div className="query-proof-grid">
            {proofCards.map((card) => (
              <article className={card.className} key={card.title}>
                <h3>{card.title}</h3>
                <p>{card.body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="query-governance-section" id="governance">
        <div className="query-marketing-wrap query-governance-grid">
          <div className="query-section-copy">
            <h2>The brain learns only when you allow it.</h2>
            <p>
              ConnectAI records what it noticed, what it proposed, what you decided,
              and which learning diffs became durable company memory.
            </p>
          </div>

          <div className="query-governance-list">
            <article className="query-governance-item">
              <span>Signal</span>
              <strong>Proposed action with evidence</strong>
            </article>
            <article className="query-governance-item">
              <span>Owner</span>
              <strong>Approve, edit, reject, or snooze</strong>
            </article>
            <article className="query-governance-item">
              <span>Brain</span>
              <strong>Accept or deny the learning diff</strong>
            </article>
            <article className="query-governance-item">
              <span>Ledger</span>
              <strong>Read the full record later</strong>
            </article>
          </div>
        </div>
      </section>

      <footer className="query-marketing-footer" id="access">
        <div className="query-marketing-wrap">
          <div>
            <h2>Make the business queryable.</h2>
            <p>Connect the tools, ask the company brain, approve what should happen next.</p>
          </div>
          <Link className="query-primary-button" to="/signup">
            Start free trial
          </Link>
        </div>
      </footer>
    </main>
  );
}
