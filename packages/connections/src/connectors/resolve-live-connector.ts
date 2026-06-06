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
import { buildCalendlyConnector } from "./calendly/server.js";
import { buildLinearConnector } from "./linear/server.js";
import { buildGitHubConnector } from "./github/server.js";
import { buildIntercomConnector } from "./intercom/server.js";
import { buildQuickBooksOnlineConnector } from "./quickbooks-online/server.js";
import { buildJiraConnector } from "./jira/server.js";
import { buildZoomConnector } from "./zoom/server.js";
import { buildStripeConnector } from "./stripe/server.js";
import { buildAttioConnector } from "./attio/server.js";
import { buildHubSpotConnector } from "./hubspot/server.js";
import { buildMicrosoft365Connector } from "./microsoft-365/server.js";
import { buildDiscordConnector } from "./discord/server.js";
import type { GmailSynthesize } from "./gmail-connector.js";
import type { CalendarSynthesize } from "./calendar-connector.js";
import type { CalendlySynthesize } from "./calendly-connector.js";
import type { LinearSynthesize } from "./linear-connector.js";
import type { HubSpotSynthesize } from "./hubspot-connector.js";

// raw -> derived text synthesizer shared by the connector-platform connectors (Granola / Slack /
// Notion). Assignable to each connector's `{ text } => string | Promise<string>` Synthesize type.
export type TextSynthesize = (input: { text: string }) => Promise<string>;

export type LiveConnectorSynthesizers = {
  gmailSynthesize?: GmailSynthesize;
  calendarSynthesize?: CalendarSynthesize;
  calendlySynthesize?: CalendlySynthesize;
  textSynthesize?: TextSynthesize;
  hubspotSynthesize?: HubSpotSynthesize;
};

export type ResolvedLiveConnector = {
  // The OAuth / registry connector id ('gmail' | 'google-calendar' | 'granola' | 'slack' | 'notion' | 'linear').
  connectorId: string;
  // The dotted read kind this provider's read() expects.
  readKind: ReadQuery["kind"];
  connector: Connector;
};

function linearSynthesisText(input: Parameters<LinearSynthesize>[0]): string {
  const lines: string[] = [];
  const add = (label: string, value: string | number | null | undefined): void => {
    if (value === null || value === undefined || value === "") return;
    lines.push(`${label}: ${String(value)}`);
  };

  add("Issue title (do not copy verbatim)", input.title);
  add("Description (do not copy verbatim)", input.description ?? undefined);

  const context = input.context;
  if (context.priority !== null && context.priority !== undefined) {
    const priority = context.priorityLabel
      ? `${context.priority} (${context.priorityLabel})`
      : String(context.priority);
    add("Priority", priority);
  }
  add("Estimate", context.estimate);
  add("Workflow state type", context.stateType);
  add("Project id", context.projectId);
  add("Project state", context.projectState);
  add("Cycle id", context.cycleId);
  add("Cycle number", context.cycleNumber);
  add("Team id", context.teamId);
  if (context.labelNames?.length) {
    add("Labels (do not copy verbatim)", context.labelNames.join(", "));
  }

  input.comments.forEach((comment, index) => {
    add(`Comment ${index + 1} (do not copy verbatim)`, comment);
  });

  return lines.join("\n");
}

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
    case "CALENDLY": {
      const built = await buildCalendlyConnector({
        ...base,
        ...(synth.calendlySynthesize ? { synthesize: synth.calendlySynthesize } : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "calendly", readKind: "calendar.event", connector: built.data.calendly });
    }
    case "LINEAR": {
      const built = await buildLinearConnector({
        ...base,
        ...(synth.textSynthesize
          ? {
              synthesize: async (input) =>
                synth.textSynthesize!({
                  text: linearSynthesisText(input),
                }),
            }
          : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "linear", readKind: "issue.item", connector: built.data.linear });
    }
    case "GITHUB": {
      const built = await buildGitHubConnector({
        ...base,
      });
      if (!built.ok) return built;
      return ok({ connectorId: "github", readKind: "issue.item", connector: built.data.github });
    }
    case "INTERCOM": {
      const built = await buildIntercomConnector({
        ...base,
        ...(synth.textSynthesize ? { synthesize: synth.textSynthesize } : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "intercom", readKind: "support.ticket", connector: built.data.intercom });
    }
    case "QUICKBOOKS_ONLINE": {
      const built = await buildQuickBooksOnlineConnector(base);
      if (!built.ok) return built;
      return ok({
        connectorId: "quickbooks-online",
        readKind: "payment",
        connector: built.data.quickbooksOnline,
      });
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
    case "ZOOM": {
      const built = await buildZoomConnector({
        ...base,
        ...(synth.textSynthesize ? { synthesize: synth.textSynthesize } : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "zoom", readKind: "meeting.transcript", connector: built.data.zoom });
    }
    case "STRIPE": {
      const built = await buildStripeConnector({
        ...base,
      });
      if (!built.ok) return built;
      return ok({ connectorId: "stripe", readKind: "payment", connector: built.data.stripe });
    }
    case "ATTIO": {
      const textSynthesize = synth.textSynthesize;
      const built = await buildAttioConnector({
        ...base,
        ...(textSynthesize
          ? { synthesize: ({ record }) => textSynthesize({ text: record.rawText }) }
          : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "attio", readKind: "crm.record", connector: built.data.attio });
    }
    case "HUBSPOT": {
      const built = await buildHubSpotConnector({
        ...base,
        ...(synth.hubspotSynthesize ? { synthesize: synth.hubspotSynthesize } : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "hubspot", readKind: "crm.record", connector: built.data.hubspot });
    }
    case "DISCORD": {
      const built = await buildDiscordConnector({
        ...base,
        ...(synth.textSynthesize ? { synthesize: synth.textSynthesize } : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "discord", readKind: "chat.thread", connector: built.data.discord });
    }
    case "MICROSOFT_365": {
      const built = await buildMicrosoft365Connector({
        ...base,
        ...(synth.textSynthesize
          ? { synthesize: ({ text }) => synth.textSynthesize!({ text }) }
          : {}),
      });
      if (!built.ok) return built;
      // MS365 is the one suite connector that advertises FOUR read kinds (capabilities().reads =
      // email.thread / calendar.event / document / chat.thread). resolveLiveConnector, however,
      // returns a SINGLE `readKind` because the M3 sync loop (buildLiveSyncEffects -> live.ts) builds
      // exactly one WindowedRead per connection and calls connector.read({ kind: readKind }) with it.
      // Per-record EpisodeKind is already derived from each LakeRecord's own `kind`
      // (episodeKindForReadKind in brain-sinks.ts), so the persistence layer is multi-kind-ready; the
      // gap is purely that the sync drives one kind per pass. The minimal correct handling here is to
      // return `email.thread` as the PRIMARY read kind so the existing single-kind sync + health pass
      // work unchanged. Driving all four surfaces (iterating capabilities().reads, one WindowedRead per
      // kind) is a sync-loop change deliberately left out of this transport PR; the connector + transport
      // fully support every kind today, so that follow-up is purely orchestration. Flagged in the report.
      return ok({
        connectorId: "microsoft-365",
        readKind: "email.thread",
        connector: built.data.microsoft365,
      });
    }
    default:
      return err({
        code: "UNSUPPORTED_PROVIDER",
        message: `no live connector for provider ${String(provider)}`,
        statusHint: 412,
      });
  }
}
