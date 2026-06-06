// Remote MCP endpoint (M1): POST /mcp over Streamable HTTP, read-only, behind the
// static dev bearer.
//
// Mounted as a RAW Fastify route (not the typed defineRoute adapter): MCP speaks
// JSON-RPC 2.0 with its own response framing, in-band tool errors, and a
// 401 + WWW-Authenticate challenge, none of which fit the {ok,data} envelope. The
// route is authRequired:false so the Firebase auth hook short-circuits; the MCP
// endpoint does its OWN auth (M1: the dev bearer; M2: an OAuth-minted JWT).
//
// Per request (stateless transport): validate Origin (DNS-rebinding guard) ->
// resolve the principal from the bearer -> build a fresh McpServer + transport ->
// run the transport INSIDE runWithWorkspace(principal.workspaceId, ...) so every
// downstream tool/Prisma call is RLS-scoped to the bound workspace (SR-1). A GET
// is 405 (no server-initiated SSE stream in the read-only synchronous bank). No em
// dashes (CLAUDE.md).

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { runWithWorkspace, type PrismaClient } from "@connectai/database";
import { resolveDevPrincipal } from "./dev-principal.js";
import { buildMcpServer } from "./server.js";
import { isMcpOriginAllowed } from "./origin.js";
import type { QueryDispatch } from "./search-tool.js";

export interface RegisterMcpRoutesOptions {
  /**
   * Injectable query dispatch for the tools, defaulting to the real tool-bus
   * binding. Mirrors buildServer's injected prisma: production passes nothing and
   * gets the real path; a harness can inject a fake dispatch to exercise the real
   * transport + auth + mapping over HTTP without a database.
   */
  dispatch?: QueryDispatch;
}

const BEARER_PREFIX = "Bearer ";
const MCP_PATH = "/mcp";

function extractBearer(authorization: string | undefined): string | undefined {
  if (!authorization || !authorization.startsWith(BEARER_PREFIX)) return undefined;
  const token = authorization.slice(BEARER_PREFIX.length).trim();
  return token || undefined;
}

function sendUnauthorized(reply: FastifyReply, hadBearer: boolean): void {
  const challenge = hadBearer
    ? 'Bearer realm="mcp", error="invalid_token"'
    : 'Bearer realm="mcp"';
  void reply
    .code(401)
    .header("WWW-Authenticate", challenge)
    .send({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized" },
      id: null,
    });
}

async function handleMcpPost(
  prisma: PrismaClient,
  dispatch: QueryDispatch | undefined,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  // 1. DNS-rebinding guard: a present-but-disallowed Origin is rejected (a native
  // client sends none, which is allowed).
  if (!isMcpOriginAllowed(request.headers.origin)) {
    void reply.code(403).send({
      jsonrpc: "2.0",
      error: { code: -32003, message: "Forbidden origin" },
      id: null,
    });
    return;
  }

  // 2. Auth (M1: the dev bearer). On failure, the RS-unauthorized challenge.
  const bearer = extractBearer(request.headers.authorization);
  const principal = await resolveDevPrincipal(prisma, bearer);
  if (!principal) {
    sendUnauthorized(reply, Boolean(bearer));
    return;
  }

  // 3. Stateless transport + a fresh server per request. enableJsonResponse: the
  // read-only bank answers synchronously, no SSE stream needed.
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = buildMcpServer(principal, { dispatch });

  const cleanup = (): void => {
    void transport.close();
    void server.close();
  };
  reply.raw.on("close", cleanup);

  // Hand the raw Node req/res to the transport. Fastify already parsed the JSON
  // body, so pass it as the pre-parsed body (the transport must not re-read the
  // consumed stream). hijack() tells Fastify we own the response now.
  reply.hijack();
  try {
    await server.connect(transport);
    await runWithWorkspace(principal.workspaceId, () =>
      transport.handleRequest(request.raw, reply.raw, request.body),
    );
  } catch (err) {
    request.log.error({ err }, "mcp request handling failed");
    if (!reply.raw.headersSent) {
      reply.raw.writeHead(500, { "content-type": "application/json" });
      reply.raw.end(
        JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal error" },
          id: null,
        }),
      );
    } else {
      reply.raw.end();
    }
  }
}

export function registerMcpRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  opts: RegisterMcpRoutesOptions = {},
): void {
  app.post(
    MCP_PATH,
    { config: { authRequired: false } },
    (request, reply) => handleMcpPost(prisma, opts.dispatch, request, reply),
  );

  // No server-initiated SSE stream in the read-only synchronous bank: a GET to the
  // MCP endpoint is Method Not Allowed.
  app.get(MCP_PATH, { config: { authRequired: false } }, (_request, reply) => {
    void reply
      .code(405)
      .header("Allow", "POST")
      .send({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method Not Allowed" },
        id: null,
      });
  });
}
