// Section 4: the PAT fallback, demoted behind a collapsed disclosure for headless /
// no-browser clients (CI, server cron). On the web, PATs are the ADVANCED fallback
// (OAuth is the primary, tokenless path), so this stays collapsed by default and only
// mounts the token UI when opened.
//
// S14: the mint/list/revoke internals are now the shared @connectai/ui AccessTokensPanel
// (the same component the console Agents page renders), over the web tokens client. This
// section keeps only the web-specific framing: the disclosure + the --header client
// config snippet. No em dashes (CLAUDE.md).
import { useState } from "react";

import { AccessTokensPanel } from "@connectai/ui";

import { Snippet } from "@/features/connect/Snippet";
import { MCP_URL } from "@/features/connect/clientConfigs";
import { webUiClient } from "@/services/uiClient";

const PAT_SNIPPET = `{
  "mcpServers": {
    "connectai-bank": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "${MCP_URL}", "--header", "Authorization:\${AUTH}"],
      "env": { "AUTH": "Bearer <your token>" }
    }
  }
}`;

export function AdvancedTokens() {
  const [open, setOpen] = useState(false);

  return (
    <section className="onb-card">
      <button
        className="btn btn-ghost"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "Hide advanced" : "Advanced: connect a headless client"}
      </button>
      {open ? (
        <div style={{ marginTop: 12 }}>
          <p className="muted">
            For clients that cannot open a browser to sign in (CI jobs, server cron). Create a
            Personal Access Token, then add this to your client config:
          </p>
          <div style={{ marginBottom: 16 }}>
            <Snippet value={PAT_SNIPPET} />
          </div>
          {/* The shared mint/list/revoke UI, same as the self-host console Agents page. */}
          <AccessTokensPanel client={webUiClient} />
        </div>
      ) : null}
    </section>
  );
}
