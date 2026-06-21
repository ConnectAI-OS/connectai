/**
 * StepHeader: the serif title + lead copy block shared by the wizard steps (redesign, DESIGN
 * 6.2). Presentation only, styled with the shared editorial tokens (serif title, sans lead).
 *
 * No em dashes (CLAUDE.md).
 */

import type { ReactNode } from "react";

export function StepHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div>
      <h2
        style={{
          fontFamily: "var(--font-serif)",
          fontWeight: 500,
          fontSize: 30,
          lineHeight: 1.1,
          letterSpacing: "-0.02em",
          color: "var(--fg-strong)",
          margin: children ? "0 0 8px" : 0,
        }}
      >
        {title}
      </h2>
      {children ? (
        <p
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: 15,
            lineHeight: 1.55,
            color: "var(--fg-muted)",
            margin: 0,
          }}
        >
          {children}
        </p>
      ) : null}
    </div>
  );
}
