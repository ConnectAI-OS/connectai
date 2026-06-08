// Dynamic Client Registration (RFC 7591) for the MCP OAuth AS.
//
// MCP clients are not pre-registered, so they self-register here to obtain a
// client_id. Registration grants NOTHING on its own: a token is only ever minted
// after an interactive Firebase login + explicit per-client consent (the
// confused-deputy guard), and the redirect_uri stored here is later matched
// EXACTLY at /authorize and /token. redirect_uris must be https (or http on
// loopback, for local/native clients). The validator is pure and unit-testable;
// the route persists the client and returns the RFC 7591 client information
// response. No em dashes (CLAUDE.md).

import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";

export const MAX_REDIRECT_URIS = 10;
export const MAX_REDIRECT_URI_LEN = 2048;
export const MAX_CLIENT_NAME_LEN = 256;
const ALLOWED_GRANTS = ["authorization_code", "refresh_token"] as const;

export interface DcrClientRecord {
  clientId: string;
  clientName: string | null;
  redirectUris: string[];
  grantTypes: string[];
}

export type DcrValidation =
  | { ok: true; record: DcrClientRecord }
  | { ok: false; error: string; description: string };

/** A redirect_uri is acceptable iff https, or http on loopback (local/native clients). */
export function isValidRedirectUri(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") return url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return false;
}

/** Validate an RFC 7591 registration request body, producing a client record. */
export function validateDcrRequest(body: unknown, genClientId: () => string): DcrValidation {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "invalid_client_metadata", description: "body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;

  const uris = b["redirect_uris"];
  if (!Array.isArray(uris) || uris.length === 0) {
    return {
      ok: false,
      error: "invalid_redirect_uri",
      description: "redirect_uris is required and must be a non-empty array",
    };
  }
  if (uris.length > MAX_REDIRECT_URIS) {
    return {
      ok: false,
      error: "invalid_redirect_uri",
      description: `too many redirect_uris (max ${MAX_REDIRECT_URIS})`,
    };
  }
  for (const u of uris) {
    if (typeof u !== "string" || u.length > MAX_REDIRECT_URI_LEN || !isValidRedirectUri(u)) {
      return {
        ok: false,
        error: "invalid_redirect_uri",
        description: "each redirect_uri must be https (or http on loopback) and within the length limit",
      };
    }
  }

  let grantTypes: string[] = [...ALLOWED_GRANTS];
  const g = b["grant_types"];
  if (g !== undefined) {
    if (
      !Array.isArray(g) ||
      g.length === 0 ||
      g.some((x) => typeof x !== "string" || !ALLOWED_GRANTS.includes(x as (typeof ALLOWED_GRANTS)[number]))
    ) {
      return {
        ok: false,
        error: "invalid_client_metadata",
        description: "grant_types may only contain authorization_code and refresh_token",
      };
    }
    grantTypes = g as string[];
  }

  const clientNameRaw = b["client_name"];
  if (clientNameRaw !== undefined && typeof clientNameRaw === "string" && clientNameRaw.length > MAX_CLIENT_NAME_LEN) {
    return { ok: false, error: "invalid_client_metadata", description: "client_name is too long" };
  }
  const clientName = typeof clientNameRaw === "string" ? clientNameRaw : null;

  return {
    ok: true,
    record: { clientId: genClientId(), clientName, redirectUris: uris as string[], grantTypes },
  };
}

/** A public-client id (no secret; MCP clients use PKCE). */
export function generateClientId(): string {
  return `mcp_${randomBytes(24).toString("hex")}`;
}

export function registerDcrRoute(app: FastifyInstance, prisma: PrismaClient): void {
  app.post("/mcp/oauth/register", { config: { authRequired: false } }, async (request, reply) => {
    const v = validateDcrRequest(request.body, generateClientId);
    if (!v.ok) {
      void reply.code(400).send({ error: v.error, error_description: v.description });
      return;
    }
    await prisma.mcpOAuthClient.create({
      data: {
        clientId: v.record.clientId,
        clientName: v.record.clientName,
        redirectUris: v.record.redirectUris,
        grantTypes: v.record.grantTypes,
      },
    });
    void reply.code(201).send({
      client_id: v.record.clientId,
      ...(v.record.clientName ? { client_name: v.record.clientName } : {}),
      redirect_uris: v.record.redirectUris,
      grant_types: v.record.grantTypes,
      token_endpoint_auth_method: "none",
    });
  });
}
