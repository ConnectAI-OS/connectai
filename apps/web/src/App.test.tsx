import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./App";

afterEach(() => {
  cleanup();
});

describe("CoBrain app scaffold", () => {
  it("renders the Command Center route by default", () => {
    window.history.pushState({}, "", "/");
    render(<App />);
    expect(screen.getAllByText("Command Center").length).toBeGreaterThan(0);
    expect(screen.getByText("Ask CoBrain")).toBeTruthy();
  });

  it("renders Track A card sections and local-only owner decisions", () => {
    window.history.pushState({}, "", "/");
    render(<App />);

    expect(screen.getByRole("heading", { name: "CoBrain is on it" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Needs you now" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Ready to approve" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Learning queue" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Watch list" })).toBeTruthy();
    expect(screen.getByText("Email reply")).toBeTruthy();
    expect(screen.getByText("Browser plan")).toBeTruthy();

    const emailReplyPill = screen.getByText("Reply draft waiting on owner review").closest("button");
    expect(emailReplyPill).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Accept Reply draft waiting on owner review/i }));
    expect(emailReplyPill?.getAttribute("data-decision-state")).toBe("approved");
    fireEvent.click(screen.getByRole("button", { name: /Undo Reply draft waiting on owner review/i }));
    expect(emailReplyPill?.getAttribute("data-decision-state")).toBe("pending");
  });

  it("renders urgent Command Center work as compact decision pills", () => {
    window.history.pushState({}, "", "/");
    render(<App />);

    const urgentSection = screen.getByLabelText("Needs you now decision queue");
    const urgentPill = screen.getByText("Reply draft waiting on owner review").closest("button");

    expect(urgentSection.textContent).toContain("1 needs addressing");
    expect(urgentPill?.getAttribute("data-decision-state")).toBe("pending");

    fireEvent.click(screen.getByRole("button", { name: /Accept Reply draft waiting on owner review/i }));
    expect(urgentPill?.getAttribute("data-decision-state")).toBe("approved");

    fireEvent.click(screen.getByRole("button", { name: /Undo Reply draft waiting on owner review/i }));
    fireEvent.click(screen.getByRole("button", { name: /Deny Reply draft waiting on owner review/i }));
    expect(urgentPill?.getAttribute("data-decision-state")).toBe("rejected");

    fireEvent.click(screen.getByRole("button", { name: /Undo Reply draft waiting on owner review/i }));
    fireEvent.click(screen.getByRole("button", { name: /Skip Reply draft waiting on owner review/i }));
    expect(urgentPill?.getAttribute("data-decision-state")).toBe("snoozed");
  });

  it("renders Manual as a five-task launcher that opens page workspaces", () => {
    window.history.pushState({}, "", "/ask");
    render(<App />);

    expect(screen.getByRole("heading", { name: "Manual" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Communication/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Create an invoice/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Schedule a post\/ad/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Update the website/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Summarize my week/i })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("link", { name: /Create an invoice/i }));

    expect(screen.getByRole("heading", { level: 1, name: "Orders" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens Command Center rail destinations and connection management", () => {
    window.history.pushState({}, "", "/");
    render(<App />);

    fireEvent.click(screen.getByRole("link", { name: /Campaigns & content/i }));
    expect(screen.getByRole("heading", { level: 1, name: "Campaigns" })).toBeTruthy();

    cleanup();
    window.history.pushState({}, "", "/");
    render(<App />);

    fireEvent.click(screen.getByRole("link", { name: "Manage" }));
    expect(screen.getByRole("heading", { name: "Connections" })).toBeTruthy();
  });

  it("renders ported destination pages with CoBrain branding", () => {
    const destinations = [
      { path: "/communication", heading: "Leads" },
      { path: "/cash", heading: "Orders" },
      { path: "/campaigns", heading: "Campaigns" },
      { path: "/operations", heading: "Tasks" },
      { path: "/calendar", heading: "Availability" },
      { path: "/website", text: "CoBrain Website" }
    ];

    destinations.forEach((destination) => {
      cleanup();
      window.history.pushState({}, "", destination.path);
      render(<App />);

      if ("heading" in destination) {
        expect(screen.getByRole("heading", { level: 1, name: destination.heading })).toBeTruthy();
      } else {
        expect(screen.getByText(destination.text)).toBeTruthy();
      }
    });
  });

  it("renders the Company Brain route with categories, inbox, and history", () => {
    window.history.pushState({}, "", "/brain");
    render(<App />);

    expect(screen.getByRole("heading", { name: "Your Company Brain" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Voice/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Policies/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Entities/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Playbooks/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Autonomy \/ permissions/i })).toBeTruthy();
    expect(screen.getByText("Proposed updates")).toBeTruthy();
    expect(screen.getAllByText("Version history").length).toBeGreaterThan(0);
  });

  it("surfaces disconnected Company Brain state without exposing actions", () => {
    window.history.pushState({}, "", "/brain");
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Disconnected" }));

    expect(screen.getByText("Connection required before current brain reads")).toBeTruthy();
    expect(screen.getByText("Reconnect approval not wired")).toBeTruthy();
  });

  it("renders founder-first onboarding and planned browser-use surfaces", () => {
    window.history.pushState({}, "", "/connect");
    render(<App />);

    expect(screen.getByRole("heading", { name: "Connect sources" })).toBeTruthy();
    expect(screen.getByText("Gmail connected")).toBeTruthy();
    expect(screen.getByText("Google Calendar connected")).toBeTruthy();
    expect(screen.getByText("Browser-use login")).toBeTruthy();
    expect(screen.getAllByText("OAuth backend planned").length).toBeGreaterThan(0);
  });

  it("renders unified connection health with attention and unavailable states", () => {
    window.history.pushState({}, "", "/connections");
    render(<App />);

    expect(screen.getByRole("heading", { name: "Connections" })).toBeTruthy();
    expect(screen.getAllByText("Needs attention").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(0);
    expect(screen.getByText("Connect a tool that has no integration")).toBeTruthy();
  });
});
