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
import { runWithWorkspace, isWorkspaceEntitled, type PrismaClient } from "@connectai/database";
import { extractBearerToken } from "../../middleware/auth.js";
import { publicBase } from "../oauth/request-origin.js";
import { resolveMcpPrincipal } from "./oauth/principal.js";
import { isMcpOAuthEnabled } from "./oauth/index.js";
import { protectedResourceMetadataUrl } from "./oauth/metadata.js";
import { resolveRawEgress } from "./raw-egress.js";
import { buildMcpServer } from "./server.js";
import { isMcpOriginAllowed } from "./origin.js";
import { rpcError, writeRawRpcError } from "./rpc.js";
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

const MCP_PATH = "/mcp";

function sendMcpUnauthorized(
  reply: FastifyReply,
  hadBearer: boolean,
  resourceMetadataUrl?: string,
): void {
  // The RS-unauthorized challenge (the JSON-RPC error shape, not the app envelope).
  // When OAuth is enabled, point clients at the RFC 9728 protected-resource metadata
  // (RFC 9728 section 5.1) so they can discover the authorization server.
  const parts = ['Bearer realm="mcp"'];
  if (resourceMetadataUrl) parts.push(`resource_metadata="${resourceMetadataUrl}"`);
  if (hadBearer) parts.push('error="invalid_token"');
  void reply
    .code(401)
    .header("WWW-Authenticate", parts.join(", "))
    .send(rpcError(-32001, "Unauthorized"));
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
    void reply.code(403).send(rpcError(-32003, "Forbidden origin"));
    return;
  }

  // 2. Auth. Resolve the principal from the bearer: an OAuth-minted JWT (M2) first,
  // then the static dev token (non-prod). On failure, the RS-unauthorized challenge.
  // The Bearer extractor is shared with the Firebase auth hook so the parsing rule
  // has one definition (extractBearerToken returns null; we normalize to undefined).
  const bearer = extractBearerToken(request.headers.authorization) ?? undefined;
  // The issuer/audience the JWT is bound to is this server's canonical base.
  const issuer = publicBase(request);
  const principal = await resolveMcpPrincipal(prisma, bearer, issuer);
  if (!principal) {
    const resourceMetadataUrl = isMcpOAuthEnabled()
      ? protectedResourceMetadataUrl(issuer)
      : undefined;
    sendMcpUnauthorized(reply, Boolean(bearer), resourceMetadataUrl);
    return;
  }

  // 3. Entitlement (M4): re-apply the subscription gate against the token's
  // workspace (the entitlement hook allowlists /mcp). With billing off this is a
  // no-op; an unentitled workspace is refused with an MCP-shaped 403.
  if (!(await isWorkspaceEntitled(prisma, principal.workspaceId))) {
    void reply.code(403).send(rpcError(-32002, "Subscription required"));
    return;
  }

  // 4. Raw-egress (M4): the per-workspace toggle, gated in prod on the
  // encryption-at-rest milestone. (Workspace is the tenant root, id == workspaceId,
  // so this read is fine without the ALS context.)
  const ws = await prisma.workspace.findUnique({
    where: { id: principal.workspaceId },
    select: { mcpRawEgress: true },
  });
  const rawEgress = resolveRawEgress(ws?.mcpRawEgress ?? true);

  // 5. Stateless transport + a fresh server per request. enableJsonResponse: the
  // read-only bank answers synchronously, no SSE stream needed. Every tool call
  // writes one McpAccessLog row (the governed-raw egress receipt).
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = buildMcpServer(principal, {
    ...(dispatch ? { dispatch } : {}),
    logger: request.log,
    rawEgress,
    audit: { prisma, rawEgress, logger: request.log },
  });

  // Close the per-request server + transport exactly once, when the request
  // settles. Run in `finally` (not on reply.raw "close") so cleanup never fires
  // mid-dispatch on an early client disconnect, and never double-closes.
  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    void transport.close();
    void server.close();
  };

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
    writeRawRpcError(reply.raw, 500, -32603, "Internal error");
  } finally {
    cleanup();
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
      .send(rpcError(-32000, "Method Not Allowed"));
  });
}
