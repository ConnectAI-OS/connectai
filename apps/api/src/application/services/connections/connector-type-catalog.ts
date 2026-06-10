import {
  ConnectorMechanism,
  TosRisk,
  type PrismaClient,
} from "@connectai/database";
import { err, ok, type AppResult } from "@connectai/result";

type ConnectorTypeCatalogEntry = {
  displayName: string;
  mechanism: ConnectorMechanism;
  capabilities: Record<string, string[]>;
  tosRisk: TosRisk;
};

const CONNECTOR_TYPE_CATALOG = {
  gmail: {
    displayName: "Gmail",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["email_thread"], act: ["send_email_reply"] },
    tosRisk: TosRisk.LOW,
  },
  google_calendar: {
    displayName: "Google Calendar",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["calendar_event"], act: ["create_calendar_event", "update_calendar_event"] },
    tosRisk: TosRisk.LOW,
  },
  granola: {
    displayName: "Granola",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["meeting_transcript"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  slack: {
    displayName: "Slack",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["chat_thread"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  notion: {
    displayName: "Notion",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["document"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  stripe: {
    displayName: "Stripe",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["payment"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  calendly: {
    displayName: "Calendly",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["calendar_event"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  linear: {
    displayName: "Linear",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["issue_item"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  github: {
    displayName: "GitHub",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["issue_item"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  intercom: {
    displayName: "Intercom",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["support_ticket"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  quickbooks_online: {
    displayName: "QuickBooks Online",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["payment"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  jira: {
    displayName: "Jira",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["issue_item"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  zoom: {
    displayName: "Zoom",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["meeting_transcript"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  attio: {
    displayName: "Attio",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["crm_record"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  hubspot: {
    displayName: "HubSpot",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["crm_record"], act: [] },
    tosRisk: TosRisk.LOW,
  },
  discord: {
    displayName: "Discord",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["chat_thread"], act: [] },
    tosRisk: TosRisk.MEDIUM,
  },
  microsoft_365: {
    displayName: "Microsoft 365",
    mechanism: ConnectorMechanism.API,
    capabilities: { read: ["email_thread", "calendar_event", "document", "chat_thread"], act: [] },
    tosRisk: TosRisk.LOW,
  },
} satisfies Record<string, ConnectorTypeCatalogEntry>;

export type ConnectorTypeCatalogKey = keyof typeof CONNECTOR_TYPE_CATALOG;

export async function ensureConnectorType(
  prisma: PrismaClient,
  key: string,
): Promise<AppResult<{ id: string }>> {
  const entry = CONNECTOR_TYPE_CATALOG[key as ConnectorTypeCatalogKey];
  if (!entry) {
    return err({
      code: "CONNECTOR_TYPE_CATALOG_MISSING",
      message: `No connector type catalog entry exists for ${key}.`,
      statusHint: 500,
    });
  }

  const connectorType = await prisma.connectorType.upsert({
    where: { key },
    create: {
      key,
      mechanism: entry.mechanism,
      capabilities: entry.capabilities,
      tosRisk: entry.tosRisk,
      displayName: entry.displayName,
    },
    update: {
      mechanism: entry.mechanism,
      capabilities: entry.capabilities,
      tosRisk: entry.tosRisk,
      displayName: entry.displayName,
    },
    select: { id: true },
  });

  return ok(connectorType);
}
