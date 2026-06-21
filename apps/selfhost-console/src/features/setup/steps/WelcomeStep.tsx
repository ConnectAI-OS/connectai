/**
 * WelcomeStep: the first wizard step (redesign, DESIGN 6.2). A brief, honest "let's stand up
 * your instance" intro that names what the wizard will do (admin login, inference), no marketing
 * fluff (design-brief anti-goals), then 3 numbered preview rows. The single action is Continue
 * (the wizard footer drives it). Styled with the shared editorial tokens.
 *
 * No em dashes (CLAUDE.md).
 */

const ROWS = [
  {
    title: "Create the first administrator",
    body: "A local password login. No Google, no external identity provider.",
  },
  {
    title: "Confirm inference",
    body: "Choose bundled Ollama or your own endpoint, then download any required local models.",
  },
  {
    title: "Enter a healthy console",
    body: "Land on the operator console with everything wired and queryable.",
  },
];

export default function WelcomeStep() {
  return (
    <div style={{ display: "grid", gap: 22 }}>
      <div>
        <h2
          style={{
            fontFamily: "var(--font-serif)",
            fontWeight: 500,
            fontSize: 30,
            lineHeight: 1.1,
            letterSpacing: "-0.02em",
            color: "var(--fg-strong)",
            margin: "0 0 8px",
          }}
        >
          Let&apos;s stand up your instance
        </h2>
        <p
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: 15,
            lineHeight: 1.55,
            color: "var(--fg-muted)",
            margin: 0,
          }}
        >
          A short, guided setup. You will create your first administrator and choose how inference
          runs. No config files to hand-edit, no external accounts.
        </p>
      </div>

      <ol
        style={{
          listStyle: "none",
          margin: 0,
          padding: 0,
          display: "grid",
          gap: 1,
          background: "var(--line)",
          border: "1px solid var(--line)",
          borderRadius: "var(--radius-md)",
          overflow: "hidden",
        }}
      >
        {ROWS.map((row, i) => (
          <li
            key={row.title}
            style={{
              display: "flex",
              gap: 14,
              padding: "16px 18px",
              background: "var(--panel)",
              alignItems: "flex-start",
            }}
          >
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 12,
                color: "var(--accent)",
                width: 18,
                flex: "none",
                paddingTop: 1,
              }}
            >
              {i + 1}
            </span>
            <div style={{ display: "grid", gap: 3 }}>
              <span
                style={{
                  fontFamily: "var(--font-sans)",
                  fontSize: 14,
                  fontWeight: 600,
                  color: "var(--fg)",
                }}
              >
                {row.title}
              </span>
              <span
                style={{
                  fontFamily: "var(--font-sans)",
                  fontSize: 13,
                  color: "var(--fg-muted)",
                  lineHeight: 1.5,
                }}
              >
                {row.body}
              </span>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
