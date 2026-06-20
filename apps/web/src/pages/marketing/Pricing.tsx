interface PricingProps {
  getStartedPath: string;
}

const CHECK = (
  <span style={{ color: "var(--accent)", flexShrink: 0 }}>&#10003;</span>
);

export default function Pricing({ getStartedPath }: PricingProps) {
  return (
    <section id="pricing" style={{ padding: "84px 24px 80px" }}>
      <div style={{ maxWidth: 760, margin: "0 auto", textAlign: "center" }}>
        <span
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            fontWeight: 500,
            letterSpacing: "0.16em",
            textTransform: "uppercase",
            color: "var(--accent)",
          }}
        >
          Pricing
        </span>
        <h2
          style={{
            fontFamily: "var(--font-serif)",
            fontWeight: 500,
            fontSize: 44,
            lineHeight: 1.06,
            letterSpacing: "-0.02em",
            color: "var(--fg-strong)",
            margin: "14px 0 0",
          }}
        >
          Start free. Grow into a brain.
        </h2>
        <p style={{ fontSize: 16.5, lineHeight: 1.55, color: "var(--fg-muted)", margin: "16px auto 0", maxWidth: 520 }}>
          Self-host the whole stack for free, or let us run it. Your data and inference stay where you choose.
        </p>
      </div>

      <div
        className="mkt-pricing-grid"
        style={{ maxWidth: 980, margin: "52px auto 0", display: "grid", gridTemplateColumns: "repeat(3, 1fr)" }}
      >
        {/* Self-host */}
        <div style={{ display: "flex", flexDirection: "column", padding: "4px 28px" }}>
          <div style={{ height: 18 }} />
          <div style={{ fontFamily: "var(--font-sans)", fontSize: 15, fontWeight: 600, color: "var(--fg-strong)" }}>Self-host</div>
          <div style={{ fontSize: 13.5, lineHeight: 1.5, color: "var(--fg-muted)", marginTop: 6, minHeight: 40 }}>
            Run the whole stack on your own infrastructure. One command.
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, margin: "16px 0 2px" }}>
            <span style={{ fontFamily: "var(--font-serif)", fontSize: 40, fontWeight: 500, color: "var(--fg-strong)" }}>Free</span>
            <span style={{ fontSize: 13, color: "var(--fg-subtle)" }}>open source</span>
          </div>
          <a
            href="#docs"
            style={{
              marginTop: 18,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 7,
              fontSize: 14,
              fontWeight: 600,
              color: "var(--fg)",
              background: "transparent",
              border: "1px solid var(--line-strong)",
              padding: "11px 16px",
              borderRadius: 9,
              textDecoration: "none",
            }}
          >
            Read the self-host guide
          </a>
          <div style={{ marginTop: 11, fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--fg-subtle)", textAlign: "center" }}>
            npx @connectai/selfhost run
          </div>
          <div style={{ height: 1, background: "var(--line)", margin: "24px 0 18px" }} />
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 11 }}>
            {[
              "Every connector",
              "Local inference (Ollama) or bring your own",
              "MCP server for your agents",
              "Nothing phones home",
              "Community support",
            ].map((item) => (
              <li key={item} style={{ display: "flex", gap: 10, fontSize: 13.5, color: "var(--fg)" }}>
                {CHECK}{item}
              </li>
            ))}
          </ul>
        </div>

        {/* Cloud (featured) */}
        <div style={{ display: "flex", flexDirection: "column", padding: "4px 28px", borderLeft: "1px solid var(--line)", borderRight: "1px solid var(--line)" }}>
          <div style={{ height: 18, display: "flex", alignItems: "center" }}>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: "var(--accent)",
              }}
            >
              Most popular
            </span>
          </div>
          <div style={{ fontFamily: "var(--font-sans)", fontSize: 15, fontWeight: 600, color: "var(--fg-strong)" }}>Cloud</div>
          <div style={{ fontSize: 13.5, lineHeight: 1.5, color: "var(--fg-muted)", marginTop: 6, minHeight: 40 }}>
            Fully managed. The brain, continuous sync, and a hosted MCP endpoint your agents query.
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 6, margin: "16px 0 2px" }}>
            <span style={{ fontFamily: "var(--font-serif)", fontSize: 40, fontWeight: 500, color: "var(--fg-strong)" }}>$200</span>
            <span style={{ fontSize: 14, color: "var(--fg-muted)" }}>/ month</span>
          </div>
          <a
            href={getStartedPath}
            style={{
              marginTop: 18,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 7,
              fontSize: 14,
              fontWeight: 600,
              color: "#f6f4ed",
              background: "var(--accent)",
              border: "1px solid var(--accent)",
              padding: "12px 16px",
              borderRadius: 9,
              textDecoration: "none",
            }}
          >
            Start 14-day trial <span style={{ fontFamily: "var(--font-mono)" }}>&rarr;</span>
          </a>
          <div style={{ marginTop: 11, fontSize: 11.5, color: "var(--fg-subtle)", textAlign: "center" }}>No card required to start.</div>
          <div style={{ height: 1, background: "var(--line)", margin: "24px 0 18px" }} />
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 11 }}>
            {[
              "Everything in Self-host, managed",
              "The query workspace & brain view",
              "Hosted MCP endpoint",
              "Automatic syncs & updates",
              "Email support",
            ].map((item) => (
              <li key={item} style={{ display: "flex", gap: 10, fontSize: 13.5, color: "var(--fg)" }}>
                {CHECK}{item}
              </li>
            ))}
          </ul>
        </div>

        {/* Enterprise */}
        <div style={{ display: "flex", flexDirection: "column", padding: "4px 28px" }}>
          <div style={{ height: 18 }} />
          <div style={{ fontFamily: "var(--font-sans)", fontSize: 15, fontWeight: 600, color: "var(--fg-strong)" }}>Enterprise</div>
          <div style={{ fontSize: 13.5, lineHeight: 1.5, color: "var(--fg-muted)", marginTop: 6, minHeight: 40 }}>
            Self-host at scale &mdash; fully supported, with SSO, controls, and a security review on file.
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, margin: "16px 0 2px" }}>
            <span style={{ fontFamily: "var(--font-serif)", fontSize: 40, fontWeight: 500, color: "var(--fg-strong)" }}>Custom</span>
          </div>
          <a
            href="#contact"
            style={{
              marginTop: 18,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 7,
              fontSize: 14,
              fontWeight: 600,
              color: "var(--fg)",
              background: "transparent",
              border: "1px solid var(--line-strong)",
              padding: "11px 16px",
              borderRadius: 9,
              textDecoration: "none",
            }}
          >
            Contact sales
          </a>
          <div style={{ marginTop: 11, fontSize: 11.5, color: "var(--fg-subtle)", textAlign: "center" }}>Talk to a founder.</div>
          <div style={{ height: 1, background: "var(--line)", margin: "24px 0 18px" }} />
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 11 }}>
            {[
              "SSO / SAML & SCIM",
              "Audit log & granular access control",
              "Air-gapped or on-prem self-host",
              "Security review, DPA & SLA",
              "Licensed self-host, fully supported",
            ].map((item) => (
              <li key={item} style={{ display: "flex", gap: 10, fontSize: 13.5, color: "var(--fg)" }}>
                {CHECK}{item}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
