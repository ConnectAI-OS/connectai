import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, waitFor, within } from "@testing-library/react";

const listConnections = vi.fn();
const connectGranola = vi.fn();
const connectDiscord = vi.fn();
const connectWithToken = vi.fn();
const disconnectConnection = vi.fn();

vi.mock("@/services/generated/api-client", () => ({
  listConnections: (...a: unknown[]) => listConnections(...a),
  connectGranola: (...a: unknown[]) => connectGranola(...a),
  connectDiscord: (...a: unknown[]) => connectDiscord(...a),
  connectWithToken: (...a: unknown[]) => connectWithToken(...a),
  disconnectConnection: (...a: unknown[]) => disconnectConnection(...a),
}));

import ConnectionsPage from "@/features/connections/ConnectionsPage";
import { ApiError } from "@/services/api";
import { renderWithProviders } from "@/test/render";

describe("ConnectionsPage", () => {
  beforeEach(() => {
    listConnections.mockReset();
    connectGranola.mockReset();
    connectDiscord.mockReset();
    connectWithToken.mockReset();
    disconnectConnection.mockReset();
    disconnectConnection.mockResolvedValue({
      provider: "GMAIL",
      status: "NOT_CONNECTED",
      credentialDropped: true,
      tokenRevoked: true,
      brainKept: true,
    });
    window.history.replaceState({}, "", "/connections");
    listConnections.mockResolvedValue({
      connections: [
        {
          provider: "GMAIL",
          status: "READY",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "fresh",
        },
      ],
    });
  });

  it("shows source-specific copy and connected-only date metadata", async () => {
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByText("Gmail")).toBeInTheDocument();
    expect(screen.getByText("Finds customer email context and follow-ups.")).toBeInTheDocument();
    expect(screen.getByText("Reconnected Jun 1, 2026")).toBeInTheDocument();
    expect(screen.getByText("Data through Jun 1, 2026")).toBeInTheDocument();
    expect(screen.getByText("Reads docs, policies, and operating notes.")).toBeInTheDocument();
    expect(screen.getByTestId("sync-gmail")).toBeInTheDocument();
    expect(screen.queryByTestId("sync-granola")).not.toBeInTheDocument();
  });

  it("renders an honest 'degraded' state (synced but not searchable) and hides the misleading data-through date", async () => {
    // Fix 2: a READY connection that synced but whose data is not retrievable (every embed failed,
    // the gateway-credits incident) must NOT read as a green "Connected ... Data through <today>".
    listConnections.mockResolvedValue({
      connections: [
        {
          provider: "GMAIL",
          status: "READY",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "degraded",
        },
      ],
    });
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByText("Gmail")).toBeInTheDocument();
    // The honest pill + sub replace "Connected / synced N min ago".
    expect(screen.getByText("Indexing")).toBeInTheDocument();
    expect(screen.getByText("synced, not searchable yet")).toBeInTheDocument();
    // The misleading "Data through <date>" is suppressed while nothing is searchable.
    expect(screen.queryByText(/Data through/)).not.toBeInTheDocument();
  });

  it("shows Granola and keeps later providers held out of the MVP", async () => {
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByText("Gmail")).toBeInTheDocument();
    expect(screen.getByText("Intercom")).toBeInTheDocument();
    expect(screen.getByText("Granola")).toBeInTheDocument();
    expect(screen.queryByText("Zoom")).not.toBeInTheDocument();
    expect(screen.queryByText("QuickBooks Online")).not.toBeInTheDocument();
    expect(screen.getByTestId("connection-granola")).toBeInTheDocument();
    expect(screen.queryByTestId("connection-zoom")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connection-quickbooks-online")).not.toBeInTheDocument();
  });

  it("shows connected held-out providers with disconnect controls", async () => {
    listConnections.mockResolvedValue({
      connections: [
        {
          provider: "DISCORD",
          status: "READY",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "fresh",
        },
        {
          provider: "HUBSPOT",
          status: "READY",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "fresh",
        },
        {
          provider: "QUICKBOOKS_ONLINE",
          status: "READY",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "fresh",
        },
        {
          provider: "STRIPE",
          status: "READY",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "fresh",
        },
        {
          provider: "ZOOM",
          status: "READY",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "fresh",
        },
      ],
    });

    renderWithProviders(<ConnectionsPage />);

    for (const slug of ["discord", "hubspot", "quickbooks-online", "stripe", "zoom"]) {
      expect(await screen.findByTestId(`connection-${slug}`)).toBeInTheDocument();
      expect(screen.getByTestId(`disconnect-${slug}`)).toBeInTheDocument();
    }
  });

  it("keeps a disconnected held-out provider visible when a row exists so it can reconnect", async () => {
    connectDiscord.mockResolvedValue({
      provider: "DISCORD",
      status: "READY",
      providerConnectionId: "pc-discord",
      brainConnectionId: "brain-discord",
    });
    listConnections.mockResolvedValue({
      connections: [
        {
          provider: "DISCORD",
          status: "NOT_CONNECTED",
          lastSyncedAt: null,
          freshness: "pending",
        },
      ],
    });

    renderWithProviders(<ConnectionsPage />);

    const discord = await screen.findByTestId("connection-discord");
    expect(within(discord).getByText("Discord")).toBeInTheDocument();
    expect(within(discord).getByTestId("connect-discord")).toBeInTheDocument();
    expect(within(discord).queryByTestId("disconnect-discord")).not.toBeInTheDocument();

    fireEvent.click(within(discord).getByTestId("connect-discord"));
    expect(screen.getByRole("dialog", { name: "Connect Discord" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Connect Granola" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId("discord-bot-token-input"), { target: { value: "  bot-token  " } });
    fireEvent.change(screen.getByTestId("discord-guild-ids-input"), { target: { value: " guild-1, guild-2 " } });
    fireEvent.change(screen.getByTestId("discord-channel-ids-input"), { target: { value: " channel-1 " } });
    fireEvent.click(screen.getByTestId("discord-submit"));

    await waitFor(() =>
      expect(connectDiscord).toHaveBeenCalledWith({
        botToken: "bot-token",
        guildIds: ["guild-1", "guild-2"],
        channelIds: ["channel-1"],
      }),
    );
    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(2));
  });

  it("opens a Granola API key modal with setup instructions and submits the pasted key", async () => {
    connectGranola.mockResolvedValue({
      provider: "GRANOLA",
      status: "READY",
      providerConnectionId: "pc-granola",
      brainConnectionId: "brain-granola",
    });
    renderWithProviders(<ConnectionsPage />);

    const granolaRow = await screen.findByTestId("connection-granola");
    fireEvent.click(within(granolaRow).getByRole("button", { name: "Connect" }));

    expect(screen.getByRole("dialog", { name: "Connect Granola" })).toBeInTheDocument();
    expect(screen.getByText("Open the Granola desktop app.")).toBeInTheDocument();
    expect(screen.getByText("Navigate to Settings -> Connectors -> API keys.")).toBeInTheDocument();
    expect(screen.getByText("Click Create new key.")).toBeInTheDocument();
    expect(screen.getByText("Choose the note access scopes the key should include.")).toBeInTheDocument();
    expect(screen.getByText("Click Generate API Key, then paste the grn_ key here.")).toBeInTheDocument();

    const modal = screen.getByRole("dialog", { name: "Connect Granola" });
    expect(within(modal).getByRole("button", { name: "Connect" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Granola API key"), { target: { value: "  grn_test_key  " } });
    expect(within(modal).getByRole("button", { name: "Connect" })).toBeEnabled();
    fireEvent.click(within(modal).getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(connectGranola).toHaveBeenCalledWith({ apiKey: "grn_test_key" }));
    expect(screen.queryByRole("dialog", { name: "Connect Granola" })).not.toBeInTheDocument();
    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(2));
  });

  it("refreshes connection health from the Sync now control", async () => {
    renderWithProviders(<ConnectionsPage />);

    const sync = await screen.findByTestId("sync-gmail");
    fireEvent.click(sync);

    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(2));
  });

  it("filters tools by search", async () => {
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByText("Gmail")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Search tools"), { target: { value: "notes" } });

    expect(screen.queryByText("Gmail")).not.toBeInTheDocument();
    expect(screen.getByText("Notion")).toBeInTheDocument();
    expect(screen.getByText("Reads docs, policies, and operating notes.")).toBeInTheDocument();
  });

  it("connects GitHub through the OAuth authorize route without showing an installation id prompt", async () => {
    renderWithProviders(<ConnectionsPage />);

    await screen.findByTestId("connection-github");
    expect(screen.queryByTestId("github-installation-input")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Connect GitHub" })).not.toBeInTheDocument();

    expect(screen.getByTestId("connect-github")).toHaveAttribute(
      "href",
      "http://localhost:4000/oauth/github/authorize?returnTo=%2Fconnections",
    );
  });

  it("uses the reusable disconnect flow for every connected tool", async () => {
    listConnections.mockResolvedValue({
      connections: [
        {
          provider: "GITHUB",
          status: "READY",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "fresh",
        },
      ],
    });

    renderWithProviders(<ConnectionsPage />);

    const disconnect = await screen.findByTestId("disconnect-github");
    fireEvent.click(disconnect);

    await waitFor(() => {
      expect(disconnectConnection).toHaveBeenCalledWith({ provider: "GITHUB" });
    });
    await waitFor(() => expect(listConnections).toHaveBeenCalledTimes(2));
  });

  it("allows action-required OAuth sources to be disconnected", async () => {
    listConnections.mockResolvedValue({
      connections: [
        {
          provider: "SLACK",
          status: "ACTION_REQUIRED",
          lastSyncedAt: "2026-06-01T12:00:00.000Z",
          freshness: "stale",
        },
      ],
    });

    renderWithProviders(<ConnectionsPage />);

    await waitFor(() => {
      expect(screen.getByTestId("connect-slack")).toHaveTextContent("Reconnect");
    });
    fireEvent.click(screen.getByTestId("disconnect-slack"));

    await waitFor(() => {
      expect(disconnectConnection).toHaveBeenCalledWith({ provider: "SLACK" });
    });
  });

  it("shows Microsoft 365 as a connectable OAuth source", async () => {
    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByTestId("connection-microsoft-365")).toBeInTheDocument();
    expect(screen.getByText("Microsoft 365")).toBeInTheDocument();
    expect(screen.getByText("Reads Microsoft mail, calendar, documents, and Teams context.")).toBeInTheDocument();
    expect(screen.getByTestId("connect-microsoft-365")).toHaveAttribute(
      "href",
      "http://localhost:4000/oauth/microsoft-365/authorize?returnTo=%2Fconnections",
    );
  });

  it("shows the OAuth callback reason when Intercom fails after authorization", async () => {
    window.history.replaceState(
      {},
      "",
      "/connections?oauth=error&reason=OAUTH_PROFILE_FAILED&provider=intercom",
    );

    renderWithProviders(<ConnectionsPage />);

    expect(await screen.findByTestId("oauth-outcome")).toHaveTextContent(
      "Intercom authorization succeeded, but ConnectAI could not read the Intercom workspace profile.",
    );
    expect(window.location.search).toBe("");
  });

  it("renders Paperclip in the roster with the multi-field token connect (parity with the console)", async () => {
    renderWithProviders(<ConnectionsPage />);

    const paperclip = await screen.findByTestId("connection-paperclip");
    expect(within(paperclip).getByText("Paperclip")).toBeInTheDocument();
    expect(within(paperclip).getByText("Issues, comments, and team identities.")).toBeInTheDocument();

    // The form is behind the Connect button (no OAuth href, no fields until opened).
    expect(within(paperclip).getByTestId("connect-paperclip").tagName).toBe("BUTTON");
    expect(screen.queryByTestId("token-field-paperclip-baseUrl")).not.toBeInTheDocument();

    fireEvent.click(within(paperclip).getByTestId("connect-paperclip"));

    expect(screen.getByTestId("token-field-paperclip-baseUrl")).toBeInTheDocument();
    expect(screen.getByTestId("token-field-paperclip-token")).toBeInTheDocument();
    expect(screen.getByTestId("token-field-paperclip-companyId")).toBeInTheDocument();
    // The secret token field is masked; the base-URL/companyId fields are not.
    expect(screen.getByTestId("token-field-paperclip-token")).toHaveAttribute("type", "password");
    expect(screen.getByTestId("token-field-paperclip-baseUrl")).toHaveAttribute("type", "text");
  });

  it("submits all three Paperclip fields (trimmed) as a credentials map and reloads on success", async () => {
    connectWithToken.mockResolvedValue({});
    renderWithProviders(<ConnectionsPage />);

    const paperclip = await screen.findByTestId("connection-paperclip");
    fireEvent.click(within(paperclip).getByTestId("connect-paperclip"));

    fireEvent.change(screen.getByTestId("token-field-paperclip-baseUrl"), {
      target: { value: "  http://100.116.156.44:3100  " },
    });
    fireEvent.change(screen.getByTestId("token-field-paperclip-token"), {
      target: { value: "  pcl-read-token  " },
    });
    fireEvent.change(screen.getByTestId("token-field-paperclip-companyId"), {
      target: { value: "  company-123  " },
    });
    fireEvent.click(screen.getByTestId("token-submit-paperclip"));

    await waitFor(() =>
      expect(connectWithToken).toHaveBeenCalledWith({
        provider: "paperclip",
        credentials: {
          baseUrl: "http://100.116.156.44:3100",
          token: "pcl-read-token",
          companyId: "company-123",
        },
      }),
    );
    // Success closes the dialog and reloads the connection list.
    await waitFor(() => expect(screen.queryByTestId("token-field-paperclip-token")).not.toBeInTheDocument());
    expect(listConnections).toHaveBeenCalledTimes(2);
  });

  it("surfaces the API's classified inline error (a bad base URL is not read as 'token invalid')", async () => {
    // CON-99 contract: a bad base URL returns 422 with a specific message, never a
    // 401 (so no /login bounce) and never the generic token-invalid copy.
    connectWithToken.mockRejectedValue(
      new ApiError(
        "Paperclip base URL must be a full URL with a host or IP and reachable.",
        422,
        "PAPERCLIP_BASE_URL_UNREACHABLE",
      ),
    );
    renderWithProviders(<ConnectionsPage />);

    const paperclip = await screen.findByTestId("connection-paperclip");
    fireEvent.click(within(paperclip).getByTestId("connect-paperclip"));

    fireEvent.change(screen.getByTestId("token-field-paperclip-baseUrl"), { target: { value: "not-a-url" } });
    fireEvent.change(screen.getByTestId("token-field-paperclip-token"), { target: { value: "bad-token" } });
    fireEvent.change(screen.getByTestId("token-field-paperclip-companyId"), { target: { value: "company-123" } });
    fireEvent.click(screen.getByTestId("token-submit-paperclip"));

    const err = await screen.findByTestId("token-error-paperclip");
    expect(err).toHaveTextContent(/must be a full url with a host or ip/i);
    // The form stays open with the inputs preserved so the operator can fix the URL.
    expect(screen.getByTestId("token-field-paperclip-baseUrl")).toBeInTheDocument();
  });
});
