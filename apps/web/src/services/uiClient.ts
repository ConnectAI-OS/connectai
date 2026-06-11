// The cloud SPA's UiApiClient: the single client @connectai/ui's data-fetching
// components consume (ConnectionHealth, AccessTokensPanel). Wraps the web apiRequest /
// generated OpenAPI client, mirroring apps/selfhost-console/src/services/uiClient.ts so
// the two apps satisfy one seam. No em dashes (CLAUDE.md).
import type { UiApiClient, UiAccessToken } from "@connectai/ui";

import { apiBaseUrl, apiRequest } from "@/services/api";
import { disconnectConnection } from "@/services/generated/api-client";

export const webUiClient: UiApiClient = {
  apiBaseUrl,
  // The generated signature narrows `provider` to the connector enum; the shared seam
  // is intentionally string-typed, so cast at this boundary only.
  disconnectConnection: (params) =>
    disconnectConnection({
      provider: params.provider as Parameters<typeof disconnectConnection>[0]["provider"],
    }),
  listAccessTokens: async () => {
    const data = await apiRequest<{ tokens: UiAccessToken[] }>("/access-tokens", { method: "GET" });
    return data.tokens;
  },
  createAccessToken: (input) =>
    apiRequest<{ id: string; label: string; token: string }>("/access-tokens", {
      method: "POST",
      body: { label: input.label, ttlDays: input.ttlDays },
    }),
  revokeAccessToken: async (id) => {
    const data = await apiRequest<{ revoked?: boolean }>(`/access-tokens/${id}/revoke`, { method: "POST" });
    return data?.revoked ?? true;
  },
};
