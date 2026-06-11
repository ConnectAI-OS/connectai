/**
 * AccessTokensPanel (@connectai/ui): the shared mint / list / revoke UI for read-only
 * agent tokens (PATs), rendered identically by the console Agents page and the web
 * connect flow. It replaces the per-app reimplementations (the web `AdvancedTokens`
 * and the S11 console hand-roll) with one component over the injected `UiApiClient`
 * seam, exactly like `ConnectionHealth` consumes the same client.
 *
 * Composes the shared primitives (CopyButton via CodeSnippet, format helpers) and is
 * MUI + `palette` styled so it themes in both apps. Race discipline: a mountedRef
 * guards async setState after unmount, a monotonic `latest` ref means only the newest
 * load() applies, and a single `busy` flag serializes mint and revoke. The minted
 * plaintext is shown EXACTLY once and cleared if its token is revoked.
 *
 * No em dashes (CLAUDE.md).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import Alert from '@mui/material/Alert';

import { palette } from '../theme/tokens';
import { when, expiryNote } from '../lib/format';
import CodeSnippet from '../primitives/CodeSnippet';
import { useUiApiClient, type UiApiClient, type UiAccessToken } from '../client/UiApiClient';

const TTL_OPTIONS: Array<{ days: number; label: string }> = [
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
  { days: 0, label: 'Never' },
];

function statusLine(t: UiAccessToken): string {
  if (t.revokedAt) return 'revoked';
  return `${t.readCount} read${t.readCount === 1 ? '' : 's'}, last used ${when(t.lastUsedAt)}, ${expiryNote(t.expiresAt)}`;
}

export interface AccessTokensPanelProps {
  /** Injected client (falls back to <UiApiClientProvider>); the test path passes a mock. */
  client?: UiApiClient;
  /** Optional intro copy above the form (each surface frames it slightly differently). */
  description?: string;
}

export default function AccessTokensPanel({ client: explicit, description }: AccessTokensPanelProps) {
  const client = useUiApiClient(explicit);

  const [tokens, setTokens] = useState<UiAccessToken[]>([]);
  const [label, setLabel] = useState('');
  const [ttlDays, setTtlDays] = useState(90);
  const [minted, setMinted] = useState<{ id: string; label: string; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const rows = await client.listAccessTokens();
      if (!mountedRef.current || id !== latest.current) return;
      setTokens(rows);
    } catch {
      if (!mountedRef.current || id !== latest.current) return;
      setError('Could not load tokens.');
    }
  }, [client]);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
      latest.current++;
    };
  }, [load]);

  const mint = async () => {
    const trimmed = label.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await client.createAccessToken({ label: trimmed, ttlDays: ttlDays === 0 ? null : ttlDays });
      if (!mountedRef.current) return;
      setMinted({ id: res.id, label: res.label, token: res.token });
      setLabel('');
      await load();
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e.message : 'Could not create token.');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.revokeAccessToken(id);
      if (!mountedRef.current) return;
      // A reveal must not outlive the token it describes.
      setMinted((m) => (m?.id === id ? null : m));
      await load();
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e.message : 'Could not revoke token.');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <Box data-testid="access-tokens-panel">
      {description ? (
        <Typography variant="body1" color="text.secondary" sx={{ mb: 2 }}>
          {description}
        </Typography>
      ) : null}

      {minted ? (
        <Alert severity="success" sx={{ mb: 3 }} onClose={() => setMinted(null)} data-testid="minted-alert">
          <Typography data-testid="minted-caveat" sx={{ fontWeight: 600, mb: 1 }}>
            Copy this token now. It will not be shown again.
          </Typography>
          <CodeSnippet value={minted.token} onCopyError={setError} testId="minted-token" />
        </Alert>
      ) : null}

      {error ? (
        <Alert severity="error" sx={{ mb: 3 }} onClose={() => setError(null)} data-testid="access-tokens-error">
          {error}
        </Alert>
      ) : null}

      <Paper sx={{ p: 2, mb: 3 }}>
        <Stack direction="row" spacing={2} alignItems="flex-end" flexWrap="wrap" useFlexGap>
          <TextField
            label="Token name"
            size="small"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. cto-agent"
            slotProps={{ htmlInput: { 'data-testid': 'token-label-input', 'aria-label': 'Token name' } }}
          />
          <TextField
            select
            label="Expires"
            size="small"
            value={ttlDays}
            onChange={(e) => setTtlDays(Number(e.target.value))}
            sx={{ minWidth: 130 }}
            slotProps={{ htmlInput: { 'aria-label': 'Expires' } }}
          >
            {TTL_OPTIONS.map((o) => (
              <MenuItem key={o.days} value={o.days}>
                {o.label}
              </MenuItem>
            ))}
          </TextField>
          <Button
            variant="contained"
            disabled={busy || label.trim().length === 0}
            onClick={() => void mint()}
            data-testid="token-create-submit"
          >
            {busy ? 'Working...' : 'Create token'}
          </Button>
        </Stack>
      </Paper>

      {tokens.length === 0 ? (
        <Typography color="text.secondary" data-testid="access-tokens-empty">
          No agent tokens yet.
        </Typography>
      ) : (
        <Stack component="ul" spacing={0} data-testid="access-tokens-list" sx={{ listStyle: 'none', p: 0, m: 0 }}>
          {tokens.map((t) => (
            <Box
              component="li"
              key={t.id}
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 2,
                py: 1.5,
                borderTop: '1px solid',
                borderColor: palette.border.subtle,
              }}
            >
              <Box sx={{ flex: 1 }}>
                <Typography sx={{ fontWeight: 600 }}>{t.label}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {statusLine(t)}
                </Typography>
              </Box>
              {t.revokedAt ? null : (
                <Button
                  size="small"
                  color="inherit"
                  disabled={busy}
                  onClick={() => void revoke(t.id)}
                  data-testid={`revoke-${t.id}`}
                >
                  Revoke
                </Button>
              )}
            </Box>
          ))}
        </Stack>
      )}
    </Box>
  );
}
