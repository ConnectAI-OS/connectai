import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

import connectaiMark from "@/assets/connectai-mark.svg";
import { readStoredMode } from "@/context/ThemeModeContext";
import MarketingQueryPreview from "./MarketingQueryPreview";

gsap.registerPlugin(useGSAP);

const GITHUB_URL = "https://github.com/joi-fairshare/connectai";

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
          <a href="#access">Access</a>
          <a href={GITHUB_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
        </div>
        <Link className="query-nav-button" to="/signup">
          Start free trial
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
          <Link className="query-primary-button" to="/signup">
            Start free trial
          </Link>
        </div>
      </footer>
    </main>
  );
}
