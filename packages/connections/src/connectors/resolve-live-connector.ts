// resolveLiveConnector: the single provider -> live wired Connector dispatch. Given a workspace +
// providerAccountId + the ExternalProvider, it resolves the credential from the vault (via the
// provider's live factory) and returns the wired Connector plus its read kind and connector id. Both
// the M3 sync loop (buildLiveSyncEffects) and the periodic health pass use this, so the
// provider -> factory -> connector mapping lives in ONE place (no per-call-site Google hardcoding).
//
// The Google branch is behavior-equivalent to buildServerConnectors + picking the gmail/calendar
// field; the other branches call the per-connector vault-backed factory. The synthesizers are
// optional: the sync loop injects them (so read() returns real derived content), the health pass
// omits them (it only calls healthCheck(), never read()).

import { err, ok, type AppResult } from "@connectai/result";
import type { Connector, ReadQuery } from "@connectai/connectors-core";
import type { ConnectorRegistry } from "@connectai/connectors-core";
import type { ExternalProvider } from "@connectai/database";
import { buildServerConnectors } from "./server-connectors.js";
import { buildGranolaConnector } from "./granola/server.js";
import { buildSlackConnector } from "./slack/server.js";
import { buildNotionConnector } from "./notion/server.js";
import { buildJiraConnector } from "./jira/server.js";
import type { GmailSynthesize } from "./gmail-connector.js";
import type { CalendarSynthesize } from "./calendar-connector.js";

// raw -> derived text synthesizer shared by the connector-platform connectors (Granola / Slack /
// Notion). Assignable to each connector's `{ text } => string | Promise<string>` Synthesize type.
export type TextSynthesize = (input: { text: string }) => Promise<string>;

export type LiveConnectorSynthesizers = {
  gmailSynthesize?: GmailSynthesize;
  calendarSynthesize?: CalendarSynthesize;
  textSynthesize?: TextSynthesize;
};

export type ResolvedLiveConnector = {
  // The OAuth / registry connector id.
  connectorId: string;
  // The dotted read kind this provider's read() expects.
  readKind: ReadQuery["kind"];
  connector: Connector;
};

export async function resolveLiveConnector(args: {
  workspaceId: string;
  providerAccountId: string;
  provider: ExternalProvider;
  registry?: ConnectorRegistry;
  fetcher?: typeof fetch;
  synthesizers?: LiveConnectorSynthesizers;
}): Promise<AppResult<ResolvedLiveConnector>> {
  const { workspaceId, providerAccountId, provider } = args;
  const synth = args.synthesizers ?? {};
  const base = {
    workspaceId,
    providerAccountId,
    ...(args.registry ? { registry: args.registry } : {}),
    ...(args.fetcher ? { fetcher: args.fetcher } : {}),
  };

  switch (provider) {
    case "GMAIL":
    case "GOOGLE_CALENDAR": {
      const built = await buildServerConnectors({
        ...base,
        ...(synth.gmailSynthesize ? { gmailSynthesize: synth.gmailSynthesize } : {}),
        ...(synth.calendarSynthesize ? { calendarSynthesize: synth.calendarSynthesize } : {}),
      });
      if (!built.ok) return built;
      return provider === "GOOGLE_CALENDAR"
        ? ok({ connectorId: "google-calendar", readKind: "calendar.event", connector: built.data.calendar })
        : ok({ connectorId: "gmail", readKind: "email.thread", connector: built.data.gmail });
    }
    case "GRANOLA": {
      const built = await buildGranolaConnector({
        ...base,
        ...(synth.textSynthesize ? { synthesize: synth.textSynthesize } : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "granola", readKind: "meeting.transcript", connector: built.data.granola });
    }
    case "SLACK": {
      const built = await buildSlackConnector({
        ...base,
        ...(synth.textSynthesize ? { synthesize: synth.textSynthesize } : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "slack", readKind: "chat.thread", connector: built.data.slack });
    }
    case "NOTION": {
      const built = await buildNotionConnector({
        ...base,
        ...(synth.textSynthesize ? { synthesize: synth.textSynthesize } : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "notion", readKind: "document", connector: built.data.notion });
    }
    case "JIRA": {
      const built = await buildJiraConnector({
        ...base,
        ...(synth.textSynthesize ? { synthesize: ({ rawText, facts, issueKey }) => synth.textSynthesize!({
          text: [
            rawText,
            `issue=${issueKey}`,
            `status=${facts.statusCategory}`,
            `priority=${facts.priorityBand}`,
            `blocker=${facts.blocker}`,
            facts.sprintState ? `sprint=${facts.sprintState}` : "",
            facts.epicExternalId ? `epic=${facts.epicExternalId}` : "",
          ].filter(Boolean).join("\n"),
        }) } : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "jira", readKind: "issue.item", connector: built.data.jira });
    }
    default:
      return err({
        code: "UNSUPPORTED_PROVIDER",
        message: `no live connector for provider ${String(provider)}`,
        statusHint: 412,
      });
  }
}
