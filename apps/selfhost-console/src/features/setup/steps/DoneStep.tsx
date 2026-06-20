/**
 * DoneStep: the final wizard step (redesign, DESIGN 6.2 "The loop is closed"). A success mark,
 * a summary of what was configured (admin email, auth mode, inference provider, models), and a
 * promotion of what comes next in the console: connect tools, mint a read-only agent token, and
 * query the brain. The "Enter console" action is the wizard footer, wired by the orchestrator to
 * navigate to /health (the "it's alive" surface). Honest and brief, no celebration fluff. Styled
 * with the shared editorial tokens.
 *
 * No em dashes (CLAUDE.md).
 */

function SummaryRow({ k, v }: { k: string; v: string }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        padding: "13px 18px",
        borderBottom: "1px solid var(--line-subtle)",
        background: "var(--panel)",
      }}
    >
      <span
        style={{
          fontFamily: "var(--font-sans)",
          fontSize: 10.5,
          letterSpacing: "0.08em",
          textTransform: "uppercase",
          color: "var(--fg-subtle)",
        }}
      >
        {k}
      </span>
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: "var(--fg)" }}>{v}</span>
    </div>
  );
}

export default function DoneStep({
  adminEmail,
  inferenceMode,
  modelsReady,
}: {
  adminEmail: string;
  inferenceMode: string;
  modelsReady: boolean;
}) {
  return (
    <div style={{ display: "grid", gap: 22 }}>
      <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
        <div
          aria-hidden
          style={{
            width: 46,
            height: 46,
            flex: "none",
            borderRadius: "50%",
            background: "var(--ok-wash)",
            color: "var(--ok)",
            display: "grid",
            placeItems: "center",
            fontSize: 22,
          }}
        >
          ✓
        </div>
        <div>
          <h2
            style={{
              fontFamily: "var(--font-serif)",
              fontWeight: 500,
              fontSize: 30,
              lineHeight: 1.1,
              letterSpacing: "-0.02em",
              color: "var(--fg-strong)",
              margin: "0 0 6px",
            }}
          >
            The loop is closed
          </h2>
          <p
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: 15,
              lineHeight: 1.5,
              color: "var(--fg-muted)",
              margin: 0,
            }}
          >
            Your instance is configured and queryable. You created zero external accounts.
          </p>
        </div>
      </div>

      <div
        style={{
          border: "1px solid var(--line)",
          borderRadius: "var(--radius-md)",
          overflow: "hidden",
        }}
      >
        <SummaryRow k="Administrator" v={adminEmail || "created"} />
        <SummaryRow k="Auth" v="local password" />
        <SummaryRow k="Inference" v={inferenceMode} />
        <SummaryRow
          k="Models"
          v={inferenceMode === "local" ? (modelsReady ? "ready" : "downloading") : "not applicable"}
        />
      </div>

      <div
        style={{
          border: "1px solid var(--line)",
          borderRadius: "var(--radius-md)",
          background: "var(--accent-faint)",
          padding: "16px 18px",
          display: "grid",
          gap: 6,
        }}
      >
        <span
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 10,
            letterSpacing: "0.1em",
            textTransform: "uppercase",
            color: "var(--accent)",
          }}
        >
          Next in the console
        </span>
        <span
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: 13.5,
            lineHeight: 1.55,
            color: "var(--fg-muted)",
          }}
        >
          Connect tools, mint an agent token, and query the brain. Point any MCP client at this
          instance with a read-only token for your own agent clients.
        </span>
      </div>
    </div>
  );
}
