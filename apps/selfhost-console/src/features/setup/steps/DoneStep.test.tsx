/**
 * DoneStep tests (S3 redesign, DESIGN 6.2 "The loop is closed"). The redesigned final step
 * promotes the agent path: it summarizes what was configured AND points the operator at what
 * comes next in the console (connect tools, mint a read-only agent token, query the brain). This
 * re-adds the focused agent-path assertions the S0 commit removed ahead of any DoneStep
 * implementation (see the NOTE in SetupWizard.test.tsx).
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import DoneStep from "@/features/setup/steps/DoneStep";

describe("DoneStep", () => {
  it("renders the loop-closed title and the configured summary", () => {
    render(<DoneStep adminEmail="admin@example.com" inferenceMode="local" modelsReady />);
    expect(screen.getByText(/the loop is closed/i)).toBeInTheDocument();
    expect(screen.getByText("admin@example.com")).toBeInTheDocument();
    expect(screen.getByText("local password")).toBeInTheDocument();
  });

  it("promotes the agent path as what comes next in the console", () => {
    render(<DoneStep adminEmail="admin@example.com" inferenceMode="local" modelsReady />);
    expect(screen.getByText(/next in the console/i)).toBeInTheDocument();
    expect(screen.getByText(/read-only token for your own agent clients/i)).toBeInTheDocument();
    expect(
      screen.getByText(/connect tools, mint an agent token, and query the brain/i),
    ).toBeInTheDocument();
  });

  it("reports models as not-applicable for a non-local inference provider", () => {
    render(<DoneStep adminEmail="admin@example.com" inferenceMode="byo" modelsReady={false} />);
    expect(screen.getByText("not applicable")).toBeInTheDocument();
  });
});
