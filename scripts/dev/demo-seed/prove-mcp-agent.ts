// S5: prove the BRAIN MCP server as an external agent's interface, end to end against the RUNNING
// self-host API (http://localhost:4000/mcp) over the seeded AsterOps workspace. This is the ConnectAI
// half of "level 2 agent management": a Paperclip-dispatched Claude agent mints a cmcp_ PAT and queries
// the brain over MCP for the cross-functional context it needs.
//
// Proves (deterministic tools, no flaky compose; the compose `ask` quality is proven in
// prove-scenarios.ts / S4_FINDINGS.md):
//   1. mint a cmcp_ PAT -> bearer authorizes a real JSON-RPC tools/call at /mcp,
//   2. tools/list -> the read-only tool catalog (search / ask / list_sources / ...),
//   3. tools/call search -> RAW cross-functional passages from the seeded substrate,
//   4. tools/call list_sources -> the 10 connected sources,
//   5. revoke the PAT -> the same bearer is denied 401.
//
// RUN (self-host stack up: api on :4000 with the seeded DB):
//   DATABASE_URL=postgresql://connectai:change-me-postgres@localhost:5432/connectai \
//   NODE_ENV=development npx tsx scripts/dev/demo-seed/prove-mcp-agent.ts
// No em dashes (CLAUDE.md).
import "./demo-env.js";
import { prisma, runWithWorkspace } from "@connectai/database";
import { mintPat, revokePat } from "../../../apps/api/src/routes/mcp/oauth/pat.js";

import { DEMO_WORKSPACE_ID } from "./effects.js";

const MCP_URL = process.env["MCP_URL"] ?? "http://localhost:4000/mcp";
const DEMO_USER_SUBJECT = "demo-agent-subject";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: string): void {
  if (ok) pass++;
  else fail++;
  console.log(`\n[${ok ? "PASS" : "FAIL"}] ${name}\n  ${detail.replace(/\n/g, "\n  ")}`);
}

async function ensureDemoUser(): Promise<string> {
  return runWithWorkspace(DEMO_WORKSPACE_ID, async () => {
    const existing = await prisma.user.findFirst({
      where: { workspaceId: DEMO_WORKSPACE_ID, authSubjectId: DEMO_USER_SUBJECT },
      select: { id: true },
    });
    if (existing) return existing.id;
    const u = await prisma.user.create({
      data: { workspaceId: DEMO_WORKSPACE_ID, authSubjectId: DEMO_USER_SUBJECT, email: "agent@asterops.example", role: "OWNER" },
      select: { id: true },
    });
    return u.id;
  });
}

async function rpc(token: string, id: number, method: string, params?: unknown): Promise<{ status: number; body: unknown }> {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }),
  });
  const text = await res.text();
  // The streamable-HTTP server may answer as JSON or as a single SSE `data:` line.
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    if (line) body = JSON.parse(line.slice(5).trim());
  }
  return { status: res.status, body };
}

function result(body: unknown): Record<string, unknown> {
  return ((body as { result?: Record<string, unknown> })?.result ?? {}) as Record<string, unknown>;
}
function structured(body: unknown): Record<string, unknown> {
  return (result(body)["structuredContent"] as Record<string, unknown>) ?? {};
}

async function main(): Promise<void> {
  const userId = await ensureDemoUser();
  const { id: patId, token } = await mintPat(prisma, { workspaceId: DEMO_WORKSPACE_ID, userId, label: "s5-agent-proof" });
  check("mint a cmcp_ PAT for the demo workspace", token.startsWith("cmcp_"), `token prefix: ${token.slice(0, 8)}...`);

  // 1. tools/list -> the read-only catalog.
  const list = await rpc(token, 1, "tools/list");
  const tools = (result(list.body)["tools"] as Array<{ name: string }>) ?? [];
  const names = tools.map((t) => t.name);
  check(
    "tools/list authorizes with the PAT and returns the read-only tool catalog",
    list.status === 200 && names.includes("search") && names.includes("ask") && names.includes("list_sources"),
    `status=${list.status} tools=[${names.join(", ")}]`,
  );

  // 2. search -> raw cross-functional passages from the seeded substrate.
  const search = await rpc(token, 2, "tools/call", { name: "search", arguments: { query: "what is blocking the mobile app launch", topK: 8 } });
  const passages = (structured(search.body)["passages"] as Array<{ sourceType?: string; text?: string }>) ?? [];
  const providers = [...new Set(passages.map((p) => p.sourceType ?? "?"))];
  check(
    "tools/call search returns cross-functional raw passages over the seeded data",
    search.status === 200 && passages.length > 0 && providers.length >= 2,
    `passages=${passages.length} providers=[${providers.join(", ")}]\n  top: ${(passages[0]?.text ?? "").slice(0, 70)}`,
  );

  // 3. list_sources -> the connected sources.
  const sources = await rpc(token, 3, "tools/call", { name: "list_sources", arguments: {} });
  const srcList = (structured(sources.body)["sources"] as Array<{ provider?: string }>) ?? [];
  check(
    "tools/call list_sources returns the connected sources",
    sources.status === 200 && srcList.length >= 5,
    `sources=${srcList.length}: ${srcList.map((s) => s.provider).join(", ")}`,
  );

  // 4. revoke -> the same bearer is denied.
  await revokePat(prisma, DEMO_WORKSPACE_ID, userId, patId);
  const afterRevoke = await rpc(token, 4, "tools/list");
  check("after revoke, the same PAT is denied 401", afterRevoke.status === 401, `status=${afterRevoke.status}`);

  console.log(`\n==== ${pass}/${pass + fail} MCP agent-interface checks passed ====`);
  await prisma.$disconnect();
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error("[prove-mcp-agent] FAILED:", e);
  process.exitCode = 1;
});
