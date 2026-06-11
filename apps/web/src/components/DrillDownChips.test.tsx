// DrillDownChips tests (S4): per-provider "search deeper" chips on a thin pass. No em dashes (CLAUDE.md).
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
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

  it("fires onDeepen at MOST once under a SAME-FRAME double-click (the synchronous ref guard)", () => {
    // fireEvent dispatches both clicks synchronously, before React commits the `disabled` prop, so this
    // exercises the firedRef guard specifically (not the disabled-state secondary signal): if firedRef
    // were removed, both clicks would fire and this would catch it.
    const onDeepen = vi.fn();
    render(<DrillDownChips drillDown={drillDown} onDeepen={onDeepen} />);
    const chip = screen.getByTestId("drilldown-GMAIL");
    fireEvent.click(chip);
    fireEvent.click(chip);
    fireEvent.click(screen.getByTestId("drilldown-SLACK"));
    expect(onDeepen).toHaveBeenCalledTimes(1);
    expect(onDeepen).toHaveBeenCalledWith("GMAIL");
  });

  it("disables all chips after the first click (the secondary visual signal)", async () => {
    const onDeepen = vi.fn();
    render(<DrillDownChips drillDown={drillDown} onDeepen={onDeepen} />);
    await userEvent.click(screen.getByTestId("drilldown-GMAIL"));
    expect(screen.getByTestId("drilldown-GMAIL")).toBeDisabled();
    expect(screen.getByTestId("drilldown-SLACK")).toBeDisabled();
  });

  it("renders nothing when drillDown is absent or empty", () => {
    const { container, rerender } = render(<DrillDownChips drillDown={undefined} onDeepen={() => {}} />);
    expect(container.firstChild).toBeNull();
    rerender(<DrillDownChips drillDown={[]} onDeepen={() => {}} />);
    expect(container.firstChild).toBeNull();
  });
});
