import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

import connectaiMark from "@/assets/connectai-mark.svg";
import { usePublicGetStartedPath } from "@/features/auth/getStartedPath";
import RequestToolForm from "@/features/marketing/RequestToolForm";
import { readStoredMode } from "@/context/ThemeModeContext";
import MarketingQueryPreview from "./MarketingQueryPreview";

gsap.registerPlugin(useGSAP);

const SELF_HOST_COMMAND = "npx @connectai/selfhost";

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

function QueryPreview() {
  const getStartedPath = usePublicGetStartedPath();

  return (
    <section className="query-preview" aria-label="ConnectAI query">
      <MarketingQueryPreview submitTo={getStartedPath} />
    </section>
  );
}

export default function MarketingPage() {
  const pageRef = useRef<HTMLElement | null>(null);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied">("idle");
  const getStartedPath = usePublicGetStartedPath();

  useEffect(() => {
    document.documentElement.dataset.page = "marketing";
    document.documentElement.dataset.theme = "light";

    return () => {
      delete document.documentElement.dataset.page;
      document.documentElement.dataset.theme = readStoredMode();
    };
  }, []);

  async function copyCommand(): Promise<void> {
    try {
      await navigator.clipboard.writeText(SELF_HOST_COMMAND);
      setCopyStatus("copied");
      window.setTimeout(() => setCopyStatus("idle"), 1800);
    } catch {
      setCopyStatus("idle");
    }
  }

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
          <Link to="/docs">Docs</Link>
          <Link className="query-nav-button" to={getStartedPath}>
            Get started
          </Link>
        </div>
      </nav>

      <section className="query-hero" id="top">
        <div className="query-marketing-wrap">
          <div className="query-hero-copy">
            <h1>
              Make your company queryable in <span className="query-hero-green">minutes.</span>
            </h1>
          </div>

          <QueryPreview />

          <section className="query-selfhost-cta" aria-label="Self-host command">
            <p>Self host by running:</p>
            <div className="query-command-shell">
              <div className="query-command-head">
                <div className="query-command-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <span className="query-command-tag">Terminal</span>
              </div>
              <div className="query-command-line">
                <code>{SELF_HOST_COMMAND}</code>
                <button
                  type="button"
                  className="query-copy-button"
                  onClick={() => void copyCommand()}
                  aria-label={copyStatus === "copied" ? "Command copied" : "Copy self-host command"}
                  data-testid="selfhost-copy-button"
                >
                  <span aria-hidden="true" />
                </button>
              </div>
            </div>
          </section>
        </div>

        <section className="query-tool-strip" id="access" aria-label="Connected and upcoming tools">
          <div className="query-tool-carousel">
            <ul className="query-tool-track" role="list">
              {connectionTools.map((tool) => (
                <li key={tool}>
                  <strong>{tool}</strong>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </section>

      <section className="query-request-section" aria-labelledby="request-tool-heading">
        <div className="query-marketing-wrap">
          <div className="query-request-card">
            <p className="query-request-eyebrow">MISSING A TOOL?</p>
            <h2 id="request-tool-heading">Tell us what your team uses next.</h2>
            <p className="query-request-body">
              If your stack is not listed yet, send us the tool name and a link. We use requests like these to
              prioritize new connectors.
            </p>
            <RequestToolForm />
          </div>
        </div>
      </section>
    </main>
  );
}
