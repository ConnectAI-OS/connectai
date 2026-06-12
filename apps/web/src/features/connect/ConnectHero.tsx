// Section 1: the static hero. The MCP server URL + a copy button + how-it-works.
// No API dependency, so this always renders even if the status endpoints are down.
import { CodeSnippet } from "@connectai/ui";

import { MCP_URL } from "@/features/connect/clientConfigs";

export function ConnectHero() {
  return (
    <section className="onb-card">
      <h2>Connect your AI assistant</h2>
      <p className="lead">
        Point your agent (Claude, Cursor, a custom client) at your ConnectAI information bank. It can
        search and read your connected sources, scoped to this workspace, and synthesize its own
        answers.
      </p>
      <div style={{ margin: "8px 0" }}>
        <CodeSnippet value={MCP_URL} inline testId="hero-mcp-url" />
      </div>
      <p className="muted">
        Add the server to your client. When it starts, a ConnectAI sign-in window opens; approve
        read-only access for this workspace. Nothing to copy, no token to manage.
      </p>
    </section>
  );
}
