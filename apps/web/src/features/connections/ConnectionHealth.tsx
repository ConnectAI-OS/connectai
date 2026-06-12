/**
 * ConnectionHealth (cloud SPA wrapper). The widget itself now lives in the shared
 * @connectai/ui package (S5 extraction): it disconnects + builds reconnect URLs
 * through an INJECTED UiApiClient, never the app's `@/services`. This thin wrapper
 * supplies the cloud SPA's client (its configured `apiBaseUrl` + the generated
 * `disconnectConnection`) so the call sites and behavior are unchanged.
 *
 * Re-exports `healthPill` for any consumer that read it from this module. No em
 * dashes (CLAUDE.md).
 */
import {
  ConnectionHealth as UiConnectionHealth,
  type ConnectionRow,
} from '@connectai/ui';

import { webUiClient } from '@/services/uiClient';

export { healthPill } from '@connectai/ui';
export type { ConnectionRow } from '@connectai/ui';

export default function ConnectionHealth(props: {
  row: ConnectionRow;
  onDisconnected?: () => void;
  suppressReconnect?: boolean;
}) {
  return <UiConnectionHealth {...props} client={webUiClient} />;
}
