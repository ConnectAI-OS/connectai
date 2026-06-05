import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent } from "@testing-library/react";

import { renderWithProviders } from "@/test/render";

const { answerQuestionMock } = vi.hoisted(() => ({ answerQuestionMock: vi.fn() }));

vi.mock("@/services/generated/api-client", () => ({
  answerQuestion: answerQuestionMock,
}));

import MarketingPage from "@/pages/MarketingPage";

describe("MarketingPage query preview", () => {
  beforeEach(() => {
    answerQuestionMock.mockReset();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, assign: vi.fn() },
    });
  });

  it("uses the shared query UI without past chats and sends ask clicks to sign in", () => {
    renderWithProviders(<MarketingPage />);

    expect(screen.queryByTestId("past-chat-rail-toggle")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /ask your company anything/i })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("Ask your company anything")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("brain-ask-input"), { target: { value: "what changed this week" } });
    fireEvent.click(screen.getByTestId("brain-ask-submit"));

    expect(answerQuestionMock).not.toHaveBeenCalled();
    expect(window.location.assign).toHaveBeenCalledWith("/login");
  });
});
