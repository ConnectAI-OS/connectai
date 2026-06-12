# Feasibility: ConnectAI brain as the knowledge base for a Paperclip-orchestrated agent company

> Research 2026-06-11 (issue [#239](https://github.com/joi-fairshare/connectai/issues/239)). Verdict: **YES, and it is the intended architecture.** No em dashes (CLAUDE.md).

## The two layers are complementary and both MCP-native

### ConnectAI = the knowledge / context substrate (READ)

- MCP server at `POST /mcp` (JSON-RPC 2.0, HTTP-streamable, stateless). Code: `apps/api/src/routes/mcp/`.
- **7 read-only tools** (all `readOnlyHint`, workspace-scoped server-side via the authenticated principal, never a tool arg):
  `ask`, `search`, `get_entity`, `query_facts`, `whats_changed`, `structured_query`, `list_sources`.
- **Auth:** `cmcp_` PAT via `Authorization: Bearer` (scope `mcp:bank.read`), minted / listed / revoked on the `/connect` "Agents" page (`apps/web/src/features/connect/AdvancedTokens.tsx`). Full **OAuth 2.1** (Authorization Code + PKCE, RFC 9728/8414 discovery) also exists but ships dark (`MCP_OAUTH_ENABLED=true`).
- Standard MCP client config works: Claude Desktop / Claude Code / Cursor / VS Code / `mcp-remote` bridge.

### Paperclip (paperclip.ing) = the agent orchestration layer (MANAGE + ACT)

- Open-source (MIT), Node + React, self-host. Models a team of agents as a company: org chart, roles, missions, tickets/issues, approvals, budgets/costs.
- **"Bring your own agent, any runtime: if it can receive a heartbeat, it's hired"** — lists Claude Code, Codex, Cursor, Bash. Agents wake on a schedule, pick up tickets, act. Uses `.claude/skills` / `AGENTS.md`.
- Has its **own** MCP server (`@paperclipai/mcp-server`, PyPI `paperclip-mcp`, `uvx`) exposing its REST API to drive the org: `list_issues`, `create_issue`, `update_issue`, `approve`, `get_cost_summary`, etc.

## The integration is configuration, not code

A Paperclip agent IS a normal Claude Code session driven by tickets, so it can hold its own MCP servers. Give that agent runtime two MCP servers:

```
   connectors (Gmail, Slack, Linear, HubSpot, Stripe...)
            |  ingest
            v
   ConnectAI brain --MCP (read context)--+
                                         v
                              +----> Agent runtime (local Claude app / Claude Code)
   Paperclip --MCP (tickets,  |      - Paperclip hands it a ticket
   approvals, costs)----------+      - agent queries the BRAIN for grounded context
                                     - agent acts (send email, update issue, ...)
```

When Paperclip dispatches "draft the Acme Q3 renewal," the agent asks the brain ("what do we know about Acme: last call, open blockers, contract terms, support tickets"), gets a grounded cross-functional answer, then acts (via Gmail send / Paperclip MCP to update the ticket). **Brain = context (read); Paperclip + action tools = orchestration/action.** This is exactly the founder's "level 2 agent management."

### Demo wiring (PAT path, simplest for local)

1. `make selfhost` (ConnectAI) with Ollama inference + 1024-dim embeddings.
2. Mint a `cmcp_` PAT on `/connect`.
3. Add ConnectAI's `/mcp` to the agent's MCP config alongside Paperclip's, e.g.:
   ```json
   {
     "mcpServers": {
       "connectai-brain": {
         "command": "npx",
         "args": ["-y", "mcp-remote", "http://localhost:<api>/mcp",
                  "--header", "Authorization:Bearer cmcp_YOUR_TOKEN"]
       },
       "paperclip": { "command": "uvx", "args": ["paperclip-mcp"] }
     }
   }
   ```
4. Run the agent under Paperclip's heartbeat so it picks up tickets.

## Open question (resolve in S5, not a blocker)

Paperclip's exact heartbeat / ticket-pickup contract for a Claude-Code runtime is thinly documented publicly. We resolve it by reading the Paperclip repo (`paperclipai/paperclip`) at build time: how an agent registers, how it receives a ticket, and where the per-agent MCP config is injected.

## Why this drives the data design

The brain is only as valuable to agents as the substrate beneath it. The demo requires synthetic data that is **interconnected across all 10 connectors** (same people / deals / projects recurring), ingested through the **real pipeline** so `ask` / `search` / `structured_query` / facts all resolve. That is the rest of this epic (`EXECUTION_PLAN.md`, `COMPANY_BIBLE.md`).
