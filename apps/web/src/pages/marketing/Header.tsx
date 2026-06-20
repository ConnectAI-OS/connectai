import { Link } from "react-router-dom";

interface HeaderProps {
  getStartedPath: string;
}

export default function Header({ getStartedPath }: HeaderProps) {
  return (
    <header
      className="mkt-nav"
      style={{
        position: "sticky",
        top: 0,
        zIndex: 40,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 24,
        padding: "16px 32px",
        background: "rgba(246,244,237,0.74)",
        backdropFilter: "blur(14px)",
        borderBottom: "1px solid var(--line)",
      }}
    >
      <a href="#top" style={{ display: "flex", alignItems: "center", gap: 11, textDecoration: "none" }}>
        <div
          style={{
            width: 30,
            height: 30,
            flexShrink: 0,
            background: "#f3f1e8",
            borderRadius: 8,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#17201b",
          }}
        >
          <div style={{ width: 21, height: 21 }}>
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
          </div>
        </div>
        <span
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: 16,
            fontWeight: 600,
            letterSpacing: "-0.01em",
            color: "var(--fg-strong)",
          }}
        >
          Connect<span style={{ color: "var(--accent)" }}>AI</span>
        </span>
      </a>

      <nav className="mkt-nav-links" style={{ display: "flex", alignItems: "center", gap: 30 }}>
        <a href="#demo" style={{ fontSize: 14, color: "var(--fg-muted)", textDecoration: "none" }}>
          Product
        </a>
        <a href="#pricing" style={{ fontSize: 14, color: "var(--fg-muted)", textDecoration: "none" }}>
          Pricing
        </a>
        <a href="#compare" style={{ fontSize: 14, color: "var(--fg-muted)", textDecoration: "none" }}>
          Compare
        </a>
        <Link to="/blog" style={{ fontSize: 14, color: "var(--fg-muted)", textDecoration: "none" }}>
          Blog
        </Link>
        <Link to="/docs" style={{ fontSize: 14, color: "var(--fg-muted)", textDecoration: "none" }}>
          Docs
        </Link>
      </nav>

      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <Link
          to="/login"
          style={{
            fontSize: 14,
            fontWeight: 500,
            color: "var(--fg)",
            textDecoration: "none",
            padding: "8px 6px",
          }}
        >
          Sign in
        </Link>
        <Link
          to={getStartedPath}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 7,
            fontSize: 14,
            fontWeight: 600,
            color: "#f6f4ed",
            background: "var(--accent)",
            padding: "9px 16px",
            borderRadius: 999,
            textDecoration: "none",
          }}
        >
          Get started <span style={{ fontFamily: "var(--font-mono)" }}>&rarr;</span>
        </Link>
      </div>
    </header>
  );
}
