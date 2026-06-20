import { Link } from "react-router-dom";

// Logo SVG shared between header and footer
function LogoMark() {
  return (
    <svg viewBox="0 0 64 64" fill="none" style={{ width: "100%", height: "100%" }}>
      <path
        d="M45 18c-5.3-4.4-14.4-5.3-21.4-.6-11 7.1-12.6 23.2-3.1 32 7.6 7.5 19.3 8.4 27.6 3.2"
        stroke="currentColor"
        strokeWidth="5.6"
        strokeLinecap="round"
      />
      <path
        d="M32 32.5 23.6 24M32 32.5 23.2 41M32 32.5h14"
        stroke="currentColor"
        strokeOpacity="0.45"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <circle cx="32" cy="32.5" r="6.1" fill="currentColor" />
      <circle cx="23.6" cy="24" r="3" fill="currentColor" />
      <circle cx="23.2" cy="41" r="3" fill="currentColor" />
      <circle cx="46" cy="32.5" r="3" fill="currentColor" opacity="0.5" />
    </svg>
  );
}

const linkStyle: React.CSSProperties = {
  fontSize: 13.5,
  color: "var(--fg-muted)",
  textDecoration: "none",
};

export default function Footer() {
  return (
    <footer style={{ borderTop: "1px solid var(--line)", background: "var(--surface)", padding: "56px 32px 36px" }}>
      <div
        className="mkt-footer-grid"
        style={{ maxWidth: 1060, margin: "0 auto", display: "grid", gridTemplateColumns: "1.6fr 1fr 1fr 1fr", gap: 40 }}
      >
        {/* Brand */}
        <div>
          <a href="#top" style={{ display: "flex", alignItems: "center", gap: 11, textDecoration: "none" }}>
            <div
              style={{
                width: 28,
                height: 28,
                flexShrink: 0,
                background: "#f3f1e8",
                borderRadius: 8,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#17201b",
              }}
            >
              <div style={{ width: 19, height: 19 }}>
                <LogoMark />
              </div>
            </div>
            <span style={{ fontSize: 16, fontWeight: 600, color: "var(--fg-strong)" }}>
              Connect<span style={{ color: "var(--accent)" }}>AI</span>
            </span>
          </a>
          <p style={{ fontSize: 13.5, lineHeight: 1.6, color: "var(--fg-muted)", margin: "16px 0 0", maxWidth: 280 }}>
            The self-improving company OS. Connect your tools, derive a durable brain, and act through the agent you already use.
          </p>
        </div>

        {/* Product */}
        <div>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--fg-subtle)", marginBottom: 14 }}>
            Product
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <a href="#demo" style={linkStyle}>The agent demo</a>
            <a href="#" style={linkStyle}>Take-action feed</a>
            <a href="#" style={linkStyle}>Company brain</a>
            <a href="#" style={linkStyle}>Connections</a>
            <a href="#pricing" style={linkStyle}>Pricing</a>
          </div>
        </div>

        {/* Developers */}
        <div>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--fg-subtle)", marginBottom: 14 }}>
            Developers
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Link to="/docs" style={linkStyle}>Docs</Link>
            <a href="#" style={linkStyle}>MCP server</a>
            <a href="#" style={linkStyle}>Self-hosting</a>
            <a href="#" style={linkStyle}>Changelog</a>
            <a href="#" style={linkStyle}>Status</a>
          </div>
        </div>

        {/* Company */}
        <div>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--fg-subtle)", marginBottom: 14 }}>
            Company
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Link to="/blog" style={linkStyle}>Blog</Link>
            <a href="#" style={linkStyle}>About</a>
            <a href="#" style={linkStyle}>Security</a>
            <a href="#" style={linkStyle}>Privacy</a>
            <a href="#contact" style={linkStyle}>Contact</a>
          </div>
        </div>
      </div>

      {/* Bottom bar */}
      <div
        className="mkt-footer-bottom"
        style={{
          maxWidth: 1060,
          margin: "40px auto 0",
          paddingTop: 22,
          borderTop: "1px solid var(--line)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          flexWrap: "wrap",
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--fg-subtle)" }}>
          &copy; 2026 ConnectAI &middot; Grounded in your sources.
        </span>
        <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--fg-subtle)" }}>
          Read-only by design &mdash; ConnectAI reads your tools, never writes.
        </span>
      </div>
    </footer>
  );
}
