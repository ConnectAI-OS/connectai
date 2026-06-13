# Connect your agents: ConnectAI brain + Paperclip (level-2 agent management)

> The wiring for the "run a company with agents" demo. A local Claude agent holds TWO MCP servers: the
> ConnectAI brain (read context) and Paperclip (orchestration). The agent reads a Paperclip ticket,
> asks the brain for cross-functional context, then acts. No em dashes (CLAUDE.md).

## The shape (proven half + wiring half)

```
   connectors (Gmail, Slack, Linear, HubSpot, Stripe ...)  --ingest-->  ConnectAI brain
                                                                              |
                                                          MCP (read: ask/search/list_sources)
                                                                              v
   Paperclip --MCP (tickets / approvals / costs)-->  Claude agent (holds BOTH MCP servers)
                                                          - reads its Paperclip ticket
                                                          - asks the brain for grounded context
                                                          - acts (comment/update the ticket, draft, etc.)
```

- **ConnectAI brain MCP (proven, `scripts/dev/demo-seed/prove-mcp-agent.ts`):** `POST /mcp`, `cmcp_` PAT,
  7 read-only tools (`ask`, `search`, `get_entity`, `query_facts`, `whats_changed`, `structured_query`,
  `list_sources`). Verified end to end against the running self-host API over the seeded AsterOps data:
  `search` returns cross-functional passages across 7 providers; `list_sources` returns all 10 connected
  sources; revoke -> 401.
- **Paperclip MCP (`paperclip-mcp`):** `uvx paperclip-mcp`, tools `list_issues` / `get_issue` /
  `comment_on_issue` / `update_issue` / `checkout_issue` / `invoke_agent_heartbeat` / `approve` /
  `get_cost_summary`. This is the org-management surface.

The agent self-drives the loop through these two MCP servers; it does not need any custom glue.

## Step 1: mint a brain PAT

Console `/connect` page (Agents -> mint a read-only token), or headless:

```
DATABASE_URL=postgresql://connectai:change-me-postgres@localhost:5432/connectai \
NODE_ENV=development npx tsx scripts/dev/demo-seed/prove-mcp-agent.ts   # prints + uses a cmcp_ PAT
```

Copy a `cmcp_...` token.

## Step 2: configure the Claude agent with BOTH MCP servers

`claude_desktop_config.json` (or a Claude Code `.mcp.json`):

```json
{
  "mcpServers": {
    "connectai-brain": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:4000/mcp",
               "--header", "Authorization:Bearer cmcp_YOUR_TOKEN"]
    },
    "paperclip": {
      "command": "uvx",
      "args": ["paperclip-mcp@latest", "--transport", "stdio"],
      "env": {
        "PAPERCLIP_BASE_URL": "http://localhost:3100/api",
        "PAPERCLIP_COMPANY_ID": "your_company_uuid",
        "PAPERCLIP_API_KEY": "your_paperclip_api_key"
      }
    }
  }
}
```

(`mcp-remote` bridges the brain's HTTP+bearer MCP into a stdio client. The brain also speaks OAuth 2.1
when `MCP_OAUTH_ENABLED=true`, for clients that prefer the hero path over a PAT.)

## Step 3: the demo loop

1. In Paperclip, create a ticket for the Sales agent: "Draft the Acme Q3 renewal email."
2. The Claude agent (working that ticket) reads it via `get_issue`, then asks the brain:
   > "What do I need to know to close the Acme renewal?"
   The brain answers grounded + cited (Acme renewal is $48k contract-sent, gated on the enterprise SSO
   fix per the QBR, with an open Acme support ticket), citing Gmail + Slack + HubSpot + Granola.
3. The agent drafts the renewal email using that cross-functional context and `comment_on_issue`s it back.

The five seeded scenarios (`prove-scenarios.ts`) are exactly the context-questions the role agents ask
the brain (Sales / Support / Eng / Finance / CEO).

## Local-model configuration (load-bearing, see S4_FINDINGS.md)

The brain's `ask` quality depends on the compose model. The query router always runs the bounded agent
loop, so live `ask` rests on the compose (TEXT) model. The default local `qwen3.5` is pipeline-proof only
(`search` / retrieval is reliable) but not strong enough to drive the agentic loop. For a reliable `ask`,
run one self-host-legal capable path (CON-40 decision; never ConnectAI's hosted gateway):
- a larger LOCAL model (e.g. `qwen2.5:32b`) pinned via `OLLAMA_MODEL`, or
- a BYO own-endpoint model (`COBRAIN_INFERENCE_PROVIDER=byo` + your own OpenAI-compatible TEXT endpoint).
Keep Ollama `mxbai-embed-large` for embeddings. `search` is reliable regardless; only `ask` needs the
capable model.

## Open item (deeper integration, deferred)

Paperclip's NATIVE heartbeat adapter (auto-dispatching a ticket into a Claude-Code agent process via its
DB-backed wakeup queue + skill loading) lives in Paperclip's `doc/DEVELOPING.md` / `cli` + `server`
packages, not its README. The MCP-poll pattern above (the agent uses `list_issues` to find work and acts)
delivers the demo without it; wiring Paperclip's native adapter to spawn a Claude-Code runtime per ticket
is the S5b follow-up for hands-off orchestration.
