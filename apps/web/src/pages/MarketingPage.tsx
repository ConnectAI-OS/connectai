import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { ScrollTrigger } from "gsap/ScrollTrigger";

import darkMark from "@/assets/connectai-mark-paper.svg";
import lightMark from "@/assets/connectai-mark.svg";
import { MarketingHero } from "@/pages/MarketingHero";

gsap.registerPlugin(ScrollTrigger, useGSAP);

type MarketingTheme = "dark" | "light";

const tools = ["Email", "Calendar", "Team chat", "Meeting notes", "Documents", "Customer records"];
const thesisCards = [
  {
    title: "Context becomes memory",
    text: "Customer notes, promises, policies, and follow-ups already live in your tools. ConnectAI turns them into a Brain your business can use.",
  },
  {
    title: "Every action needs proof",
    text: "ConnectAI proposes the next move with sources, rationale, and consequences. You approve, edit, reject, or snooze before anything leaves.",
  },
  {
    title: "The business gets sharper",
    text: "Your edits, approvals, rejections, and outcomes become reviewable Brain diffs. ConnectAI improves without taking control away from you.",
  },
];
const loopLayers = [
  {
    title: "Connect",
    text: "Read the tools your business already runs on.",
    detail:
      "Approved sources arrive with freshness, coverage, and gaps visible before the Brain relies on them.",
    facts: ["Sources", "Freshness", "Gaps"],
  },
  {
    title: "Derive",
    text: "Build durable memory for voice, policies, people, and playbooks.",
    detail:
      "Context becomes structured company memory: who matters, how you write, and what rules govern the work.",
    facts: ["Voice", "Policies", "Entities"],
  },
  {
    title: "Notice",
    text: "Surface one important Signal instead of another feed to manage.",
    detail:
      "The loop prioritizes consequence and evidence, then brings the next decision into focus.",
    facts: ["Signal", "Priority", "Coverage"],
  },
  {
    title: "Propose",
    text: "Draft the action, rationale, evidence, and consequence.",
    detail:
      "Each proposal shows what ConnectAI would do, why it matters, and what happens if you approve it.",
    facts: ["Draft", "Evidence", "Consequence"],
  },
  {
    title: "Govern",
    text: "Approve or deny the action and the learning.",
    detail:
      "Approvals, edits, denials, and outcomes return to the Ledger and create reviewable Learning diffs.",
    facts: ["Decision", "Ledger", "Learning diff"],
  },
];
const loopScrollBreakpoints = [0, 0.15, 0.3, 0.45, 0.62];
const governedStages = [
  {
    label: "Signal",
    tone: "signal",
    title: "One proposed action arrives with context.",
    text: "Evidence, rationale, draft, and source freshness stay in one decision moment.",
    artifact: "Estimate follow-up is stale. Friday has an open slot.",
    guardrail: "Sources fresh",
  },
  {
    label: "Owner",
    tone: "owner",
    title: "You decide before anything leaves.",
    text: "Approve, edit, reject, or snooze the action without managing another queue.",
    artifact: "Tone softened. Reply approved.",
    guardrail: "Human at the edge",
  },
  {
    label: "Brain",
    tone: "brain",
    title: "Learning waits as a visible diff.",
    text: "Edits and outcomes become proposed memory changes the owner can accept or deny.",
    artifact: "Late customer replies: acknowledge the delay, then offer the next step.",
    guardrail: "Reversible learning",
  },
  {
    label: "Ledger",
    tone: "ledger",
    title: "The record stays readable later.",
    text: "Proposal, decision, outcome, and accepted learning remain inspectable.",
    artifact: "Draft approved. Reply sent. Outcome observed.",
    guardrail: "Action ledger",
  },
];
const governedProofs = [
  ["Human at the edge", "Nothing touches the outside world without explicit owner approval."],
  ["Reversible Brain", "Learning changes are versioned, diffable, and rejectable before they become durable."],
  ["Source freshness", "Every Signal shows what was used and when it was last checked."],
  ["Action Ledger", "Every proposal, decision, execution, outcome, and brain mutation is readable later."],
];

