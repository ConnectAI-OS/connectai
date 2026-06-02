import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { ScrollTrigger } from "gsap/ScrollTrigger";

import darkMark from "@/assets/cobrain-mark-paper.svg";
import lightMark from "@/assets/cobrain-mark.svg";

gsap.registerPlugin(ScrollTrigger, useGSAP);

type MarketingTheme = "dark" | "light";

const tools = ["Email", "Calendar", "Team chat", "Meeting notes", "Documents", "Customer records"];
const thesisCards = [
  {
    title: "Memory is the asset",
    text: "Business context is trapped across inboxes, meetings, docs, and tools. CoBrain turns it into source-backed company memory.",
  },
  {
    title: "Actions need a governor",
    text: "CoBrain drafts the next move with evidence and consequences. The owner approves, edits, rejects, or snoozes before anything leaves.",
  },
  {
    title: "Learning creates the moat",
    text: "Repeated edits, approvals, rejections, and outcomes become reviewable Brain diffs. The company gets sharper without losing control.",
  },
];
const loopLayers = [
  {
    title: "Connect",
    text: "Read the tools the business already uses.",
    detail:
      "Approved sources arrive with coverage, freshness, and gaps visible before the Brain acts on them.",
    facts: ["Sources", "Freshness", "Gaps"],
  },
  {
    title: "Derive",
    text: "Build durable voice, policy, entity, and playbook memory.",
    detail:
      "Context becomes structured company memory: who matters, how you write, what rules govern the work.",
    facts: ["Voice", "Policies", "Entities"],
  },
  {
    title: "Notice",
    text: "Surface one important Signal instead of a feed to manage.",
    detail:
      "The loop prioritizes consequence and evidence, then brings one decision into focus for review.",
    facts: ["Signal", "Priority", "Coverage"],
  },
  {
    title: "Propose",
    text: "Draft the action, rationale, evidence, and consequence.",
    detail:
      "Each proposal shows what CoBrain would do, why it matters, and what changes if you approve it.",
    facts: ["Draft", "Evidence", "Consequence"],
  },
  {
    title: "Govern",
    text: "Owner approves or denies the action and the learning.",
    detail:
      "Approvals, edits, denials, and outcomes return to the Ledger and create reviewable learning diffs.",
    facts: ["Decision", "Ledger", "Learning diff"],
  },
];
const loopScrollBreakpoints = [0, 0.15, 0.3, 0.45, 0.62];
const productStages = [
  {
    label: "Signals",
    tone: "signal",
    verb: "Notice",
    title: "One decision arrives with context.",
    text: "Evidence, draft, rationale, and owner controls stay in one review moment instead of becoming another backlog.",
    artifact: "Investor follow-up is stale. Thursday meeting moved.",
  },
  {
    label: "Brain",
    tone: "brain",
    verb: "Learn",
    title: "Every edit becomes a proposed memory change.",
    text: "Voice, policy, entity, and playbook updates wait for explicit judgment before they become durable behavior.",
    artifact: "Late investor replies: apologize once, then get to the detail.",
  },
  {
    label: "Ledger",
    tone: "ledger",
    verb: "Prove",
    title: "The trail stays readable after the action.",
    text: "Each proposal, owner decision, approved action, outcome, and Brain mutation has a founder-readable record.",
    artifact: "Draft approved. Reply sent. Outcome observed.",
  },
];
const trustItems = [
  ["Human at the edge", "Nothing touches the outside world without explicit owner approval."],
  ["Action Ledger", "Every proposal, decision, execution, outcome, and brain mutation is readable later."],
  ["Reversible Brain", "Learning changes are versioned, diffable, and rejectable before they become durable."],
  ["Source freshness", "Answers and proposals show what sources were used and when they were last checked."],
];
const learningSteps = [
  {
    label: "Owner edit",
    title: "Shorten the apology, move the useful link up.",
    text: "CoBrain records the decision without announcing that it learned something.",
  },
  {
    label: "Learning diff",
    title: "Late investor replies should apologize once, then get to the detail.",
    text: "The Brain proposes the update only when the pattern is meaningful enough to review.",
  },
  {
    label: "Future action",
    title: "Next investor draft opens with the right tone automatically.",
    text: "The owner can accept, deny, or revert the change from the Brain and Ledger.",
  },
];
const ledgerMoments = [
  "Signal proposed",
  "Owner edited draft",
  "Reply approved",
  "Outcome observed",
  "Learning accepted",
];

