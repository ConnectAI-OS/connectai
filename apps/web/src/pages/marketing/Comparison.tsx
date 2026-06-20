// Comparison table checkmark / partial / dash helpers
const Check = () => (
  <span style={{ display: "inline-flex", color: "var(--accent)" }}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" style={{ width: 17, height: 17 }}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  </span>
);

const Partial = () => (
  <span
    title="Partial"
    style={{
      display: "inline-block",
      width: 13,
      height: 13,
      borderRadius: "50%",
      border: "1.5px solid var(--fg-subtle)",
      background: "linear-gradient(90deg, var(--fg-subtle) 0 50%, transparent 50% 100%)",
    }}
  />
);

const Dash = () => (
  <span style={{ color: "var(--fg-subtle)", fontSize: 17 }}>&ndash;</span>
);

const accentCell: React.CSSProperties = {
  textAlign: "center",
  padding: "15px 8px",
  borderBottom: "1px solid var(--line)",
  background: "var(--accent-faint)",
  borderLeft: "1px solid var(--accent-ring)",
  borderRight: "1px solid var(--accent-ring)",
};

const plainCell: React.CSSProperties = {
  textAlign: "center",
  padding: "15px 8px",
  borderBottom: "1px solid var(--line)",
};

const rows: [string, React.ReactNode, React.ReactNode, React.ReactNode, React.ReactNode][] = [
  [
    "Synthesizes from the business tools you use",
    <Check />,
    <Check />,
    <Partial />,
    <Partial />,
  ],
  [
    "Unifies entities & relationships across tools",
    <Check />,
    <Check />,
    <Check />,
    <Partial />,
  ],
  [
    "Grounded answers — citations + “as-of”",
    <Check />,
    <Check />,
    <Check />,
    <Check />,
  ],
  [
    "Queryable from your agent over MCP",
    <Check />,
    <Partial />,
    <Check />,
    <Check />,
  ],
  [
    "No cold start — derived automatically",
    <Check />,
    <Check />,
    <Partial />,
    <Partial />,
  ],
  [
    "Learns from your corrections",
    <Check />,
    <Partial />,
    <Partial />,
    <Check />,
  ],
  [
    "Self-host — your data never leaves",
    <Check />,
    <Dash />,
    <Partial />,
    <Dash />,
  ],
];

export default function Comparison() {
  return (
    <section id="compare" style={{ padding: "84px 24px 0" }}>
      <div style={{ maxWidth: 820, margin: "0 auto", textAlign: "center" }}>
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
          Compare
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
          One knowledge layer your whole company &mdash; and every agent &mdash; shares.
        </h2>
        <p style={{ fontSize: 16.5, lineHeight: 1.55, color: "var(--fg-muted)", margin: "16px auto 0", maxWidth: 610 }}>
          Sophic and DataHub index your knowledge; Glen remembers what agents learn. ConnectAI synthesizes
          the business tools you already use into one cited source of truth &mdash; queryable from your
          agent, and yours to self-host.
        </p>
      </div>

      <div className="mkt-compare-wrap" style={{ maxWidth: 900, margin: "44px auto 0" }}>
        <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0, tableLayout: "fixed" }}>
          <thead>
            <tr>
              <th style={{ width: "36%" }} />
              <th
                style={{
                  padding: "16px 8px",
                  background: "var(--accent)",
                  borderRadius: "12px 12px 0 0",
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 7,
                    justifyContent: "center",
                    fontSize: 13.5,
                    fontWeight: 700,
                    color: "#f6f4ed",
                  }}
                >
                  <span style={{ width: 17, height: 17, display: "inline-flex" }}>
                    <svg viewBox="0 0 64 64" fill="none" style={{ width: "100%", height: "100%", color: "#f6f4ed" }}>
                      <path
                        d="M45 18c-5.3-4.4-14.4-5.3-21.4-.6-11 7.1-12.6 23.2-3.1 32 7.6 7.5 19.3 8.4 27.6 3.2"
                        stroke="currentColor"
                        strokeWidth="5.6"
                        strokeLinecap="round"
                      />
                      <circle cx="32" cy="32.5" r="6.1" fill="currentColor" />
                      <circle cx="23.6" cy="24" r="3" fill="currentColor" />
                      <circle cx="23.2" cy="41" r="3" fill="currentColor" />
                    </svg>
                  </span>
                  ConnectAI
                </span>
              </th>
              <th style={{ padding: "16px 8px", fontSize: 13, fontWeight: 600, color: "var(--fg-muted)", borderBottom: "1px solid var(--line)" }}>Sophic</th>
              <th style={{ padding: "16px 8px", fontSize: 13, fontWeight: 600, color: "var(--fg-muted)", borderBottom: "1px solid var(--line)" }}>DataHub</th>
              <th style={{ padding: "16px 8px", fontSize: 13, fontWeight: 600, color: "var(--fg-muted)", borderBottom: "1px solid var(--line)" }}>Glen</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, a, b, c, d]) => (
              <tr key={label}>
                <td style={{ textAlign: "left", padding: "15px 14px 15px 4px", borderBottom: "1px solid var(--line)", fontSize: 13.5, color: "var(--fg)", fontWeight: 500 }}>
                  {label}
                </td>
                <td style={accentCell}>{a}</td>
                <td style={plainCell}>{b}</td>
                <td style={plainCell}>{c}</td>
                <td style={plainCell}>{d}</td>
              </tr>
            ))}
            {/* Footer row */}
            <tr>
              <td style={{ textAlign: "left", padding: "16px 14px 16px 4px", fontSize: 13.5, color: "var(--fg-strong)", fontWeight: 600 }}>Starts at</td>
              <td
                style={{
                  textAlign: "center",
                  padding: "16px 7px",
                  fontFamily: "var(--font-mono)",
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: "var(--accent-ink)",
                  background: "var(--accent-faint)",
                  borderLeft: "1px solid var(--accent-ring)",
                  borderRight: "1px solid var(--accent-ring)",
                  borderBottom: "1px solid var(--accent-ring)",
                  borderRadius: "0 0 12px 12px",
                }}
              >
                Free &middot; self-host
              </td>
              <td style={{ textAlign: "center", padding: "16px 7px", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--fg-muted)" }}>Contact sales</td>
              <td style={{ textAlign: "center", padding: "16px 7px", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--fg-muted)" }}>Enterprise</td>
              <td style={{ textAlign: "center", padding: "16px 7px", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--fg-muted)" }}>Contact sales</td>
            </tr>
          </tbody>
        </table>
        <p style={{ textAlign: "center", fontSize: 12, color: "var(--fg-subtle)", margin: "18px 0 0" }}>
          Comparison reflects each product&rsquo;s public positioning. All four are read-only knowledge layers.
        </p>
      </div>
    </section>
  );
}
