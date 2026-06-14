/**
 * ConnectionsPage tests (S8 verification, TASK-9; REQ-U3/E2/E3/W2, AC-3). Drives the
 * page with a mocked generated client + a stub UiApiClient (for ConnectionHealth):
 *   - lists connectors with their state (connected / needs-setup);
 *   - an OAuth connector's Add panel shows the EXACT redirect URL ${api}/oauth/<slug>/callback,
 *     copyable (REQ-E2);
 *   - a disconnect on a connected row calls the injected client (REQ-U3);
 *   - an ?oauth=state_mismatch return renders a redirect-mismatch cause naming the
 *     expected callback URL (REQ-W2).
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { UiApiClientProvider, type UiApiClient } from "@connectai/ui";

import ConnectionsPage from "@/features/connections/ConnectionsPage";
import { ApiError, apiBaseUrl } from "@/services/api";

const listConnections = vi.fn();
const connectGranola = vi.fn();
const connectGitHub = vi.fn();
const connectDiscord = vi.fn();
const connectWithToken = vi.fn();
const connectSovereignGoogle = vi.fn();
const connectSovereignMicrosoft = vi.fn();
const listSovereignMicrosoftUsers = vi.fn();
const preflightSovereignGoogle = vi.fn();
const preflightSovereignMicrosoft = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  listConnections: (...a: unknown[]) => listConnections(...a),
  connectGranola: (...a: unknown[]) => connectGranola(...a),
  connectGitHub: (...a: unknown[]) => connectGitHub(...a),
  connectDiscord: (...a: unknown[]) => connectDiscord(...a),
  connectWithToken: (...a: unknown[]) => connectWithToken(...a),
  connectSovereignGoogle: (...a: unknown[]) => connectSovereignGoogle(...a),
  connectSovereignMicrosoft: (...a: unknown[]) => connectSovereignMicrosoft(...a),
  listSovereignMicrosoftUsers: (...a: unknown[]) => listSovereignMicrosoftUsers(...a),
  preflightSovereignGoogle: (...a: unknown[]) => preflightSovereignGoogle(...a),
  preflightSovereignMicrosoft: (...a: unknown[]) => preflightSovereignMicrosoft(...a),
}));

const disconnectConnection = vi.fn().mockResolvedValue({});
const stubClient: UiApiClient = {
  apiBaseUrl,
  disconnectConnection: (p) => disconnectConnection(p),
  // ConnectionsPage does not use these, but the seam now requires them.
  listAccessTokens: async () => [],
  createAccessToken: async (input) => ({ id: "x", label: input.label, token: "cmcp_x" }),
  revokeAccessToken: async () => {},
};

function renderPage() {
  return render(
    <UiApiClientProvider client={stubClient}>
      <ConnectionsPage />
    </UiApiClientProvider>,
  );
}

function connectionsPayload(over: Array<{ provider: string; status: string }> = []) {
  const base = [{ provider: "GMAIL", status: "READY", lastSyncedAt: null, freshness: "fresh" }];
  return { connections: [...base, ...over.map((o) => ({ ...o, lastSyncedAt: null, freshness: "fresh" }))] };
}

describe("ConnectionsPage", () => {
  beforeEach(() => {
    listConnections.mockReset().mockResolvedValue(connectionsPayload());
    connectGranola.mockReset().mockResolvedValue({});
    connectGitHub.mockReset().mockResolvedValue({});
    connectDiscord.mockReset().mockResolvedValue({});
    connectWithToken.mockReset().mockResolvedValue({ provider: "slack", status: "READY", providerConnectionId: "p", brainConnectionId: "b" });
    connectSovereignGoogle.mockReset().mockResolvedValue({ provider: "GMAIL", status: "READY", accountsCreated: 1, providerConnectionIds: ["p"], brainConnectionIds: ["b"] });
    connectSovereignMicrosoft.mockReset().mockResolvedValue({ provider: "MICROSOFT_365", status: "READY", accountsCreated: 1, providerConnectionIds: ["p"], brainConnectionIds: ["b"] });
    listSovereignMicrosoftUsers.mockReset().mockResolvedValue({ users: [{ id: "u1", email: "alice@company.com", displayName: "Alice" }] });
    preflightSovereignGoogle.mockReset();
    preflightSovereignMicrosoft.mockReset();
    disconnectConnection.mockClear();
    // jsdom has no real clipboard; stub it.
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    window.history.replaceState({}, "", "/connections");
  });
  afterEach(() => {
    window.history.replaceState({}, "", "/connections");
  });

  it("lists connectors with their state (connected + needs-setup)", async () => {
    renderPage();
    // Gmail is READY -> connected.
    const gmail = await screen.findByTestId("connection-gmail");
    expect(within(gmail).getByTestId("connection-state-gmail")).toHaveTextContent("connected");
    // Slack is not in the payload -> needs-setup.
    const slack = screen.getByTestId("connection-slack");
    expect(within(slack).getByTestId("connection-state-slack")).toHaveTextContent("needs-setup");
  });

  it("shows the exact OAuth redirect URL to register, copyable (REQ-E2)", async () => {
    renderPage();
    const slack = await screen.findByTestId("connection-slack");
    await userEvent.click(within(slack).getByTestId("add-slack"));
    const url = await screen.findByTestId("redirect-url-slack");
    expect(url).toHaveTextContent(`${apiBaseUrl}/oauth/slack/callback`);
    await userEvent.click(screen.getByTestId("copy-redirect-url-slack"));
    expect((navigator.clipboard.writeText as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(
      `${apiBaseUrl}/oauth/slack/callback`,
    );
  });

  it("disconnects a connected row via the injected client (REQ-U3)", async () => {
    renderPage();
    const gmail = await screen.findByTestId("connection-gmail");
    await userEvent.click(within(gmail).getByTestId("disconnect-gmail"));
    await waitFor(() => expect(disconnectConnection).toHaveBeenCalledWith({ provider: "GMAIL" }));
  });

  it("renders a redirect-mismatch cause naming the expected URL on ?oauth=state_mismatch (REQ-W2)", async () => {
    window.history.replaceState({}, "", "/connections?oauth=state_mismatch&provider=slack");
    renderPage();
    const notice = await screen.findByTestId("oauth-outcome");
    expect(notice).toHaveTextContent(/redirect url mismatch/i);
    expect(notice).toHaveTextContent(`${apiBaseUrl}/oauth/slack/callback`);
    // A11Y (test-4): a connect FAILURE is role="alert" so a screen reader is notified.
    expect(notice).toHaveAttribute("role", "alert");
  });

  // -- test-1: list-load failure renders the alert (plain cause) + Retry refetches ---
  it("renders the list-load failure alert (plain cause, not a stack) and Retry refetches", async () => {
    listConnections.mockReset().mockRejectedValueOnce(
      new ApiError("Could not reach the API", 503, "upstream_unavailable"),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not reach the API");
    // The plain cause is shown, never a stack trace.
    expect(alert.textContent ?? "").not.toMatch(/\bat \w+.*\(/);

    // Retry refetches: the next call resolves, the list renders, the alert clears.
    listConnections.mockResolvedValue(connectionsPayload());
    await userEvent.click(screen.getByTestId("connections-retry"));
    await screen.findByTestId("connection-gmail");
    expect(listConnections).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("falls back to a generic message when a non-ApiError rejects the list load", async () => {
    listConnections.mockReset().mockRejectedValueOnce(new Error("network blip"));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/could not read your connections/i);
  });

  // -- test-2: ?oauth=success renders the success Alert AND flips the row to connected -
  it("renders the success Alert and reloads so the row flips to connected on ?oauth=success", async () => {
    // First load: Slack not connected. The success reload: Slack now READY.
    listConnections
      .mockReset()
      .mockResolvedValueOnce(connectionsPayload())
      .mockResolvedValue(connectionsPayload([{ provider: "SLACK", status: "READY" }]));
    window.history.replaceState({}, "", "/connections?oauth=success&provider=slack");
    renderPage();

    const notice = await screen.findByTestId("oauth-outcome");
    expect(notice).toHaveTextContent(/connected\. connectai is deriving/i);
    // A11Y (test-4): success is announced politely (role=status, aria-live=polite).
    expect(notice).toHaveAttribute("role", "status");
    expect(notice).toHaveAttribute("aria-live", "polite");

    // The reload flips Slack's row to connected.
    await waitFor(() => {
      const slack = screen.getByTestId("connection-slack");
      expect(within(slack).getByTestId("connection-state-slack")).toHaveTextContent("connected");
    });
  });

  it("coerces an unknown ?oauth= value to the generic error message", async () => {
    window.history.replaceState({}, "", "/connections?oauth=garbage-value");
    renderPage();
    const notice = await screen.findByTestId("oauth-outcome");
    expect(notice).toHaveTextContent(/something went wrong completing the connection/i);
    expect(notice).toHaveAttribute("role", "alert");
  });

  // -- test-3: the non-OAuth KeyConnect paste-form (guard / connect+trim / error) -----
  it("KeyConnect (Granola): empty submit shows the guard, a key calls connectGranola trimmed and closes the panel", async () => {
    renderPage();
    const granola = await screen.findByTestId("connection-granola");
    await userEvent.click(within(granola).getByTestId("add-granola"));

    // Empty submit -> the guard text, no call.
    await userEvent.click(screen.getByTestId("connect-granola"));
    expect(await screen.findByText(/enter your granola api key first/i)).toBeInTheDocument();
    expect(connectGranola).not.toHaveBeenCalled();

    // A key (with surrounding whitespace) -> connectGranola called with the trimmed value.
    await userEvent.type(screen.getByTestId("key-input-granola"), "  grn_secret123  ");
    await userEvent.click(screen.getByTestId("connect-granola"));
    await waitFor(() => expect(connectGranola).toHaveBeenCalledWith({ apiKey: "grn_secret123" }));
    // The panel closes after a successful connect.
    await waitFor(() => expect(screen.queryByTestId("key-input-granola")).not.toBeInTheDocument());
  });

  it("KeyConnect (GitHub): a rejecting submit shows the named error and keeps the panel open", async () => {
    connectGitHub.mockReset().mockRejectedValueOnce(
      new ApiError("Installation id not found", 404, "not_found"),
    );
    renderPage();
    const github = await screen.findByTestId("connection-github");
    await userEvent.click(within(github).getByTestId("add-github"));

    await userEvent.type(screen.getByTestId("key-input-github"), "12345");
    await userEvent.click(screen.getByTestId("connect-github"));

    expect(await screen.findByText(/installation id not found/i)).toBeInTheDocument();
    // The panel stays open so the operator can correct the value.
    expect(screen.getByTestId("key-input-github")).toBeInTheDocument();
  });

  // -- race-2: the Sync label is tied to the reload promise, not a flat 600ms timer ---
  it("clears the Sync label when the reload RESOLVES (not a decoupled timer)", async () => {
    // Hold the sync reload open, then release it; the label clears on resolve.
    let release: () => void = () => undefined;
    renderPage();
    const gmail = await screen.findByTestId("connection-gmail");

    listConnections.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(connectionsPayload());
        }),
    );

    await userEvent.click(within(gmail).getByTestId("sync-gmail"));
    // While the reload is in flight the button reads "Syncing...".
    await waitFor(() => expect(screen.getByTestId("sync-gmail")).toHaveTextContent("Syncing..."));

    release();
    // It clears only once the reload actually resolves.
    await waitFor(() => expect(screen.getByTestId("sync-gmail")).toHaveTextContent("Sync now"));
  });

  // -- CON-35 / Option D: BYO token paste -------------------------------------------
  it("token flow (Slack, single field): switching method then pasting calls connectWithToken with the trimmed token", async () => {
    renderPage();
    const slack = await screen.findByTestId("connection-slack");
    await userEvent.click(within(slack).getByTestId("add-slack"));
    // Switch from the default OAuth method to the token paste method.
    await userEvent.click(within(slack).getByTestId("method-slack-token"));

    await userEvent.type(screen.getByTestId("token-field-slack-token"), "  xoxb-abc  ");
    await userEvent.click(screen.getByTestId("token-submit-slack"));
    await waitFor(() => expect(connectWithToken).toHaveBeenCalledWith({ provider: "slack", token: "xoxb-abc" }));
    // The panel closes after a successful validate-and-connect.
    await waitFor(() => expect(screen.queryByTestId("token-field-slack-token")).not.toBeInTheDocument());
  });

  it("token flow (Jira, multi field): sends a credentials map; a failed live validate is surfaced inline", async () => {
    connectWithToken.mockReset().mockRejectedValueOnce(new ApiError("Invalid Jira credentials", 400, "validate_failed"));
    renderPage();
    const jira = await screen.findByTestId("connection-jira");
    await userEvent.click(within(jira).getByTestId("add-jira"));
    await userEvent.click(within(jira).getByTestId("method-jira-token"));

    await userEvent.type(screen.getByTestId("token-field-jira-email"), "me@co.com");
    await userEvent.type(screen.getByTestId("token-field-jira-apiToken"), "tok123");
    await userEvent.type(screen.getByTestId("token-field-jira-siteUrl"), "https://co.atlassian.net");
    await userEvent.click(screen.getByTestId("token-submit-jira"));

    await waitFor(() =>
      expect(connectWithToken).toHaveBeenCalledWith({
        provider: "jira",
        credentials: { email: "me@co.com", apiToken: "tok123", siteUrl: "https://co.atlassian.net" },
      }),
    );
    // The live-validate failure shows inline and the panel stays open to correct.
    expect(await screen.findByTestId("token-error-jira")).toHaveTextContent(/invalid jira credentials/i);
    expect(screen.getByTestId("token-field-jira-email")).toBeInTheDocument();
  });

  // -- CON-79 / CON-78: Paperclip BYO read token (base URL + token + companyId) -------
  it("token flow (Paperclip): single-method card opens straight to the form, sends base URL + token + companyId", async () => {
    renderPage();
    const paperclip = await screen.findByTestId("connection-paperclip");
    // Paperclip offers only the token method, so Add opens the form directly (no switcher).
    await userEvent.click(within(paperclip).getByTestId("add-paperclip"));
    expect(within(paperclip).queryByTestId("method-paperclip")).not.toBeInTheDocument();

    await userEvent.type(screen.getByTestId("token-field-paperclip-baseUrl"), "  http://100.116.156.44:3100  ");
    await userEvent.type(screen.getByTestId("token-field-paperclip-token"), "  pcl-read-token  ");
    await userEvent.type(screen.getByTestId("token-field-paperclip-companyId"), "  company-123  ");
    await userEvent.click(screen.getByTestId("token-submit-paperclip"));

    await waitFor(() =>
      expect(connectWithToken).toHaveBeenCalledWith({
        provider: "paperclip",
        credentials: { baseUrl: "http://100.116.156.44:3100", token: "pcl-read-token", companyId: "company-123" },
      }),
    );
    // The panel closes after a successful validate-and-connect.
    await waitFor(() => expect(screen.queryByTestId("token-field-paperclip-token")).not.toBeInTheDocument());
  });

  it("token flow (Paperclip): a bad base URL / token surfaces the real backend error inline, panel stays open", async () => {
    connectWithToken
      .mockReset()
      .mockRejectedValueOnce(
        new ApiError(
          "The Paperclip base URL must be a full URL with a host or IP (e.g. http://100.116.156.44:3100).",
          400,
          "PAPERCLIP_BASE_URL_INVALID",
        ),
      );
    renderPage();
    const paperclip = await screen.findByTestId("connection-paperclip");
    await userEvent.click(within(paperclip).getByTestId("add-paperclip"));

    await userEvent.type(screen.getByTestId("token-field-paperclip-baseUrl"), "not-a-url");
    await userEvent.type(screen.getByTestId("token-field-paperclip-token"), "bad-token");
    await userEvent.type(screen.getByTestId("token-field-paperclip-companyId"), "company-123");
    await userEvent.click(screen.getByTestId("token-submit-paperclip"));

    // CON-60 pattern: the real backend provider error renders inline, not a silent failure.
    expect(await screen.findByTestId("token-error-paperclip")).toHaveTextContent(/must be a full url with a host or ip/i);
    // The panel stays open so the operator can correct and retry.
    expect(screen.getByTestId("token-field-paperclip-baseUrl")).toBeInTheDocument();
  });

  // -- CON-35 / Option E (Google): service-account key + DWD + subjects --------------
  it("sovereign Google: uploading the SA key reveals the client id + scopes, then connect sends key + subjects", async () => {
    renderPage();
    const gcal = await screen.findByTestId("connection-google-calendar");
    await userEvent.click(within(gcal).getByTestId("add-google-calendar"));
    await userEvent.click(within(gcal).getByTestId("method-google-calendar-sovereign-google"));

    const saKey = { type: "service_account", client_email: "svc@proj.iam.gserviceaccount.com", client_id: "12345-clientid" };
    const file = new File([JSON.stringify(saKey)], "key.json", { type: "application/json" });
    await userEvent.upload(screen.getByTestId("sa-upload-google-calendar"), file);

    // The DWD client id is surfaced for the Google Admin grant.
    expect(await screen.findByTestId("sa-clientid-google-calendar")).toHaveTextContent("12345-clientid");

    await userEvent.type(screen.getByTestId("sa-subjects-google-calendar"), "alice@company.com, bob@company.com");
    await userEvent.click(screen.getByTestId("sovereign-google-submit-google-calendar"));

    await waitFor(() =>
      expect(connectSovereignGoogle).toHaveBeenCalledWith({
        serviceAccountKey: saKey,
        subjects: ["alice@company.com", "bob@company.com"],
      }),
    );
  });

  it("sovereign Google: a non-service-account JSON is rejected before any connect call", async () => {
    renderPage();
    // Google Calendar is not in the base payload -> not connected, Add panel available.
    const gcal = await screen.findByTestId("connection-google-calendar");
    await userEvent.click(within(gcal).getByTestId("add-google-calendar"));
    await userEvent.click(within(gcal).getByTestId("method-google-calendar-sovereign-google"));

    const bad = new File([JSON.stringify({ hello: "world" })], "bad.json", { type: "application/json" });
    await userEvent.upload(screen.getByTestId("sa-upload-google-calendar"), bad);

    expect(await screen.findByTestId("sovereign-google-error-google-calendar")).toHaveTextContent(/service-account/i);
    await userEvent.click(screen.getByTestId("sovereign-google-submit-google-calendar"));
    expect(connectSovereignGoogle).not.toHaveBeenCalled();
  });

  // -- CON-35 / Option E (Microsoft): tenant app + user enumeration + selection ------
  it("sovereign Microsoft: load users, select one, then connect sends the app creds + userIds", async () => {
    renderPage();
    const ms = await screen.findByTestId("connection-microsoft-365");
    await userEvent.click(within(ms).getByTestId("add-microsoft-365"));
    await userEvent.click(within(ms).getByTestId("method-microsoft-365-sovereign-microsoft"));

    await userEvent.type(screen.getByTestId("ms-tenant-microsoft-365"), "tenant-1");
    await userEvent.type(screen.getByTestId("ms-client-microsoft-365"), "client-1");
    await userEvent.type(screen.getByTestId("ms-secret-microsoft-365"), "secret-1");

    await userEvent.click(screen.getByTestId("ms-load-users-microsoft-365"));
    await waitFor(() =>
      expect(listSovereignMicrosoftUsers).toHaveBeenCalledWith({
        tenantId: "tenant-1",
        clientId: "client-1",
        clientSecret: "secret-1",
      }),
    );

    await userEvent.click(await screen.findByTestId("ms-user-microsoft-365-u1"));
    await userEvent.click(screen.getByTestId("sovereign-ms-submit-microsoft-365"));

    await waitFor(() =>
      expect(connectSovereignMicrosoft).toHaveBeenCalledWith({
        tenantId: "tenant-1",
        clientId: "client-1",
        clientSecret: "secret-1",
        userIds: ["u1"],
      }),
    );
  });

  it("sovereign Microsoft: connecting with no user selected shows the guard, no call", async () => {
    renderPage();
    const ms = await screen.findByTestId("connection-microsoft-365");
    await userEvent.click(within(ms).getByTestId("add-microsoft-365"));
    await userEvent.click(within(ms).getByTestId("method-microsoft-365-sovereign-microsoft"));

    await userEvent.type(screen.getByTestId("ms-tenant-microsoft-365"), "tenant-1");
    await userEvent.type(screen.getByTestId("ms-client-microsoft-365"), "client-1");
    await userEvent.type(screen.getByTestId("ms-secret-microsoft-365"), "secret-1");
    await userEvent.click(screen.getByTestId("sovereign-ms-submit-microsoft-365"));

    expect(await screen.findByTestId("sovereign-ms-error-microsoft-365")).toHaveTextContent(/select at least one user/i);
    expect(connectSovereignMicrosoft).not.toHaveBeenCalled();
  });

  // -- CON-74: sovereign-connect self-test (preflight) ------------------------------

  // Open the Google Calendar sovereign-google form with a valid SA key + subjects loaded.
  async function openGoogleSovereign() {
    const gcal = await screen.findByTestId("connection-google-calendar");
    await userEvent.click(within(gcal).getByTestId("add-google-calendar"));
    await userEvent.click(within(gcal).getByTestId("method-google-calendar-sovereign-google"));
    const saKey = { type: "service_account", client_email: "svc@proj.iam.gserviceaccount.com", client_id: "cid" };
    const file = new File([JSON.stringify(saKey)], "key.json", { type: "application/json" });
    await userEvent.upload(screen.getByTestId("sa-upload-google-calendar"), file);
    await screen.findByTestId("sa-clientid-google-calendar");
    await userEvent.type(screen.getByTestId("sa-subjects-google-calendar"), "alice@company.com, bob@company.com");
    return saKey;
  }

  it("Google self-test: passes the first subject, renders the ok:true summary + PASS rows", async () => {
    preflightSovereignGoogle.mockResolvedValue({
      provider: "GMAIL",
      ok: true,
      subject: "alice@company.com",
      checks: [
        { id: "key", label: "Service-account key", status: "PASS", message: "Key parsed and authenticated." },
        { id: "dwd", label: "Domain-wide delegation", status: "PASS", message: "Impersonation succeeded." },
      ],
    });
    renderPage();
    await openGoogleSovereign();
    await userEvent.click(screen.getByTestId("preflight-google-google-calendar"));

    // The first subject is used (single-subject preflight contract).
    await waitFor(() =>
      expect(preflightSovereignGoogle).toHaveBeenCalledWith(
        { serviceAccountKey: expect.objectContaining({ type: "service_account" }), subject: "alice@company.com" },
        expect.objectContaining({ signal: expect.anything() }),
      ),
    );
    const summary = await screen.findByTestId("preflight-google-google-calendar-summary");
    expect(summary).toHaveTextContent(/connection verified for alice@company\.com/i);
    expect(screen.getByTestId("preflight-google-google-calendar-check-dwd")).toHaveTextContent(/impersonation succeeded/i);
    // The button offers a re-run after a result.
    expect(screen.getByTestId("preflight-google-google-calendar")).toHaveTextContent(/re-run self-test/i);
    // The credential is never echoed back into the report DOM.
    expect(summary.closest("[data-testid='preflight-google-google-calendar-region']")?.textContent ?? "").not.toContain(
      "svc@proj.iam.gserviceaccount.com",
    );
  });

  it("Google self-test: a 200 ok:false renders the actionable remediation (not an error toast)", async () => {
    preflightSovereignGoogle.mockResolvedValue({
      provider: "GMAIL",
      ok: false,
      subject: "alice@company.com",
      checks: [
        { id: "key", label: "Service-account key", status: "PASS", message: "Key parsed." },
        {
          id: "dwd",
          label: "Domain-wide delegation",
          status: "FAIL",
          code: "DWD_SCOPE_MISSING",
          message: "Impersonation was refused for gmail.readonly.",
          remediation: "In Google Admin, grant client id cid the scope https://www.googleapis.com/auth/gmail.readonly.",
        },
      ],
    });
    renderPage();
    await openGoogleSovereign();
    await userEvent.click(screen.getByTestId("preflight-google-google-calendar"));

    const summary = await screen.findByTestId("preflight-google-google-calendar-summary");
    expect(summary).toHaveTextContent(/found problems/i);
    // It is NOT routed to the request-error alert.
    expect(screen.queryByTestId("preflight-google-google-calendar-error")).not.toBeInTheDocument();
    // The load-bearing remediation is visible inline.
    const fail = screen.getByTestId("preflight-google-google-calendar-check-dwd");
    expect(fail).toHaveAttribute("data-status", "FAIL");
    expect(within(fail).getByTestId("preflight-google-google-calendar-check-dwd-remediation")).toHaveTextContent(
      /grant client id cid the scope/i,
    );
  });

  it("Google self-test: a 400 malformed request renders the request-error alert (distinct from ok:false)", async () => {
    preflightSovereignGoogle.mockRejectedValueOnce(new ApiError("Malformed service-account key", 400, "bad_request"));
    renderPage();
    await openGoogleSovereign();
    await userEvent.click(screen.getByTestId("preflight-google-google-calendar"));

    const err = await screen.findByTestId("preflight-google-google-calendar-error");
    expect(err).toHaveTextContent(/malformed service-account key/i);
    expect(err).toHaveAttribute("role", "alert");
    expect(screen.queryByTestId("preflight-google-google-calendar-summary")).not.toBeInTheDocument();
  });

  it("Google self-test: an empty checks array shows the defensive fallback", async () => {
    preflightSovereignGoogle.mockResolvedValue({ provider: "GMAIL", ok: true, subject: "alice@company.com", checks: [] });
    renderPage();
    await openGoogleSovereign();
    await userEvent.click(screen.getByTestId("preflight-google-google-calendar"));
    expect(await screen.findByTestId("preflight-google-google-calendar-empty")).toHaveTextContent(/returned no checks/i);
  });

  it("Microsoft self-test: passes the first selected user id; ok:false renders the consent remediation", async () => {
    preflightSovereignMicrosoft.mockResolvedValue({
      provider: "MICROSOFT_365",
      ok: false,
      subject: "u1",
      checks: [
        {
          id: "mail",
          label: "Mail.Read application permission",
          status: "FAIL",
          code: "CONSENT_MISSING",
          message: "Graph returned 403 reading the mailbox.",
          remediation: "Admin-consent the Mail.Read application permission in Entra, then re-run.",
        },
      ],
    });
    renderPage();
    const ms = await screen.findByTestId("connection-microsoft-365");
    await userEvent.click(within(ms).getByTestId("add-microsoft-365"));
    await userEvent.click(within(ms).getByTestId("method-microsoft-365-sovereign-microsoft"));
    await userEvent.type(screen.getByTestId("ms-tenant-microsoft-365"), "tenant-1");
    await userEvent.type(screen.getByTestId("ms-client-microsoft-365"), "client-1");
    await userEvent.type(screen.getByTestId("ms-secret-microsoft-365"), "secret-1");
    await userEvent.click(screen.getByTestId("ms-load-users-microsoft-365"));
    await userEvent.click(await screen.findByTestId("ms-user-microsoft-365-u1"));
    await userEvent.click(screen.getByTestId("preflight-ms-microsoft-365"));

    await waitFor(() =>
      expect(preflightSovereignMicrosoft).toHaveBeenCalledWith(
        { tenantId: "tenant-1", clientId: "client-1", clientSecret: "secret-1", userId: "u1" },
        expect.objectContaining({ signal: expect.anything() }),
      ),
    );
    expect(await screen.findByTestId("preflight-ms-microsoft-365-summary")).toHaveTextContent(/found problems/i);
    expect(screen.getByTestId("preflight-ms-microsoft-365-check-mail-remediation")).toHaveTextContent(
      /admin-consent the mail\.read/i,
    );
  });

  it("Microsoft self-test: the Test button is disabled until a user is selected", async () => {
    renderPage();
    const ms = await screen.findByTestId("connection-microsoft-365");
    await userEvent.click(within(ms).getByTestId("add-microsoft-365"));
    await userEvent.click(within(ms).getByTestId("method-microsoft-365-sovereign-microsoft"));
    await userEvent.type(screen.getByTestId("ms-tenant-microsoft-365"), "tenant-1");
    await userEvent.type(screen.getByTestId("ms-client-microsoft-365"), "client-1");
    await userEvent.type(screen.getByTestId("ms-secret-microsoft-365"), "secret-1");
    // No user selected yet -> disabled, no call possible.
    expect(screen.getByTestId("preflight-ms-microsoft-365")).toBeDisabled();
    await userEvent.click(screen.getByTestId("ms-load-users-microsoft-365"));
    await userEvent.click(await screen.findByTestId("ms-user-microsoft-365-u1"));
    expect(screen.getByTestId("preflight-ms-microsoft-365")).toBeEnabled();
  });
});
