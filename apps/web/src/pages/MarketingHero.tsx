type MarketingIconName =
  | "mail"
  | "calendar"
  | "slack"
  | "brain"
  | "ledger"
  | "file"
  | "mic";

type MarketingHeroProps = {
  primaryHref?: string;
  primaryLabel?: string;
  secondaryHref?: string;
  secondaryLabel?: string;
};

const heroTitle = "Connect your tools and make your company queryable in minutes.";

function MarketingIcon({ name }: { name: MarketingIconName }) {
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

export function MarketingHero({
  primaryHref = "#pricing",
  primaryLabel = "Request access",
  secondaryHref,
  secondaryLabel,
}: MarketingHeroProps) {
  const hasSecondaryCta = Boolean(secondaryHref && secondaryLabel);

  return (
    <section className="marketing-hero" id="top">
      <div className="marketing-wrap marketing-hero-grid">
        <div className="marketing-hero-copy">
          <span className="marketing-kicker">The self-improving company OS</span>
          <h1>{heroTitle}</h1>
          <p>
            ConnectAI connects the tools your business already uses, builds a
            durable Brain from the work, and surfaces one clear Signal at a time.
            You approve the action and govern what the Brain learns.
          </p>
          <div className="marketing-cta-row">
            <a className="marketing-button primary large" href={primaryHref}>
              {primaryLabel}
            </a>
            {hasSecondaryCta ? (
              <a className="marketing-button ghost large" href={secondaryHref}>
                {secondaryLabel}
              </a>
            ) : null}
          </div>
        </div>

        <div
          className="marketing-brain-visual"
          aria-label="Company brain deriving source context and proposing governed decisions"
        >
          <div className="marketing-ingest-label">Context</div>
          <svg
            className="marketing-ingest-lines"
            viewBox="0 0 560 520"
            fill="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient
                id="contextPath"
                x1="96"
                y1="84"
                x2="280"
                y2="268"
                gradientUnits="userSpaceOnUse"
              >
                <stop stopColor="#7fd0b6" stopOpacity="0.16" />
                <stop offset="0.62" stopColor="#7fd0b6" stopOpacity="0.72" />
                <stop offset="1" stopColor="#f3f1e8" stopOpacity="0.5" />
              </linearGradient>
              <linearGradient
                id="decisionPath"
                x1="280"
                y1="314"
                x2="280"
                y2="410"
                gradientUnits="userSpaceOnUse"
              >
                <stop stopColor="#7fd0b6" stopOpacity="0.8" />
                <stop offset="1" stopColor="#e0b860" stopOpacity="0.9" />
              </linearGradient>
            </defs>
            <path
              className="flow-path path-email"
              d="M96 112 C 146 132, 218 186, 272 238"
            />
            <path
              className="flow-path path-calendar"
              d="M204 84 C 222 128, 250 190, 276 246"
            />
            <path
              className="flow-path path-slack"
              d="M310 72 C 304 126, 292 196, 282 252"
            />
            <path
              className="flow-path path-granola"
              d="M396 84 C 364 128, 316 198, 286 260"
            />
            <path
              className="flow-path path-drive"
              d="M470 112 C 414 142, 340 204, 292 268"
            />
            <path
              className="flow-path path-signal"
              d="M284 314 C 282 346, 282 374, 282 408"
            />
          </svg>
          <div className="marketing-source-map" aria-hidden="true">
            <span className="source-node source-email">
              <MarketingIcon name="mail" />
            </span>
            <span className="source-node source-calendar">
              <MarketingIcon name="calendar" />
            </span>
            <span className="source-node source-slack">
              <MarketingIcon name="slack" />
            </span>
            <span className="source-node source-granola">
              <MarketingIcon name="mic" />
            </span>
            <span className="source-node source-drive">
              <MarketingIcon name="file" />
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
                <radialGradient
                  id="brainFill"
                  cx="0"
                  cy="0"
                  r="1"
                  gradientUnits="userSpaceOnUse"
                  gradientTransform="translate(134 72) rotate(52) scale(259 230)"
                >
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
              <span>context to action</span>
            </div>
          </div>
          <div className="marketing-decision-card">
            <MarketingIcon name="brain" />
            <div className="marketing-decision-copy">
              <span className="marketing-decision-label">Signal proposed</span>
              <h2>Send the estimate follow-up</h2>
              <p>Email is stale; calendar shows Friday availability.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
