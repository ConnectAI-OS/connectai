import type { CSSProperties } from "react";

import type { FaqItem } from "./useAgentDemo";

interface FaqProps {
  faqs: FaqItem[];
}

export default function Faq({ faqs }: FaqProps) {
  return (
    <section id="faq" style={{ padding: "80px 24px 84px" }}>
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
          FAQ
        </span>
        <h2
          style={{
            fontFamily: "var(--font-serif)",
            fontWeight: 500,
            fontSize: 42,
            lineHeight: 1.08,
            letterSpacing: "-0.02em",
            color: "var(--fg-strong)",
            margin: "14px 0 0",
          }}
        >
          Questions, answered.
        </h2>
      </div>

      <div style={{ maxWidth: 760, margin: "40px auto 0", borderTop: "1px solid var(--line)" }}>
        {faqs.map((f) => {
          const rowStyle: CSSProperties = {
            borderBottom: "1px solid var(--line)",
            paddingLeft: 18,
            marginLeft: -18,
            boxShadow: f.open ? "inset 2px 0 0 var(--accent)" : "inset 0 0 0 transparent",
            background: f.open
              ? "linear-gradient(90deg, var(--accent-faint), rgba(0,0,0,0) 60%)"
              : "transparent",
            transition: "box-shadow 220ms var(--ease), background 220ms var(--ease)",
          };
          return (
            <div key={f.q} style={rowStyle}>
              <button
                onClick={f.onToggle}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: 16,
                  textAlign: "left",
                  background: "transparent",
                  border: "none",
                  cursor: "pointer",
                  padding: "20px 4px",
                  fontFamily: "var(--font-sans)",
                  fontSize: 16.5,
                  fontWeight: 600,
                  color: "var(--fg-strong)",
                }}
              >
                <span style={{ flex: 1 }}>{f.q}</span>
                <span
                  style={{
                    flexShrink: 0,
                    color: f.open ? "var(--accent)" : "var(--fg-muted)",
                    transform: f.chev,
                    transition: "transform 220ms var(--ease), color 220ms var(--ease)",
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ width: 18, height: 18, display: "block" }}>
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </span>
              </button>
              {f.open && (
                <div
                  style={{
                    padding: "0 40px 22px 4px",
                    fontFamily: "var(--font-sans)",
                    fontSize: 14.5,
                    lineHeight: 1.64,
                    color: "var(--fg-muted)",
                    maxWidth: 640,
                  }}
                >
                  {f.a}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