export default function MarketingPage() {
  const [theme, setTheme] = useState<MarketingTheme>("dark");
  const [activeLoopIndex, setActiveLoopIndex] = useState(0);
  const marketingPageRef = useRef<HTMLElement | null>(null);
  const scrollLoopIndexRef = useRef(0);
  const mark = theme === "dark" ? darkMark : lightMark;

  const activateLoopIndex = (index: number) => {
    const nextIndex = Math.max(0, Math.min(loopLayers.length - 1, index));
    setActiveLoopIndex((currentIndex) => (currentIndex === nextIndex ? currentIndex : nextIndex));
  };

  useEffect(() => {
    document.documentElement.dataset.page = "marketing";
    document.documentElement.dataset.theme = theme;

    return () => {
      delete document.documentElement.dataset.page;
      delete document.documentElement.dataset.theme;
    };
  }, [theme]);

  useGSAP(
    () => {
      const marketingPage = marketingPageRef.current;
      if (!marketingPage) return;

      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      let lastLoopIndex = scrollLoopIndexRef.current;
      const updateLoopFromProgress = (progress: number) => {
        let nextIndex = 0;
        loopScrollBreakpoints.forEach((breakpoint, index) => {
          if (progress >= breakpoint) nextIndex = index;
        });

        if (nextIndex !== lastLoopIndex) {
          lastLoopIndex = nextIndex;
          scrollLoopIndexRef.current = nextIndex;
          setActiveLoopIndex((currentIndex) =>
            currentIndex === nextIndex ? currentIndex : nextIndex,
          );
        }
      };

      ScrollTrigger.create({
        trigger: ".marketing-loop-section",
        start: "top 70%",
        end: "bottom 24%",
        onRefresh: (self) => updateLoopFromProgress(self.progress),
        onUpdate: (self) => updateLoopFromProgress(self.progress),
      });

      if (reduceMotion) return;

      gsap.from(".marketing-hero-copy > *", {
        y: 18,
        opacity: 0,
        duration: 0.75,
        stagger: 0.08,
        ease: "power3.out",
      });

      gsap.to(".marketing-brain-core", {
        y: -10,
        ease: "none",
        scrollTrigger: {
          trigger: ".marketing-hero",
          start: "top top",
          end: "bottom top",
          scrub: true,
        },
      });

      gsap.to(".marketing-progress", {
        scaleX: 1,
        ease: "none",
        scrollTrigger: {
          trigger: marketingPage,
          start: "top top",
          end: "bottom bottom",
          scrub: true,
        },
      });

      gsap.utils.toArray<HTMLElement>(".marketing-motion-card").forEach((card) => {
        gsap.fromTo(
          card,
          { y: 28, opacity: 0.7, scale: 0.985 },
          {
            y: 0,
            opacity: 1,
            scale: 1,
            duration: 0.55,
            ease: "power3.out",
            scrollTrigger: {
              trigger: card,
              start: "top 88%",
            },
          },
        );
      });
    },
    { scope: marketingPageRef },
  );

  return (
    <main className="marketing-page" ref={marketingPageRef}>
      <nav className="marketing-nav" aria-label="Marketing navigation">
        <div className="marketing-progress" aria-hidden="true" />
        <a className="marketing-brand" href="#top">
          <img src={mark} alt="" />
          <span>
            Co<b>Brain</b>
          </span>
        </a>
        <div className="marketing-links" aria-label="Page sections">
          <a href="#thesis">Thesis</a>
          <a href="#loop">Loop</a>
          <a href="#product">Product</a>
          <a href="#pricing">Access</a>
        </div>
        <div className="marketing-nav-actions">
          <button
            className="marketing-icon-button"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            type="button"
          >
            {theme === "dark" ? "Light" : "Dark"}
          </button>
          <Link className="marketing-text-link" to="/dashboard">
            Open app
          </Link>
          <a className="marketing-button primary" href="#pricing">
            Request access
          </a>
        </div>
      </nav>

      <MarketingHero />

      <section className="marketing-tool-strip" aria-label="Connected tools">
        <div className="marketing-wrap">
          <span>Learns from the tools your business already runs on</span>
          <div className="marketing-tool-window">
            <div className="marketing-tool-track">
              {[...tools, ...tools].map((tool, index) => (
                <strong key={`${tool}-${index}`}>{tool}</strong>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="marketing-band" id="thesis">
        <div className="marketing-wrap">
          <div className="marketing-section-head wide">
            <span className="marketing-kicker">Thesis</span>
            <h2>
              Most businesses still run like a Roman legion. ConnectAI turns them into learning loops.
            </h2>
            <p>
              Orders move down, information moves up, and people become the
              routing layer. ConnectAI replaces that old machine with governed loops
              that watch the work, propose the next action, earn approval, and learn.
            </p>
          </div>
          <div className="marketing-thesis-grid">
            {thesisCards.map((card) => (
              <article className="marketing-thesis-card marketing-motion-card" key={card.title}>
                <h3>{card.title}</h3>
                <p>{card.text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="marketing-band ink marketing-loop-section" id="loop">
        <div className="marketing-wrap marketing-loop-grid">
          <div className="marketing-section-head">
            <span className="marketing-kicker">The loop</span>
            <h2>The Brain should notice, propose, wait for approval, and learn.</h2>
            <p>
              ConnectAI watches the routine work, drafts the next step, and shows
              the proof before anything leaves your business.
            </p>
          </div>
          <div
            className="marketing-loop-list"
            data-active-index={activeLoopIndex}
          >
            {loopLayers.map((layer, index) => {
              const isActive = activeLoopIndex === index;
              const distance = index - activeLoopIndex;
              const direction = distance === 0 ? 0 : distance > 0 ? 1 : -1;
              const magnitude = Math.max(6, 18 - Math.abs(distance) * 3);
              const loopStyle = {
                "--loop-shift-x": isActive ? "0px" : `${direction * magnitude}px`,
                "--loop-shift-y": isActive ? "0px" : `${distance * 3}px`,
                "--loop-rotate": isActive ? "0deg" : `${direction * Math.max(0.25, 1 - Math.abs(distance) * 0.18)}deg`,
                "--loop-z": isActive ? 6 : Math.max(1, 5 - Math.abs(distance)),
              } as CSSProperties;

              return (
                <article
                  aria-controls={`marketing-loop-detail-${index}`}
                  aria-expanded={isActive}
                  className={`marketing-loop-row${isActive ? " is-active" : ""}`}
                  key={layer.title}
                  onClick={() => activateLoopIndex(index)}
                  onFocus={() => activateLoopIndex(index)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      activateLoopIndex(index);
                    }
                  }}
                  role="button"
                  style={loopStyle}
                  tabIndex={0}
                >
                  <span className="marketing-loop-index">{String(index + 1).padStart(2, "0")}</span>
                  <div className="marketing-loop-copy">
                    <h3>{layer.title}</h3>
                    <p>{layer.text}</p>
                    <div
                      aria-hidden={!isActive}
                      className="marketing-loop-more"
                      id={`marketing-loop-detail-${index}`}
                    >
                      <div>
                        <p>{layer.detail}</p>
                        <ul>
                          {layer.facts.map((fact) => (
                            <li key={fact}>{fact}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      <section className="marketing-band ink marketing-governed-section" id="product">
        <div className="marketing-wrap marketing-governed-grid">
          <div className="marketing-section-head governed-copy wide">
            <div>
              <span className="marketing-kicker">Product surface</span>
              <h2>One surface for the Signal, the decision, and the record.</h2>
              <p>
                ConnectAI does not ask you to babysit a dashboard, a learning queue,
                and an audit page. One governed loop shows what it noticed, what
                you decided, what the Brain wants to learn, and where the proof lives.
              </p>
            </div>
            <Link className="marketing-button primary large" to="/dashboard">
              View Signals
            </Link>
          </div>
          <div className="marketing-governed-system" aria-label="Governed product flow">
            <div className="marketing-governed-rail" aria-hidden="true">
              {governedStages.map((stage) => (
                <span key={stage.label} />
              ))}
            </div>
            {governedStages.map((stage, index) => (
              <article
                className="marketing-governed-stage"
                data-tone={stage.tone}
                key={stage.label}
              >
                <div className="marketing-governed-stage-top">
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  <strong>{stage.guardrail}</strong>
                </div>
                <div className="marketing-governed-stage-copy">
                  <span>{stage.label}</span>
                  <h3>{stage.title}</h3>
                  <p>{stage.text}</p>
                </div>
                <div className="marketing-governed-artifact">
                  <span>Review artifact</span>
                  <p>{stage.artifact}</p>
                </div>
              </article>
            ))}
          </div>
          <div className="marketing-governed-proof" aria-label="Trust guarantees">
            {governedProofs.map(([title, text]) => (
              <article key={title}>
                <h3>{title}</h3>
                <p>{text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="marketing-pricing" id="pricing">
        <div className="marketing-wrap">
          <div className="marketing-price-card">
            <div className="marketing-price-content">
              <span className="marketing-kicker">Access</span>
              <h2>Priced like a partner in the work, not a per-seat tax.</h2>
              <p>
                ConnectAI is opening a hands-on first cohort for business owners who
                want the Brain running on real work. Packaging should follow the
                owner-hours removed and the trust earned.
              </p>
              <a className="marketing-button gold large" href="mailto:hello@cobrain.ai">
                Request early access
              </a>
            </div>
            <div className="marketing-access-path" aria-label="Early access path">
              <div className="marketing-access-path-head">
                <span>What happens next</span>
                <strong>Start with one owner-level loop.</strong>
              </div>
              <ol className="marketing-access-steps">
                <li className="marketing-access-step" data-tone="scope">
                  <span>01</span>
                  <div>
                    <h3>Scope the routine decision</h3>
                    <p>Pick one follow-up, approval, handoff, or exception that still costs owner attention.</p>
                  </div>
                </li>
                <li className="marketing-access-step" data-tone="connect">
                  <span>02</span>
                  <div>
                    <h3>Connect the working context</h3>
                    <p>Email, calendar, notes, and documents become the source material for the first Brain pass.</p>
                  </div>
                </li>
                <li className="marketing-access-step" data-tone="signal">
                  <span>03</span>
                  <div>
                    <h3>Approve the first Signal</h3>
                    <p>You see the action, evidence, consequence, and proposed learning before anything leaves.</p>
                  </div>
                </li>
                <li className="marketing-access-step" data-tone="price">
                  <span>04</span>
                  <div>
                    <h3>Price from hours removed</h3>
                    <p>The package follows real owner-hours saved, not the number of seats watching a dashboard.</p>
                  </div>
                </li>
              </ol>
              <div className="marketing-access-proof">
                <span>First cohort</span>
                <strong>Hands-on setup, real work, and owner approval before automation.</strong>
              </div>
            </div>
          </div>
        </div>
      </section>

      <footer className="marketing-footer">
        <div className="marketing-wrap">
          <a className="marketing-brand" href="#top">
            <img src={darkMark} alt="" />
            <span>
              Co<b>Brain</b>
            </span>
          </a>
          <p>© 2026 ConnectAI. The self-improving company OS for business owners.</p>
          <div>
            <a href="#thesis">Thesis</a>
            <a href="#loop">Loop</a>
            <a href="#product">Product</a>
            <a href="#pricing">Access</a>
          </div>
        </div>
      </footer>
    </main>
  );
}
