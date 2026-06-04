import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  exchangeStripeCode,
  exchangeSlackCode,
  exchangeNotionCode,
} from '../src/oauth/token-exchange.js';

// The exchange functions take an injectable fetcher, so the SAME code that runs in prod is exercised
// here with a fake fetcher (no network, no env-conditional branch).

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const prev = {
  slackId: process.env['SLACK_CLIENT_ID'],
  slackSecret: process.env['SLACK_CLIENT_SECRET'],
  notionId: process.env['NOTION_CLIENT_ID'],
  notionSecret: process.env['NOTION_CLIENT_SECRET'],
  stripeId: process.env['STRIPE_CLIENT_ID'],
  stripeSecret: process.env['STRIPE_CLIENT_SECRET'],
};

beforeEach(() => {
  process.env['SLACK_CLIENT_ID'] = 'slack-id';
  process.env['SLACK_CLIENT_SECRET'] = 'slack-secret';
  process.env['NOTION_CLIENT_ID'] = 'notion-id';
  process.env['NOTION_CLIENT_SECRET'] = 'notion-secret';
  process.env['STRIPE_CLIENT_ID'] = 'stripe-id';
  process.env['STRIPE_CLIENT_SECRET'] = 'stripe-secret';
});

afterEach(() => {
  const restore = (k: string, v: string | undefined): void => {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  };
  restore('SLACK_CLIENT_ID', prev.slackId);
  restore('SLACK_CLIENT_SECRET', prev.slackSecret);
  restore('NOTION_CLIENT_ID', prev.notionId);
  restore('NOTION_CLIENT_SECRET', prev.notionSecret);
  restore('STRIPE_CLIENT_ID', prev.stripeId);
  restore('STRIPE_CLIENT_SECRET', prev.stripeSecret);
});

describe('exchangeSlackCode', () => {
  it('returns the bot token, team, and scopes from oauth.v2.access', async () => {
    const fetcher = (async () =>
      jsonResponse({
        ok: true,
        access_token: 'xoxb-123',
        token_type: 'bot',
        scope: 'channels:history,channels:read,users:read',
        bot_user_id: 'U0BOT',
        team: { id: 'T123', name: 'Acme' },
        authed_user: { id: 'U0USER', access_token: 'xoxp-789' },
      })) as unknown as typeof fetch;

    const r = await exchangeSlackCode({ code: 'c', redirectUri: 'https://x/cb', fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.botToken).toBe('xoxb-123');
      expect(r.data.userToken).toBe('xoxp-789');
      expect(r.data.teamId).toBe('T123');
      expect(r.data.teamName).toBe('Acme');
      expect(r.data.scopes).toEqual(['channels:history', 'channels:read', 'users:read']);
    }
  });

  it('errors when Slack returns ok:false (HTTP 200 with an error)', async () => {
    const fetcher = (async () =>
      jsonResponse({ ok: false, error: 'invalid_code' })) as unknown as typeof fetch;
    const r = await exchangeSlackCode({ code: 'bad', redirectUri: 'https://x/cb', fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('OAUTH_TOKEN_EXCHANGE_FAILED');
  });
});

describe('exchangeNotionCode', () => {
  it('returns the access token, workspace, and botId, sending Basic auth', async () => {
    let sentAuth: string | null = null;
    const fetcher = (async (_url: string, init: { headers?: Record<string, string> }) => {
      sentAuth = init.headers?.['authorization'] ?? null;
      return jsonResponse({
        access_token: 'ntn-secret',
        bot_id: 'bot-1',
        workspace_id: 'ws-1',
        workspace_name: 'Acme WS',
      });
    }) as unknown as typeof fetch;

    const r = await exchangeNotionCode({ code: 'c', redirectUri: 'https://x/cb', fetcher });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessToken).toBe('ntn-secret');
      expect(r.data.botId).toBe('bot-1');
      expect(r.data.workspaceId).toBe('ws-1');
      expect(r.data.workspaceName).toBe('Acme WS');
    }
    expect(sentAuth).toBe(`Basic ${Buffer.from('notion-id:notion-secret').toString('base64')}`);
  });

  it('errors on a non-200 from the Notion token endpoint', async () => {
    const fetcher = (async () =>
      jsonResponse({ error: 'invalid_grant' }, 400)) as unknown as typeof fetch;
    const r = await exchangeNotionCode({ code: 'bad', redirectUri: 'https://x/cb', fetcher });
    expect(r.ok).toBe(false);
  });
});

describe('exchangeStripeCode', () => {
  it('returns access and refresh tokens, account id, mode, and scopes', async () => {
    const sentBodies: URLSearchParams[] = [];
    const fetcher = (async (_url: string, init: { body?: URLSearchParams }) => {
      if (init.body) sentBodies.push(init.body);
      return jsonResponse({
        access_token: 'stripe-oauth-access-unit',
        refresh_token: 'rt_stripe_refresh',
        stripe_user_id: 'acct_123',
        livemode: true,
        scope: 'stripe_apps',
        token_type: 'bearer',
      });
    }) as unknown as typeof fetch;

    const r = await exchangeStripeCode({ code: 'c', redirectUri: 'https://x/cb', fetcher });

    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessToken).toBe('stripe-oauth-access-unit');
      expect(r.data.refreshToken).toBe('rt_stripe_refresh');
      expect(r.data.stripeAccountId).toBe('acct_123');
      expect(r.data.livemode).toBe(true);
      expect(r.data.scopes).toEqual(['stripe_apps']);
    }
    const sentBody = sentBodies[0];
    expect(sentBody?.get('grant_type')).toBe('authorization_code');
    expect(sentBody?.get('client_id')).toBe('stripe-id');
    expect(sentBody?.get('client_secret')).toBe('stripe-secret');
  });

  it('errors on a non-200 from the Stripe OAuth token endpoint', async () => {
    const fetcher = (async () =>
      jsonResponse({ error: 'invalid_grant' }, 400)) as unknown as typeof fetch;
    const r = await exchangeStripeCode({ code: 'bad', redirectUri: 'https://x/cb', fetcher });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('OAUTH_TOKEN_EXCHANGE_FAILED');
  });
});
