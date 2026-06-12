// Slack demo seed: AsterOps channel messages parsed by the REAL slack transport/connector via a
// synthetic fetch. Carries the #eng SSO-bug thread (blocks Acme + mobile), the #support Orion downtime
// thread, and the #sales Acme renewal-risk note. Messages are standalone (no thread_ts) so each is its
// own single-message thread. All responses carry ok:true (Slack convention).
//
// A slack episode's externalId is `${channel}:${ts}`, so its dedupe key is its message ts. We bucket
// ts to the start of the current UTC day, so it stays recent (in the connector's read window) yet is
// STABLE within a day: same-day re-runs (even `--no-reset`) dedupe instead of duplicating.
// No em dashes (CLAUDE.md).
import { SlackConnector } from "@connectai/connections";
import { createSlackTransport } from "../../../../packages/connections/src/connectors/slack/transport.js";

import { readViaConnector, type DemoConnectorSeed } from "../framework.js";
import { buildSyntheticFetch, pathIs, type SyntheticRoute } from "../synthetic-fetch.js";
import { PEOPLE } from "../fixtures/asterops.js";

const DAY_SEC = 86_400;
// Start of the current UTC day, in unix seconds. Stable within a day so slack externalIds are stable.
const DAY_START_SEC = Math.floor(Date.now() / (DAY_SEC * 1000)) * DAY_SEC;
const stableTs = (daysAgo: number): string => `${DAY_START_SEC - daysAgo * DAY_SEC}.000100`;

interface MsgSpec {
  channelId: string;
  channelName: string;
  daysAgo: number;
  user: { name: string; email: string };
  text: string;
}

const MESSAGES: MsgSpec[] = [
  {
    channelId: "C_eng",
    channelName: "eng",
    daysAgo: 3,
    user: PEOPLE.eng,
    text:
      "Heads up: the enterprise SSO bug is the blocker for both the Acme renewal and the mobile launch. I am on it, " +
      "expect a fix in about a week. Tracking it in Linear.",
  },
  {
    channelId: "C_support",
    channelName: "support",
    daysAgo: 2,
    user: PEOPLE.supportLead,
    text:
      "Orion Health hit another downtime incident this morning, second one this month. Grace is escalating and the " +
      "account is now a churn risk. Opening an Intercom escalation and looping in eng.",
  },
  {
    channelId: "C_sales",
    channelName: "sales",
    daysAgo: 4,
    user: PEOPLE.headSales,
    text:
      "Acme renewal ($48k) is contract-sent but gated on the SSO fix per the QBR. If SSO slips, the renewal slips. " +
      "Flagging as the top revenue risk this quarter.",
  },
];

const CHANNELS = [
  { id: "C_eng", name: "eng" },
  { id: "C_support", name: "support" },
  { id: "C_sales", name: "sales" },
];

function historyFor(channelId: string): unknown {
  const msgs = MESSAGES.filter((m) => m.channelId === channelId).map((m) => ({
    ts: stableTs(m.daysAgo),
    text: m.text,
    user: m.user.email,
    user_profile: { display_name: m.user.name },
  }));
  return { ok: true, messages: msgs, has_more: false, response_metadata: { next_cursor: "" } };
}

function routes(): SyntheticRoute[] {
  return [
    {
      match: pathIs("GET", "/api/conversations.list"),
      respond: () => ({
        ok: true,
        channels: CHANNELS.map((c) => ({ id: c.id, name: c.name, is_member: true })),
        response_metadata: { next_cursor: "" },
      }),
    },
    {
      match: pathIs("GET", "/api/conversations.history"),
      respond: (req) => historyFor(req.url.searchParams.get("channel") ?? ""),
    },
    {
      match: pathIs("GET", "/api/conversations.replies"),
      respond: (req) => {
        // Standalone messages: the "thread" is just the root message.
        const channel = req.url.searchParams.get("channel") ?? "";
        const ts = req.url.searchParams.get("ts") ?? "";
        const msg = MESSAGES.filter((m) => m.channelId === channel).find((m) => stableTs(m.daysAgo) === ts);
        const messages = msg
          ? [{ ts, text: msg.text, user: msg.user.email, user_profile: { display_name: msg.user.name } }]
          : [];
        return { ok: true, messages, has_more: false, response_metadata: { next_cursor: "" } };
      },
    },
    {
      match: pathIs("GET", "/api/chat.getPermalink"),
      respond: (req) => ({
        ok: true,
        permalink: `https://asterops.slack.com/archives/${req.url.searchParams.get("channel")}/p${(req.url.searchParams.get("message_ts") ?? "").replace(".", "")}`,
      }),
    },
    { match: pathIs("GET", "/api/auth.test"), respond: () => ({ ok: true, team_id: "T_ASTEROPS", user_id: "U_BOT" }) },
  ];
}

export const slackSeed: DemoConnectorSeed = {
  connectorKey: "slack",
  async read({ workspaceId, providerAccountId }) {
    const connector = new SlackConnector({
      client: createSlackTransport({ token: "xoxb-stub", fetcher: buildSyntheticFetch(routes()) }),
    });
    return readViaConnector("slack", { kind: "chat.thread", workspaceId, providerAccountId }, connector);
  },
};