function MarketingIcon({
  name,
}: {
  name: "mail" | "calendar" | "slack" | "brain" | "ledger" | "file" | "mic";
}) {
  const paths = {
    mail: (
      <>
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <path d="m22 7-10 6L2 7" />
      </>
    ),
    calendar: (
      <>
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <path d="M16 2v4M8 2v4M3 10h18" />
      </>
    ),
    slack: (
      <>
        <rect x="13" y="2" width="3" height="8" rx="1.5" />
        <rect x="8" y="14" width="3" height="8" rx="1.5" />
        <rect x="14" y="13" width="8" height="3" rx="1.5" />
        <rect x="2" y="8" width="8" height="3" rx="1.5" />
      </>
    ),
    brain: (
      <>
        <path d="M12 5a3 3 0 0 0-5.9-.6A2.7 2.7 0 0 0 4 8.8 2.8 2.8 0 0 0 4.6 14 3.2 3.2 0 0 0 8 18h4V5Z" />
        <path d="M12 5a3 3 0 0 1 5.9-.6A2.7 2.7 0 0 1 20 8.8a2.8 2.8 0 0 1-.6 5.2A3.2 3.2 0 0 1 16 18h-4" />
        <path d="M12 8v10" />
      </>
    ),
    ledger: (
      <>
        <path d="M6 3h9l3 3v18H6Z" />
        <path d="M14 3v7h7" />
        <path d="M9 13h8" />
        <path d="M9 17h8" />
      </>
    ),
    file: (
      <>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
        <path d="M14 2v6h6" />
        <path d="M8 13h8" />
        <path d="M8 17h5" />
      </>
    ),
    mic: (
      <>
        <rect x="9" y="2" width="6" height="12" rx="3" />
        <path d="M5 10a7 7 0 0 0 14 0" />
        <path d="M12 17v5" />
      </>
    ),
  };

  return (
    <svg
      aria-hidden="true"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      {paths[name]}
    </svg>
  );
}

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

      gsap.to(".marketing-learning-line", {
        scaleX: 1,
        ease: "none",
        scrollTrigger: {
          trigger: ".marketing-learning-section",
          start: "top 78%",
          end: "top 38%",
          scrub: true,
        },
      });

      gsap.fromTo(
        ".marketing-cta-network",
        { opacity: 0.42, filter: "saturate(0.7)" },
        {
          opacity: 1,
          filter: "saturate(1.25)",
          duration: 0.8,
          ease: "power3.out",
          scrollTrigger: {
            trigger: ".marketing-pricing",
            start: "top 78%",
          },
        },
      );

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
          <a href="#learning">Learning</a>
          <a href="#trust">Trust</a>
        </div>
        <div className="marketing-nav-actions">
          <button
            className="marketing-icon-button"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            type="button"
          >
            {theme === "dark" ? "Light" : "Dark"}
          </button>
          <Link className="marketing-text-link" to="/">
            Open app
          </Link>
          <a className="marketing-button primary" href="#pricing">
            Request access
          </a>
        </div>
      </nav>

      <section className="marketing-hero" id="top">
        <div className="marketing-wrap marketing-hero-grid">
          <div className="marketing-hero-copy">
            <span className="marketing-kicker">The self-improving company OS</span>
            <h1>Give the business a brain that earns its actions.</h1>
            <p>
              CoBrain connects the tools a company already uses, derives durable
              memory from them, then surfaces one clear Signal at a time. The
              owner approves the action and governs what the Brain learns.
            </p>
            <div className="marketing-cta-row">
              <a className="marketing-button primary large" href="#pricing">
                Request access
              </a>
              <a className="marketing-button ghost large" href="#loop">
                See the loop
              </a>
            </div>
          </div>

          <div
            className="marketing-brain-visual"
            aria-label="Company brain deriving source context and proposing governed decisions"
          >
            <div className="marketing-ingest-label">Context in</div>
            <svg className="marketing-ingest-lines" viewBox="0 0 560 520" fill="none" aria-hidden="true">
              <path className="flow-path path-gmail" d="M150 94 C 218 98, 278 144, 338 212" />
              <path className="flow-path path-calendar" d="M150 145 C 224 150, 286 176, 342 220" />
              <path className="flow-path path-slack" d="M150 196 C 230 198, 294 214, 346 230" />
              <path className="flow-path path-granola" d="M150 247 C 226 258, 288 250, 346 238" />
              <path className="flow-path path-drive" d="M150 298 C 222 306, 288 276, 348 246" />
              <path className="flow-path path-signal" d="M374 282 C 394 324, 424 358, 448 398" />
            </svg>
            <div className="marketing-source-map">
              <span className="source-node source-gmail">
                <MarketingIcon name="mail" />
                <span>
                  Email
                  <small>threads</small>
                </span>
              </span>
              <span className="source-node source-calendar">
                <MarketingIcon name="calendar" />
                <span>
                  Calendar
                  <small>cadence</small>
                </span>
              </span>
              <span className="source-node source-slack">
                <MarketingIcon name="slack" />
                <span>
                  Team chat
                  <small>decisions</small>
                </span>
              </span>
              <span className="source-node source-granola">
                <MarketingIcon name="mic" />
                <span>
                  Meeting notes
                  <small>notes</small>
                </span>
              </span>
              <span className="source-node source-drive">
                <MarketingIcon name="file" />
                <span>
                  Documents
                  <small>docs</small>
                </span>
              </span>
            </div>
            <div className="marketing-brain-core">
              <svg
                className="marketing-brain-organ"
                viewBox="0 0 360 280"
                fill="none"
                aria-hidden="true"
              >
                <defs>
                  <radialGradient id="brainFill" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(134 72) rotate(52) scale(259 230)">
                    <stop stopColor="#7fd0b6" stopOpacity="0.42" />
                    <stop offset="0.46" stopColor="#3f9b82" stopOpacity="0.28" />
                    <stop offset="1" stopColor="#17201b" stopOpacity="0.96" />
                  </radialGradient>
                </defs>
                <path
                  className="brain-outline"
                  d="M179 250C141 253 105 235 91 204C57 199 39 169 52 137C34 107 56 69 89 68C96 37 129 24 157 40C174 19 208 20 229 43C260 38 294 59 300 92C330 105 337 144 314 170C323 205 292 233 253 228C235 246 209 254 179 250Z"
                />
                <path
                  className="brain-midline"
                  d="M181 44C171 72 190 91 178 118C164 148 184 171 175 201C171 216 177 231 191 244"
                />
                <path
                  className="brain-fold"
                  d="M141 52C115 51 96 66 95 91C73 96 65 118 78 137C65 154 73 181 98 187C105 214 132 226 157 215"
                />
                <path
                  className="brain-fold"
                  d="M224 57C249 55 272 73 273 101C295 108 303 135 288 153C302 179 284 205 255 205C242 228 211 232 192 211"
                />
                <path
                  className="brain-fold"
                  d="M128 101C148 94 165 104 168 124C147 129 135 143 139 164C115 161 101 173 102 193"
                />
                <path
                  className="brain-fold"
                  d="M229 100C207 96 190 109 191 131C215 134 229 148 226 170C249 168 264 181 263 199"
                />
                <path
                  className="brain-fold"
                  d="M112 75C130 83 139 96 138 115"
                />
                <path
                  className="brain-fold"
                  d="M254 77C238 86 230 101 232 120"
                />
                <circle className="brain-synapse synapse-a" cx="96" cy="68" r="4" />
                <circle className="brain-synapse synapse-b" cx="300" cy="92" r="4" />
                <circle className="brain-synapse synapse-c" cx="52" cy="137" r="4" />
                <circle className="brain-synapse synapse-d" cx="314" cy="170" r="4" />
                <circle className="brain-synapse synapse-e" cx="179" cy="250" r="4" />
              </svg>
              <div className="marketing-brain-caption">
                <strong>Company Brain</strong>
                <span>evidence, voice, policies, context</span>
              </div>
            </div>
            <div className="marketing-decision-card">
              <div>
                <span className="marketing-decision-label">Signal proposed</span>
                <h2>Reply to Dana today</h2>
                <p>Email thread is stale. Calendar shows a partner update Thursday.</p>
              </div>
              <div className="marketing-decision-actions" aria-hidden="true">
                <span>Edit</span>
                <strong>Approve</strong>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="marketing-tool-strip" aria-label="Connected tools">
        <div className="marketing-wrap">
          <span>Learns from the tools your business already lives in</span>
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
              Most companies still run like a Roman legion. CoBrain turns them into learning loops.
            </h2>
            <p>
              Orders move down, information moves up, and people become the
              routing layer. CoBrain replaces that old machine with governed
              loops that observe, propose, earn approval, and learn.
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
            <h2>A company brain should be readable, actionable, and self-improving.</h2>
            <p>
              The owner stays at the edge. CoBrain does the watching and
              drafting, then presents decisions with sources and consequences.
            </p>
          </div>
          <div
            className="marketing-loop-list"
            data-active-index={activeLoopIndex}
            onMouseLeave={() => activateLoopIndex(scrollLoopIndexRef.current)}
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
                  onMouseEnter={() => activateLoopIndex(index)}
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

      <section className="marketing-band" id="product">
        <div className="marketing-wrap marketing-product-grid">
          <div className="marketing-section-head product-copy">
            <div>
              <span className="marketing-kicker">Product surface</span>
              <h2>Not a dashboard to babysit. A governed work loop.</h2>
              <p>
                CoBrain should feel like a precise instrument: calm enough for daily
                use, explicit enough for trust, and alive where the Brain improves.
              </p>
            </div>
            <Link className="marketing-button primary large" to="/">
              View Signals
            </Link>
          </div>
          <div className="marketing-product-system" aria-label="Product surface flow">
            <div className="marketing-product-rail" aria-hidden="true">
              {productStages.map((stage) => (
                <span key={stage.label} />
              ))}
            </div>
            {productStages.map((stage, index) => (
              <article
                className="marketing-product-stage"
                data-tone={stage.tone}
                key={stage.label}
              >
                <div className="marketing-product-stage-top">
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  <strong>{stage.verb}</strong>
                </div>
                <div className="marketing-product-stage-copy">
                  <span>{stage.label}</span>
                  <h3>{stage.title}</h3>
                  <p>{stage.text}</p>
                </div>
                <div className="marketing-product-artifact">
                  <span>Review artifact</span>
                  <p>{stage.artifact}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="marketing-band ink marketing-learning-section" id="learning">
        <div className="marketing-wrap">
          <div className="marketing-section-head wide">
            <span className="marketing-kicker">Learning review</span>
            <h2>The Brain improves through visible diffs, not invisible claims.</h2>
            <p>
              CoBrain turns edits and outcomes into proposed changes. The owner
              sees what changed, why it changed, and what future behavior it affects.
            </p>
          </div>
          <div className="marketing-learning-line" aria-hidden="true" />
          <div className="marketing-learning-grid">
            {learningSteps.map((step) => (
              <article className="marketing-learning-step marketing-motion-card" key={step.label}>
                <span>{step.label}</span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </article>
            ))}
          </div>
          <div className="marketing-ledger-rail marketing-motion-card" aria-label="Ledger timeline">
            {ledgerMoments.map((moment) => (
              <span key={moment}>{moment}</span>
            ))}
          </div>
        </div>
      </section>

      <section className="marketing-band ink" id="trust">
        <div className="marketing-wrap">
          <div className="marketing-section-head wide">
            <span className="marketing-kicker">Trust</span>
            <h2>Autonomy is earned by showing the record.</h2>
            <p>
              The product is designed around approval, source freshness, and
              reversibility, not invisible agent behavior.
            </p>
          </div>
          <div className="marketing-trust-grid">
            {trustItems.map(([title, text]) => (
              <article className="marketing-trust-card marketing-motion-card" key={title}>
                <MarketingIcon name={title.includes("Ledger") ? "ledger" : "brain"} />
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
                CoBrain is onboarding a first cohort of AI-native founders by hand.
                Packaging should follow the owner-hours removed and the trust earned.
              </p>
              <a className="marketing-button gold large" href="mailto:hello@cobrain.ai">
                Request early access
              </a>
            </div>
            <div className="marketing-cta-network" aria-hidden="true">
              <svg viewBox="0 0 560 480" fill="none">
                <path className="network-line line-a" d="M111 102 C 180 125, 221 170, 281 230" />
                <path className="network-line line-b" d="M440 82 C 384 145, 345 184, 281 230" />
                <path className="network-line line-c" d="M492 300 C 410 290, 340 258, 281 230" />
                <path className="network-line line-d" d="M280 388 C 276 328, 278 284, 281 230" />
                <path className="network-line line-e" d="M88 325 C 166 305, 226 272, 281 230" />
              </svg>
              <span className="network-node node-sources">Sources</span>
              <span className="network-node node-signals">Signals</span>
              <span className="network-node node-founder">Founder approval</span>
              <span className="network-node node-ledger">Ledger</span>
              <span className="network-node node-learning">Learning diff</span>
              <span className="network-core">
                <img src={darkMark} alt="" />
                <strong>Brain</strong>
              </span>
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
          <p>© 2026 CoBrain. The self-improving company OS.</p>
          <div>
            <a href="#thesis">Thesis</a>
            <a href="#product">Product</a>
            <a href="#trust">Trust</a>
          </div>
        </div>
      </footer>
    </main>
  );
}
