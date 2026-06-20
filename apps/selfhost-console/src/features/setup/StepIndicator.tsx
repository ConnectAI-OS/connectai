/**
 * StepIndicator: the instrument stepper of the first-run wizard (redesign, DESIGN 6.2). A row
 * of numbered step chips (Welcome, Administrator, Inference, Done) with done / active / upcoming
 * states. Each chip carries its number and a text label (never color alone, design-brief
 * accessibility). The current step is marked aria-current. Styled with the shared editorial
 * tokens (mono labels, accent for the active/done state).
 *
 * No em dashes (CLAUDE.md).
 */

import type { CSSProperties } from "react";

export type StepState = "done" | "active" | "upcoming";

export interface WizardStep {
  key: string;
  label: string;
}

function chipStyle(state: StepState): CSSProperties {
  const base: CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    fontFamily: "var(--font-mono)",
    fontSize: 11,
    letterSpacing: "0.04em",
    padding: "5px 11px",
    borderRadius: "var(--radius-full)",
    border: "1px solid var(--line)",
    whiteSpace: "nowrap",
  };
  if (state === "active") {
    return {
      ...base,
      color: "#fff",
      background: "var(--accent)",
      borderColor: "var(--accent)",
      fontWeight: 600,
    };
  }
  if (state === "done") {
    return {
      ...base,
      color: "var(--accent)",
      background: "var(--accent-wash)",
      borderColor: "var(--accent-ring)",
    };
  }
  return { ...base, color: "var(--fg-subtle)", background: "var(--panel)" };
}

export default function StepIndicator({
  steps,
  currentIndex,
}: {
  steps: WizardStep[];
  currentIndex: number;
}) {
  return (
    <ol
      aria-label="Setup steps"
      style={{
        listStyle: "none",
        margin: 0,
        padding: 0,
        display: "flex",
        alignItems: "center",
        gap: 6,
        flexWrap: "wrap",
      }}
    >
      {steps.map((step, i) => {
        const state: StepState =
          i < currentIndex ? "done" : i === currentIndex ? "active" : "upcoming";
        return (
          <li
            key={step.key}
            aria-current={state === "active" ? "step" : undefined}
            style={chipStyle(state)}
          >
            <span aria-hidden style={{ fontWeight: 600 }}>
              {state === "done" ? "✓" : i + 1}
            </span>
            <span>{step.label}</span>
          </li>
        );
      })}
    </ol>
  );
}
