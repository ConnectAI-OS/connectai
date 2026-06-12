// Tests for ConnectionHealth: the injected-client wiring (a disconnect click
// calls the MOCK client, NOT any real @/services), plus the status-pill mapping
// and the stale-never-current rule. No em dashes (CLAUDE.md).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { renderUi, makeMockClient } from './render';
import ConnectionHealth, { healthPill } from '../feature/ConnectionHealth';
import { UiApiClientProvider } from '../client/UiApiClient';
import type { UiConnectionRow } from '../types';

const ready: UiConnectionRow = {
  provider: 'GMAIL',
  status: 'READY',
  freshness: 'fresh',
  lastSyncedAt: '2026-01-01T00:00:00.000Z',
};

describe('ConnectionHealth injected-client wiring', () => {
  it('a disconnect click calls the injected client (no real @/services)', async () => {
    const client = makeMockClient();
    const onDisconnected = vi.fn();
    renderUi(<ConnectionHealth row={ready} onDisconnected={onDisconnected} />, { client });

    await userEvent.click(screen.getByTestId('disconnect-gmail'));

    await waitFor(() => expect(client.disconnectCalls).toEqual([{ provider: 'GMAIL' }]));
    expect(onDisconnected).toHaveBeenCalledTimes(1);
  });

  it('accepts the client as a direct prop (no provider in the tree)', async () => {
    const client = makeMockClient();
    renderUi(<ConnectionHealth row={ready} client={client} />);
    await userEvent.click(screen.getByTestId('disconnect-gmail'));
    await waitFor(() => expect(client.disconnectCalls).toEqual([{ provider: 'GMAIL' }]));
  });

  it('builds the reconnect authorize URL from the injected apiBaseUrl', async () => {
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, assign },
    });
    try {
      const client = makeMockClient({ apiBaseUrl: 'http://api.example' });
      const stale: UiConnectionRow = { provider: 'SLACK', status: 'ACTION_REQUIRED' };
      renderUi(<ConnectionHealth row={stale} client={client} />);
      await userEvent.click(screen.getByTestId('reconnect-slack'));
      expect(assign).toHaveBeenCalledWith(
        'http://api.example/oauth/slack/authorize?returnTo=%2Fconnections',
      );
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('surfaces a failed disconnect inline (not silently swallowed) and clears the spinner', async () => {
    // race-1: a rejecting disconnect must show an operator-visible error and must NOT
    // call onDisconnected (which would refetch and imply the disconnect succeeded).
    const onDisconnected = vi.fn();
    const client = makeMockClient({
      disconnectConnection: () => Promise.reject(new Error('Revoke failed: token already invalid')),
    });
    renderUi(<ConnectionHealth row={ready} onDisconnected={onDisconnected} />, { client });

    await userEvent.click(screen.getByTestId('disconnect-gmail'));

    // The error is surfaced inline near the control.
    const err = await screen.findByTestId('disconnect-error-gmail');
    expect(err).toHaveTextContent(/Revoke failed/i);
    expect(err).toHaveAttribute('role', 'alert');
    // The spinner clears: the button returns to "Disconnect" and is re-enabled.
    const button = screen.getByTestId('disconnect-gmail');
    expect(button).toHaveTextContent('Disconnect');
    expect(button).not.toBeDisabled();
    // onDisconnected fired only on success, so a failed disconnect did not call it.
    expect(onDisconnected).not.toHaveBeenCalled();
  });

  it('routes a failed disconnect to the onError callback when supplied (consumer renders it)', async () => {
    const onError = vi.fn();
    const client = makeMockClient({
      disconnectConnection: () => Promise.reject(new Error('boom')),
    });
    renderUi(<ConnectionHealth row={ready} onError={onError} />, { client });

    await userEvent.click(screen.getByTestId('disconnect-gmail'));

    await waitFor(() => expect(onError).toHaveBeenCalledWith('boom'));
    // With onError supplied the widget does NOT also render its own inline line.
    expect(screen.queryByTestId('disconnect-error-gmail')).not.toBeInTheDocument();
  });

  it('throws a clear error if no client is supplied', () => {
    // Suppress the expected React error boundary console noise.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => renderUi(<ConnectionHealth row={ready} />)).toThrow(/UiApiClient missing/);
    spy.mockRestore();
  });
});

describe('ConnectionHealth status mapping (stale-never-current)', () => {
  beforeEach(() => undefined);
  afterEach(() => undefined);

  it('READY shows the synced stamp', () => {
    const client = makeMockClient();
    renderUi(<ConnectionHealth row={ready} />, { client });
    expect(screen.getByTestId('health-synced-gmail')).toHaveTextContent('as of last sync');
  });

  it('a stale source suppresses the sync stamp and shows reconnect', () => {
    const client = makeMockClient();
    const stale: UiConnectionRow = {
      provider: 'GMAIL',
      status: 'ACTION_REQUIRED',
      lastSyncedAt: '2026-01-01T00:00:00.000Z',
    };
    renderUi(<ConnectionHealth row={stale} />, { client });
    expect(screen.queryByTestId('health-synced-gmail')).not.toBeInTheDocument();
    expect(screen.getByTestId('reconnect-gmail')).toBeInTheDocument();
  });

  it('healthPill maps each status to a label', () => {
    expect(healthPill({ provider: 'X', status: 'READY' }).label).toBe('Connected');
    expect(healthPill({ provider: 'X', status: 'PENDING' }).label).toBe('Connecting');
    expect(healthPill({ provider: 'X', status: 'ACTION_REQUIRED' }).label).toBe('Needs reconnect');
    expect(healthPill({ provider: 'X', status: 'NOT_CONNECTED' }).label).toBe('Not connected');
  });

  it('a wrapped provider works through UiApiClientProvider', async () => {
    const client = makeMockClient();
    renderUi(
      <UiApiClientProvider client={client}>
        <ConnectionHealth row={ready} />
      </UiApiClientProvider>,
    );
    await userEvent.click(screen.getByTestId('disconnect-gmail'));
    await waitFor(() => expect(client.disconnectCalls.length).toBe(1));
  });
});
