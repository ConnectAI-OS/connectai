// LearnedPreferencesPanel tests (CON-29): the panel stays invisible until the
// brain has learned something, then lists the learned preferences and the
// last-edit note. No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";

const listLearnedPreferences = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  listLearnedPreferences: (...a: unknown[]) => listLearnedPreferences(...a),
}));

import LearnedPreferencesPanel from "@/features/feed/LearnedPreferencesPanel";
import type { LearnedPreferences } from "@/services/generated/api-types";
import { renderWithProviders } from "@/test/render";

function view(over: Partial<LearnedPreferences> = {}): LearnedPreferences {
  return {
    preferences: [
      {
        key: "brevity",
        label: "Keeps replies short",
        statement: "Owner prefers short, to-the-point email replies.",
        learnedAt: "2026-06-12T12:00:00.000Z",
        value: null,
      },
    ],
    lastEdit: { learnedAt: "2026-06-12T12:00:00.000Z", shorter: true, baseLength: 200, editedLength: 80 },
    ...over,
  };
}

describe("LearnedPreferencesPanel", () => {
  beforeEach(() => listLearnedPreferences.mockReset());

  it("renders the learned preferences and the shorter-edit note", async () => {
    listLearnedPreferences.mockResolvedValue(view());
    renderWithProviders(<LearnedPreferencesPanel />);

    await waitFor(() => expect(screen.getByTestId("learned-preferences")).toBeInTheDocument());
    expect(screen.getByTestId("learned-pref-brevity")).toHaveTextContent("Keeps replies short");
    expect(screen.getByTestId("learned-last-edit-note")).toBeInTheDocument();
  });

  it("stays invisible when nothing has been learned", async () => {
    listLearnedPreferences.mockResolvedValue(view({ preferences: [], lastEdit: null }));
    renderWithProviders(<LearnedPreferencesPanel />);

    await waitFor(() => expect(listLearnedPreferences).toHaveBeenCalled());
    expect(screen.queryByTestId("learned-preferences")).not.toBeInTheDocument();
  });
});
