import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

import connectaiMark from "@/assets/connectai-mark.svg";
import { readStoredMode } from "@/context/ThemeModeContext";
import MarketingQueryPreview from "./MarketingQueryPreview";

gsap.registerPlugin(useGSAP);

const GITHUB_URL = "https://github.com/joi-fairshare/connectai";
const CALENDLY_URL = "https://calendly.com/joi-stafr/new-meeting";

function GithubMark() {
  return (
    <svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

const connectionTools = [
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
];

const toolMarqueeItems = Array.from({ length: 5 }, () => connectionTools).flat();

function QueryPreview() {
  return (
    <section className="query-preview" aria-label="ConnectAI query">
      <MarketingQueryPreview submitTo="/login" />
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

      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (reduceMotion) return;

      gsap.from(".query-hero-copy > *", {
        y: 18,
        opacity: 0,
        duration: 0.7,
        stagger: 0.07,
        ease: "power3.out",
      });

      gsap.fromTo(".query-preview", { y: 18, opacity: 0 }, { y: 0, opacity: 1, duration: 0.75, ease: "power3.out" });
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
          <Link to="/blog">Blog</Link>
          <a href={CALENDLY_URL} target="_blank" rel="noreferrer">
            Schedule a demo
          </a>
        </div>
        <a className="query-github-button" href={GITHUB_URL} target="_blank" rel="noreferrer">
          <GithubMark />
          GitHub
        </a>
        <Link className="query-nav-button" to="/signup">
          Get started
        </Link>
      </nav>

      <section className="query-hero" id="top">
        <div className="query-marketing-wrap">
          <div className="query-hero-copy">
            <h1>
              Make your company queryable in <span className="query-hero-green">minutes.</span>
            </h1>
          </div>

          <QueryPreview />
        </div>

        <section className="query-tool-strip" id="access" aria-label="Connected and upcoming tools">
          <div className="query-tool-carousel">
            <div className="query-tool-track">
              {toolMarqueeItems.map((tool, index) => (
                <strong aria-hidden={index >= connectionTools.length} key={`${tool}-${index}`}>
                  {tool}
                </strong>
              ))}
            </div>
          </div>
        </section>
      </section>

      <footer className="query-marketing-footer">
        <div className="query-marketing-wrap">
          <div>
            <h2>Ask from real business context.</h2>
            <p>Connect sources, ask questions, and approve the next action from one focused surface.</p>
          </div>
          <div className="query-marketing-footer-actions">
            <a
              className="query-secondary-button"
              href={CALENDLY_URL}
              target="_blank"
              rel="noreferrer"
            >
              Schedule a demo
            </a>
            <Link className="query-primary-button" to="/signup">
              Get started
            </Link>
          </div>
        </div>
        <p className="query-marketing-selfhost" style={{ marginTop: 28, textAlign: "center", fontSize: 14, opacity: 0.85 }}>
          Want to run ConnectAI on your own infrastructure?{" "}
          <a href={CALENDLY_URL} target="_blank" rel="noreferrer">
            Let&apos;s talk about self hosting
          </a>
        </p>
      </footer>
    </main>
  );
}
