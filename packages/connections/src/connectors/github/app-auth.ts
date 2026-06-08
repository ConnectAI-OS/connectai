// GitHub App authentication helpers. The platform App id and private key live in
// a vault secret separate from any workspace credential. A workspace credential
// stores only an installation id. This module signs a short-lived app JWT and
// exchanges it for a short-lived installation token.

import { createSign } from "node:crypto";
import { z } from "zod";
import { err, ok, type AppResult } from "@connectai/result";

export const GITHUB_API_BASE = "https://api.github.com";
export const DEFAULT_GITHUB_API_VERSION = "2026-03-10";

type Fetcher = typeof fetch;

export interface GitHubAppCredentials {
  appId: string;
  privateKey: string;
  apiBase?: string;
  apiVersion?: string;
}

export interface GitHubInstallationToken {
  token: string;
  expiresAt: string;
  permissions: Record<string, string>;
}

const InstallationTokenResponseSchema = z
  .object({
    token: z.string().min(1),
    expires_at: z.string().min(1),
    permissions: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();

function normalizePrivateKey(privateKey: string): string {
  return privateKey.replace(/\\n/g, "\n");
}

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function createGitHubAppJwt(args: {
  appId: string;
  privateKey: string;
  now?: Date;
}): AppResult<string> {
  const nowSeconds = Math.floor((args.now ?? new Date()).getTime() / 1000);
  const header = encodeJson({ alg: "RS256", typ: "JWT" });
  const payload = encodeJson({
    iat: nowSeconds - 60,
    exp: nowSeconds + 9 * 60,
    iss: args.appId,
  });
  const signingInput = `${header}.${payload}`;

  try {
    const signer = createSign("RSA-SHA256");
    signer.update(signingInput);
    signer.end();
    const signature = signer.sign(
      normalizePrivateKey(args.privateKey),
      "base64url",
    );
    return ok(`${signingInput}.${signature}`);
  } catch (cause) {
    return err({
      code: "GITHUB_APP_JWT_SIGN_FAILED",
      message: cause instanceof Error ? cause.message : "Could not sign GitHub App JWT.",
      statusHint: 500,
    });
  }
}

function isRateLimited(status: number, headers: Headers, body: string): boolean {
  if (status === 429) return true;
  if (headers.get("retry-after")) return true;
  if (headers.get("x-ratelimit-remaining") === "0") return true;
  return /rate limit|secondary rate|retry later/i.test(body);
}

function classifyInstallationTokenError(status: number, headers: Headers, body: string): string {
  if (status === 404) return "GITHUB_INSTALLATION_NOT_FOUND";
  if (status === 401) return "GITHUB_UNAUTHORIZED";
  if (isRateLimited(status, headers, body)) return "GITHUB_RATE_LIMITED";
  if (status === 403) return "GITHUB_FORBIDDEN";
  return "GITHUB_INSTALLATION_TOKEN_FAILED";
}

export async function createGitHubInstallationAccessToken(args: {
  installationId: string;
  credentials: GitHubAppCredentials;
  fetcher?: Fetcher;
}): Promise<AppResult<GitHubInstallationToken>> {
  const jwt = createGitHubAppJwt({
    appId: args.credentials.appId,
    privateKey: args.credentials.privateKey,
  });
  if (!jwt.ok) return jwt;

  const apiBase = args.credentials.apiBase ?? GITHUB_API_BASE;
  const apiVersion = args.credentials.apiVersion ?? DEFAULT_GITHUB_API_VERSION;
  const fetcher = args.fetcher ?? fetch;

  let response: Response;
  try {
    response = await fetcher(
      `${apiBase}/app/installations/${encodeURIComponent(args.installationId)}/access_tokens`,
      {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${jwt.data}`,
          "content-type": "application/json",
          "x-github-api-version": apiVersion,
        },
        body: JSON.stringify({
          permissions: {
            issues: "read",
            pull_requests: "read",
          },
        }),
      },
    );
  } catch (cause) {
    return err({
      code: "GITHUB_INSTALLATION_TOKEN_FAILED",
      message: cause instanceof Error ? cause.message : "GitHub installation token request failed.",
      statusHint: 502,
    });
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    return err({
      code: classifyInstallationTokenError(response.status, response.headers, text),
      message: `GitHub installation token endpoint returned ${response.status}: ${text.slice(0, 500)}`,
      statusHint: response.status,
    });
  }

  try {
    const parsed = InstallationTokenResponseSchema.parse(await response.json());
    return ok({
      token: parsed.token,
      expiresAt: parsed.expires_at,
      permissions: parsed.permissions ?? {},
    });
  } catch (cause) {
    return err({
      code: "GITHUB_INSTALLATION_TOKEN_MALFORMED",
      message: cause instanceof Error ? cause.message : "Malformed GitHub installation token response.",
      statusHint: 502,
    });
  }
}
