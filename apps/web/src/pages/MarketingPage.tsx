import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

import connectaiMark from "@/assets/connectai-mark.svg";
import { readStoredMode } from "@/context/ThemeModeContext";

gsap.registerPlugin(useGSAP);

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

      <section className="query-tool-strip" aria-label="Connected tools">
        <div className="query-tool-list">
          {connectedTools.map((tool) => (
            <strong key={tool}>{tool}</strong>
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
