/**
 * The injected API-client seam (@connectai/ui).
 *
 * Data-fetching shared components depend ONLY on this minimal structural client,
 * never on either app's local `@/services` modules. Both `apps/web` and
 * `apps/selfhost-console` supply their own configured client (each already wraps
 * the same generated OpenAPI client) that satisfies `UiApiClient`.
 *
 * The client is provided once per tree via `UiApiClientProvider` and read via
 * `useUiApiClient`; a component may also take a client as a direct prop (the test
 * path). This is the same single-client wiring both apps already use, lifted to a
 * provider boundary so the package stays app-agnostic.
 *
 * Keep the surface MINIMAL: add a method here only when a shared component truly
 * needs it, so the contract both apps implement stays small.
 *
 * No em dashes (CLAUDE.md).
 */
import { createContext, useContext, type ReactNode } from 'react';

/** A read-only agent access token (PAT) as the list route projects it (no secret). */
export interface UiAccessToken {
  id: string;
  label: string;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  expiresAt: string | null;
  readCount: number;
}

/** The one-time mint result; `token` (cmcp_...) is shown once and never returned again. */
export interface UiMintedAccessToken {
  id: string;
  label: string;
  token: string;
}

export interface UiApiClient {
  /** Base URL of the API, used to build top-level OAuth authorize navigations. */
  readonly apiBaseUrl: string;
  /** DELETE /connections/:provider. Drops the credential + revokes the token. */
  disconnectConnection(params: { provider: string }): Promise<unknown>;
  /** GET /access-tokens. List the workspace operator's agent tokens. */
  listAccessTokens(): Promise<UiAccessToken[]>;
  /** POST /access-tokens. Mint a read-only agent token (ttlDays null = never expires). */
  createAccessToken(input: { label: string; ttlDays: number | null }): Promise<UiMintedAccessToken>;
  /** POST /access-tokens/:id/revoke. Instant cutoff; resolves on success (the panel
   *  only needs it to not throw). */
  revokeAccessToken(id: string): Promise<void>;
}

const UiApiClientContext = createContext<UiApiClient | null>(null);

export function UiApiClientProvider({
  client,
  children,
}: {
  client: UiApiClient;
  children: ReactNode;
}) {
  return (
    <UiApiClientContext.Provider value={client}>{children}</UiApiClientContext.Provider>
  );
}

/**
 * Read the injected client. A component MAY accept an explicit `client` prop
 * (e.g. a test mock); when omitted it falls back to the provider. Throws a clear
 * error if neither is present, so a missing provider fails loudly rather than
 * silently no-op-ing a fetch.
 */
export function useUiApiClient(explicit?: UiApiClient): UiApiClient {
  const fromContext = useContext(UiApiClientContext);
  const client = explicit ?? fromContext;
  if (!client) {
    throw new Error(
      'UiApiClient missing: wrap the tree in <UiApiClientProvider client={...}> or pass a `client` prop.',
    );
  }
  return client;
}
