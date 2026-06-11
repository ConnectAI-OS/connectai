/**
 * ConnectionHealth (@connectai/ui, REQ-S2/S4, REQ-W3, design-brief C-4): the
 * per-provider health + freshness pill, used in the shell pill and the
 * Connections page.
 *
 * This is the package's data-FETCHING shared component: it disconnects via the
 * INJECTED `UiApiClient` (never an app's `@/services`) and builds the reconnect
 * authorize URL from the client's `apiBaseUrl`. Both apps supply their own
 * client, so the widget is reused without forking.
 *
 * Maps GET /connections status -> a status-token pill (the shared `status`
 * tokens, ONE palette):
 *   - READY  -> status.active, with a "as of last sync ..." stamp;
 *   - stale (freshness === "stale" / ACTION_REQUIRED) -> status.alert + a
 *     RECONNECT button re-driving GET /oauth/:provider/authorize;
 *   - pending / not connected -> status.idle / status.stalled.
 *
 * THE STALE-NEVER-CURRENT RULE (REQ-S2): an ACTION_REQUIRED source renders as
 * "Needs reconnect" and is NEVER presented as current; its lastSyncedAt stamp is
 * suppressed so a stale sync time cannot read as fresh.
 *
 * No em dashes (CLAUDE.md).
 */
import { useState } from 'react';
import Stack from '@mui/material/Stack';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';

import { palette } from '../theme/tokens';
import { freshnessLabel } from '../lib/freshness';
import { useUiApiClient, type UiApiClient } from '../client/UiApiClient';
import type { UiConnectionRow } from '../types';

export type ConnectionRow = UiConnectionRow;

// The F4 :provider slug for an authorize/reconnect navigation, keyed off the
// provider enum the connections payload carries.
const SLUG_BY_PROVIDER: Record<string, string> = {
  GMAIL: 'gmail',
  GOOGLE_CALENDAR: 'google-calendar',
  SLACK: 'slack',
  NOTION: 'notion',
  CALENDLY: 'calendly',
  LINEAR: 'linear',
  GITHUB: 'github',
  INTERCOM: 'intercom',
  QUICKBOOKS_ONLINE: 'quickbooks-online',
  JIRA: 'jira',
  ZOOM: 'zoom',
  STRIPE: 'stripe',
  ATTIO: 'attio',
  HUBSPOT: 'hubspot',
};

const RETURN_TO_PATH = '/connections';

function authorizeUrl(apiBaseUrl: string, slug: string): string {
  return `${apiBaseUrl}/oauth/${slug}/authorize?returnTo=${encodeURIComponent(RETURN_TO_PATH)}`;
}

interface PillSpec {
  label: string;
  color: string;
  bg: string;
}

export function healthPill(row: ConnectionRow): PillSpec {
  if (row.status === 'ACTION_REQUIRED' || row.freshness === 'stale') {
    return { label: 'Needs reconnect', color: palette.status.alert, bg: palette.bg.elevated };
  }
  if (row.status === 'READY') {
    return { label: 'Connected', color: palette.status.active, bg: palette.accent.faint };
  }
  if (row.status === 'PENDING') {
    return { label: 'Connecting', color: palette.status.stalled, bg: palette.bg.elevated };
  }
  return { label: 'Not connected', color: palette.text.tertiary, bg: palette.bg.elevated };
}

