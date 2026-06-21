/**
 * WizardNote: the info callout used across wizard steps (redesign, DESIGN 6.2). A quiet,
 * bordered panel that states the truth the operator needs before acting (e.g. where to find
 * the setup token, that inference stays on their infra). Not an error Alert: a neutral
 * instrument-register note, styled with the shared editorial tokens.
 *
 * No em dashes (CLAUDE.md).
 */

import type { ReactNode } from "react";

export default function WizardNote({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div
      style={{
        padding: "14px 16px",
        borderRadius: "var(--radius-md)",
        border: "1px solid var(--line)",
        background: "var(--panel-sunken)",
        display: "grid",
        gap: "5px",
      }}
    >
      {title ? (
        <span
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: 13,
            fontWeight: 600,
            color: "var(--fg)",
          }}
        >
          {title}
        </span>
      ) : null}
      <span
        style={{
          fontFamily: "var(--font-sans)",
          fontSize: 13,
          lineHeight: 1.55,
          color: "var(--fg-muted)",
        }}
      >
        {children}
      </span>
    </div>
  );
}
