// RequestToolForm tests: submits tool + url + email, shows a success state, and
// surfaces an error. The api module is mocked. No em dashes (CLAUDE.md).
//
// NOTE: The react-router-dom mock with an async factory is required to work around
// a Vitest v3 + userEvent + mockRejectedValue timing interaction. Without it, the
// act() microtask flush exposes a briefly-unhandled rejected promise before React
// can attribute it to the component catch block, and Vitest fails the test. The
// RequestToolForm component does not use react-router-dom; this mock only affects
// the renderWithProviders MemoryRouter context (which resolves the timing).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import RequestToolForm from "@/features/marketing/RequestToolForm";
import { renderWithProviders } from "@/test/render";

// Async factory is load-bearing for the Vitest v3 timing fix (see note above).
const navigate = vi.fn();
vi.mock("react-router-dom", async (orig) => {
  const actual = await orig<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => navigate };
});

const createToolRequest = vi.fn();
vi.mock("@/services/toolRequestApi", () => ({
  createToolRequest: (...args: unknown[]) => createToolRequest(...args),
}));

beforeEach(() => {
  createToolRequest.mockReset();
  navigate.mockReset();
});

describe("RequestToolForm", () => {
  it("submits tool, url, and email then shows a success state", async () => {
    createToolRequest.mockResolvedValue({ ok: true });
    renderWithProviders(<RequestToolForm />);

    await userEvent.type(screen.getByLabelText(/tool name/i), "Linear");
    await userEvent.type(screen.getByLabelText(/tool url/i), "https://linear.app");
    await userEvent.type(screen.getByLabelText(/work email/i), "owner@example.com");
    await userEvent.click(screen.getByRole("button", { name: /request/i }));

    await waitFor(() =>
      expect(createToolRequest).toHaveBeenCalledWith({
        tool: "Linear",
        url: "https://linear.app",
        email: "owner@example.com",
      }),
    );
    expect(await screen.findByText("Thanks. We will email you when Linear is ready or in progress.")).toBeInTheDocument();
  });

  it("shows an error Alert when submission fails", async () => {
    createToolRequest.mockRejectedValue(new Error("boom"));
    renderWithProviders(<RequestToolForm />);
    await userEvent.type(screen.getByLabelText(/tool name/i), "Asana");
    await userEvent.type(screen.getByLabelText(/work email/i), "a@b.com");
    await userEvent.click(screen.getByRole("button", { name: /request/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
  });

  it("blocks submit with the spec validation copy and focuses the first invalid field", async () => {
    renderWithProviders(<RequestToolForm />);

    await userEvent.click(screen.getByRole("button", { name: /request this tool/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Please enter the tool name.");
    expect(screen.getByLabelText(/tool name/i)).toHaveFocus();

    await userEvent.type(screen.getByLabelText(/tool name/i), "Asana");
    await userEvent.click(screen.getByRole("button", { name: /request this tool/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Please enter a valid work email.");
    expect(screen.getByLabelText(/work email/i)).toHaveFocus();
  });
});