export default function ConnectionHealth({
  row,
  onDisconnected,
  onError,
  suppressReconnect = false,
  client: explicitClient,
}: {
  row: ConnectionRow;
  // Called after a successful disconnect so the page can refetch the status.
  onDisconnected?: () => void;
  // Called when a disconnect FAILS. Optional: when supplied the consumer renders
  // its own error surface; when omitted the widget shows an inline error line so a
  // failed disconnect is never silently swallowed (the row would otherwise still
  // read as connected with no operator feedback).
  onError?: (message: string) => void;
  // Hide the OAuth Reconnect button for key-paste providers (e.g. Granola): the
  // page renders its own paste-key form for re-connecting, so the F4 authorize
  // navigation (which does not exist for a non-OAuth provider) must not show.
  suppressReconnect?: boolean;
  // The injected API client. Optional: falls back to the UiApiClientProvider in
  // the tree. Passing it explicitly is the direct-test path.
  client?: UiApiClient;
}) {
  const client = useUiApiClient(explicitClient);
  const pill = healthPill(row);
  const slug = SLUG_BY_PROVIDER[row.provider] ?? row.provider.toLowerCase();
  const needsReconnect = row.status === 'ACTION_REQUIRED' || row.freshness === 'stale';
  const isReady = row.status === 'READY' && !needsReconnect;
  // Disconnect is offered for any source that is not already NOT_CONNECTED
  // (connected, connecting, or stale): the owner can always clear a source.
  const canDisconnect = row.status !== 'NOT_CONNECTED';

  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);

  const reconnect = () => {
    // The same top-level GET navigation the connect uses (carries the __session
    // cookie). UI/agent parity: this is the F4 authorize route the loop drives.
    window.location.assign(authorizeUrl(client.apiBaseUrl, slug));
  };

  const disconnect = async () => {
    // UI/agent parity: DELETE /connections/:provider, the same capability the
    // disconnect_source tool-bus path drives. Drops the credential + revokes the
    // token server-side; the derived brain is kept by default.
    setDisconnecting(true);
    setDisconnectError(null);
    try {
      await client.disconnectConnection({ provider: row.provider });
      // onDisconnected fires only on success, so the page does not refetch (and
      // imply success) when the disconnect actually failed.
      onDisconnected?.();
    } catch (err) {
      // A failed disconnect must surface, never be swallowed: the row still reads
      // as connected, so the operator needs to know the action did not take.
      const message =
        err instanceof Error && err.message ? err.message : 'Could not disconnect. Please try again.';
      if (onError) {
        onError(message);
      } else {
        setDisconnectError(message);
      }
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <Stack
      direction="row"
      alignItems="center"
      spacing={1.5}
      data-testid={`health-${slug}`}
      sx={{ flexWrap: 'wrap', rowGap: 0.5 }}
    >
      <Chip
        size="small"
        label={pill.label}
        data-testid={`health-pill-${slug}`}
        sx={{
          bgcolor: pill.bg,
          color: pill.color,
          fontWeight: 600,
          borderRadius: 1,
          '&::before': {
            content: '""',
            display: 'inline-block',
            width: 8,
            height: 8,
            borderRadius: '50%',
            backgroundColor: pill.color,
            marginRight: 1,
          },
        }}
      />
      {/* The freshness stamp is shown ONLY for a genuinely current (READY, not
          stale) source: a stale source must never present a sync time as fresh. */}
      {isReady ? (
        <Typography
          variant="caption"
          sx={{ color: palette.text.tertiary }}
          data-testid={`health-synced-${slug}`}
        >
          {freshnessLabel(row.lastSyncedAt ?? null)}
        </Typography>
      ) : null}
      <Box sx={{ flexGrow: 1 }} />
      {needsReconnect && !suppressReconnect ? (
        <Button
          variant="outlined"
          size="small"
          color="warning"
          onClick={reconnect}
          data-testid={`reconnect-${slug}`}
        >
          Reconnect
        </Button>
      ) : null}
      {canDisconnect ? (
        <Button
          variant="text"
          size="small"
          color="error"
          onClick={disconnect}
          disabled={disconnecting}
          data-testid={`disconnect-${slug}`}
        >
          {disconnecting ? 'Disconnecting...' : 'Disconnect'}
        </Button>
      ) : null}
      {/* Inline disconnect error (only when the consumer did not opt into onError):
          a failed disconnect is surfaced near the control, never swallowed. */}
      {disconnectError && !onError ? (
        <Typography
          variant="caption"
          role="alert"
          data-testid={`disconnect-error-${slug}`}
          sx={{ color: palette.status.alert, width: '100%' }}
        >
          {disconnectError}
        </Typography>
      ) : null}
    </Stack>
  );
}
