// DrillDownChips tests (S4): per-provider "search deeper" chips on a thin pass. No em dashes (CLAUDE.md).
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import DrillDownChips from "@/components/DrillDownChips";

const drillDown = [
  { provider: "GMAIL", displayName: "Gmail" },
  { provider: "SLACK", displayName: "Slack" },
];

describe("DrillDownChips", () => {
  it("renders a 'search deeper' chip per connected provider, labelled by displayName", () => {
    render(<DrillDownChips drillDown={drillDown} onDeepen={() => {}} />);
    const group = screen.getByRole("group", { name: "Search deeper by source" });
    expect(group).toBeInTheDocument();
    expect(screen.getByTestId("drilldown-GMAIL")).toHaveTextContent("Gmail");
    expect(screen.getByTestId("drilldown-SLACK")).toHaveTextContent("Slack");
  });

  it("calls onDeepen with the provider key when a chip is clicked", async () => {
    const onDeepen = vi.fn();
    render(<DrillDownChips drillDown={drillDown} onDeepen={onDeepen} />);
    await userEvent.click(screen.getByTestId("drilldown-SLACK"));
    expect(onDeepen).toHaveBeenCalledWith("SLACK");
  });

  it("fires onDeepen at MOST once under a fast double-click (synchronous guard, disables on click)", async () => {
    const onDeepen = vi.fn();
    render(<DrillDownChips drillDown={drillDown} onDeepen={onDeepen} />);
    const chip = screen.getByTestId("drilldown-GMAIL");
    await userEvent.click(chip);
    // A second click after the first must not re-fire (the chips disable + a synchronous ref guards it).
    await userEvent.click(chip).catch(() => {});
    await userEvent.click(screen.getByTestId("drilldown-SLACK")).catch(() => {});
    expect(onDeepen).toHaveBeenCalledTimes(1);
    expect(onDeepen).toHaveBeenCalledWith("GMAIL");
  });

  it("renders nothing when drillDown is absent or empty", () => {
    const { container, rerender } = render(<DrillDownChips drillDown={undefined} onDeepen={() => {}} />);
    expect(container.firstChild).toBeNull();
    rerender(<DrillDownChips drillDown={[]} onDeepen={() => {}} />);
    expect(container.firstChild).toBeNull();
  });
});
