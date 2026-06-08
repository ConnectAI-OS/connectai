// Section 1: the static hero. The MCP server URL + a copy button + how-it-works.
// No API dependency, so this always renders even if the status endpoints are down.
import { CopyButton } from "@/features/connect/CopyButton";
import { codeSurfaceStyle } from "@/features/connect/Snippet";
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
      <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "8px 0" }}>
        <code style={{ flex: 1, padding: "0.6rem 0.8rem", background: "var(--panel-sunken)", border: "1px solid var(--line)", borderRadius: 8, fontFamily: "var(--font-mono)" }}>
          {MCP_URL}
        </code>
        <CopyButton value={MCP_URL} />
      </div>
      <p className="muted">
        Add the server to your client. When it starts, a ConnectAI sign-in window opens; approve
        read-only access for this workspace. Nothing to copy, no token to manage.
      </p>
    </section>
  );
}
