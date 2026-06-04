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
import { buildHubSpotConnector } from "./hubspot/server.js";
import type { GmailSynthesize } from "./gmail-connector.js";
import type { CalendarSynthesize } from "./calendar-connector.js";
import type { HubSpotDealSignal } from "./hubspot-connector.js";

// raw -> derived text synthesizer shared by the connector-platform connectors (Granola / Slack /
// Notion). Assignable to each connector's `{ text } => string | Promise<string>` Synthesize type.
export type TextSynthesize = (input: { text: string }) => Promise<string>;

export type LiveConnectorSynthesizers = {
  gmailSynthesize?: GmailSynthesize;
  calendarSynthesize?: CalendarSynthesize;
  textSynthesize?: TextSynthesize;
};

export type ResolvedLiveConnector = {
  // The OAuth / registry connector id ('gmail' | 'google-calendar' | 'granola' | 'slack' | 'notion' | 'hubspot').
  connectorId: string;
  // The dotted read kind this provider's read() expects.
  readKind: ReadQuery["kind"];
  connector: Connector;
};

function hubSpotSynthesisText(signal: HubSpotDealSignal): string {
  const lines: string[] = [];
  const add = (label: string, value: string | number | boolean | null | undefined): void => {
    if (value === null || value === undefined || value === "") return;
    lines.push(`${label}: ${String(value)}`);
  };

  add("CRM record type", "deal");
  add("Deal stage id", signal.stage);
  add("Pipeline id", signal.pipeline);
  add("Amount class", signal.amountClass);
  add("Close timing", signal.closeTiming);
  add("Owner assigned", signal.ownerAssigned);
  add("Associated company count", signal.companyAssociationCount);
  add("Associated contact count", signal.contactAssociationCount);
  add("Engagement signal", signal.recentEngagementSignal);
  add("Sales activity count", signal.salesActivityCount);
  add("Contacted count", signal.contactedCount);
  add("Stalled", signal.stalled);
  add("Updated at", signal.updatedAt?.toISOString());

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
    case "HUBSPOT": {
      const built = await buildHubSpotConnector({
        ...base,
        ...(synth.textSynthesize
          ? {
              synthesize: async ({ deal }) =>
                synth.textSynthesize!({
                  text: hubSpotSynthesisText(deal),
                }),
            }
          : {}),
      });
      if (!built.ok) return built;
      return ok({ connectorId: "hubspot", readKind: "crm.record", connector: built.data.hubspot });
    }
    default:
      return err({
        code: "UNSUPPORTED_PROVIDER",
        message: `no live connector for provider ${String(provider)}`,
        statusHint: 412,
      });
  }
}
