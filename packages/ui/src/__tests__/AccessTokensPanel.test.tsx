// Tests for AccessTokensPanel: the shared mint/list/revoke UI both apps render. Drives
// it with a mock UiApiClient and asserts the reveal-once mint, the list, revoke, the
// error paths, the ttl=Never->null mapping, the busy guard, and the reveal-cleared-on-
// revoke invariant. The behavior that S11 tested per-app now lives here. No em dashes.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { renderUi, makeMockClient } from './render';
import AccessTokensPanel from '../feature/AccessTokensPanel';
import type { UiAccessToken } from '../client/UiApiClient';

function tok(over: Partial<UiAccessToken> = {}): UiAccessToken {
  return {
    id: 'pat_1',
    label: 'cto-agent',
    lastUsedAt: null,
    createdAt: '2026-06-11T00:00:00.000Z',
    revokedAt: null,
    expiresAt: null,
    readCount: 0,
    ...over,
  };
}

let list: ReturnType<typeof vi.fn>;
let create: ReturnType<typeof vi.fn>;
let revoke: ReturnType<typeof vi.fn>;

function client() {
  return makeMockClient({
    listAccessTokens: (...a: unknown[]) => list(...a),
    createAccessToken: (...a: unknown[]) => create(...a),
    revokeAccessToken: (...a: unknown[]) => revoke(...a),
  });
}

beforeEach(() => {
  list = vi.fn().mockResolvedValue([]);
  create = vi.fn().mockResolvedValue({ id: 'pat_9', label: 'cto-agent', token: 'cmcp_secret' });
  revoke = vi.fn().mockResolvedValue(true);
});

describe('AccessTokensPanel', () => {
  it('renders the empty state', async () => {
    renderUi(<AccessTokensPanel client={client()} />);
    expect(await screen.findByTestId('access-tokens-empty')).toBeInTheDocument();
  });

  it('lists existing tokens', async () => {
    list.mockResolvedValue([tok(), tok({ id: 'pat_2', label: 'ci-bot' })]);
    renderUi(<AccessTokensPanel client={client()} />);
    expect(await screen.findByText('cto-agent')).toBeInTheDocument();
    expect(screen.getByText('ci-bot')).toBeInTheDocument();
  });

  it('mints a token, reveals it once with a caveat, and refreshes (default ttl 90)', async () => {
    list.mockResolvedValueOnce([]);
    list.mockResolvedValueOnce([tok({ id: 'pat_9' })]);
    renderUi(<AccessTokensPanel client={client()} />);
    await screen.findByTestId('access-tokens-empty');

    await userEvent.type(screen.getByTestId('token-label-input'), 'cto-agent');
    await userEvent.click(screen.getByTestId('token-create-submit'));

    expect(await screen.findByTestId('minted-token')).toHaveTextContent('cmcp_secret');
    expect(screen.getByTestId('minted-caveat')).toHaveTextContent(/not be shown again/i);
    expect(create).toHaveBeenCalledWith({ label: 'cto-agent', ttlDays: 90 });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it('maps the Never expiry option to ttlDays: null', async () => {
    renderUi(<AccessTokensPanel client={client()} />);
    await screen.findByTestId('access-tokens-empty');
    await userEvent.type(screen.getByTestId('token-label-input'), 'forever');
    await userEvent.click(screen.getByRole('combobox', { name: /expires/i }));
    await userEvent.click(await screen.findByRole('option', { name: 'Never' }));
    await userEvent.click(screen.getByTestId('token-create-submit'));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ label: 'forever', ttlDays: null }));
  });

  it('revokes a token and refreshes', async () => {
    list.mockResolvedValueOnce([tok()]);
    list.mockResolvedValueOnce([tok({ revokedAt: '2026-06-11T01:00:00.000Z' })]);
    renderUi(<AccessTokensPanel client={client()} />);
    await userEvent.click(await screen.findByTestId('revoke-pat_1'));
    expect(revoke).toHaveBeenCalledWith('pat_1');
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it('clears the minted reveal when its token is revoked', async () => {
    list.mockResolvedValueOnce([]);
    create.mockResolvedValue({ id: 'pat_9', label: 'cto-agent', token: 'cmcp_live' });
    list.mockResolvedValueOnce([tok({ id: 'pat_9' })]);
    list.mockResolvedValueOnce([tok({ id: 'pat_9', revokedAt: '2026-06-11T01:00:00.000Z' })]);
    renderUi(<AccessTokensPanel client={client()} />);
    await screen.findByTestId('access-tokens-empty');

    await userEvent.type(screen.getByTestId('token-label-input'), 'cto-agent');
    await userEvent.click(screen.getByTestId('token-create-submit'));
    expect(await screen.findByTestId('minted-token')).toHaveTextContent('cmcp_live');

    await userEvent.click(await screen.findByTestId('revoke-pat_9'));
    await waitFor(() => expect(screen.queryByTestId('minted-token')).not.toBeInTheDocument());
  });

  it('surfaces a revoke failure and keeps the row (no crash)', async () => {
    list.mockResolvedValue([tok()]);
    revoke.mockRejectedValue(new Error('revoke kaboom'));
    renderUi(<AccessTokensPanel client={client()} />);
    await userEvent.click(await screen.findByTestId('revoke-pat_1'));
    await waitFor(() =>
      expect(screen.getByTestId('access-tokens-error')).toHaveTextContent(/revoke kaboom/i),
    );
    expect(screen.getByText('cto-agent')).toBeInTheDocument(); // row still present
  });

  it('surfaces a load failure', async () => {
    list.mockRejectedValue(new Error('api down'));
    renderUi(<AccessTokensPanel client={client()} />);
    await waitFor(() =>
      expect(screen.getByTestId('access-tokens-error')).toHaveTextContent(/could not load tokens/i),
    );
  });

  it('surfaces a mint failure', async () => {
    create.mockRejectedValue(new Error('Token limit reached'));
    renderUi(<AccessTokensPanel client={client()} />);
    await screen.findByTestId('access-tokens-empty');
    await userEvent.type(screen.getByTestId('token-label-input'), 'x');
    await userEvent.click(screen.getByTestId('token-create-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('access-tokens-error')).toHaveTextContent(/token limit reached/i),
    );
  });

  it('disables create until a label is entered, and while minting', async () => {
    let release: (v: { id: string; label: string; token: string }) => void = () => undefined;
    create.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    renderUi(<AccessTokensPanel client={client()} />);
    await screen.findByTestId('access-tokens-empty');

    expect(screen.getByTestId('token-create-submit')).toBeDisabled();
    await userEvent.type(screen.getByTestId('token-label-input'), 'agent');
    await userEvent.click(screen.getByTestId('token-create-submit'));
    const submit = screen.getByTestId('token-create-submit');
    await waitFor(() => expect(submit).toBeDisabled());
    expect(submit).toHaveTextContent(/working/i);
    expect(create).toHaveBeenCalledTimes(1);

    release({ id: 'pat_b', label: 'agent', token: 'cmcp_b' });
    await screen.findByTestId('minted-token');
    expect(create).toHaveBeenCalledTimes(1);
  });
});
