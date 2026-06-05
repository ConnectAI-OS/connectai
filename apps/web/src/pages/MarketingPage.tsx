import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

import connectaiMark from "@/assets/connectai-mark.svg";
import { readStoredMode } from "@/context/ThemeModeContext";

gsap.registerPlugin(useGSAP);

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

function ArrowIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <circle cx="11" cy="11" r="7" />
      <path d="m16.5 16.5 3.5 3.5" />
    </svg>
  );
}

function QueryPreview() {
  return (
    <section className="query-preview" aria-label="ConnectAI query preview">
      <div className="query-preview-main">
        <div className="query-preview-title">
          <span>Query and reflection</span>
          <h2>
            Ask your company <em>anything.</em>
          </h2>
        </div>

        <Link className="query-composer query-composer-cta" to="/signup" aria-label="Start asking your company">
          <SearchIcon />
          <span>Ask your company what changed this week</span>
          <span className="query-submit" aria-hidden="true">
            <ArrowIcon />
          </span>
        </Link>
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
