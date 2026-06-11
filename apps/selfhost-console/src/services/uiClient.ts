/**
 * The console's UiApiClient: the minimal client @connectai/ui's data-fetching
 * components (ConnectionHealth, etc.) consume through the injected seam. It wraps
 * the console's generated OpenAPI client, the same way apps/web wraps its own. The
 * shell provides this via <UiApiClientProvider> so the shared widgets work when S8
 * mounts them.
 *
 * No em dashes (CLAUDE.md).
 */

import type { UiApiClient } from "@connectai/ui";

import { apiBaseUrl } from "@/services/api";
import { disconnectConnection } from "@/services/generated/api-client";

export const consoleUiClient: UiApiClient = {
  apiBaseUrl,
  disconnectConnection: (params) =>
    // The generated signature narrows `provider` to the connector enum; the
    // shared seam is intentionally string-typed, so cast at this boundary only.
    disconnectConnection({
      provider: params.provider as Parameters<typeof disconnectConnection>[0]["provider"],
    }),
};
