// Idempotent seed for ConnectAI MVP-0.
// Seeds one Workspace, one privileged OWNER User, and the launch ConnectorType rows
// (gmail + google_calendar, both API). Re-runnable: all writes are upserts.

import {
  PrismaClient,
  ConnectorMechanism,
  TosRisk,
  UserRole,
} from '../src/generated/prisma/index.js';

const prisma = new PrismaClient();

const WORKSPACE_ID = 'wsp_seed_default';
const USER_ID = 'usr_seed_owner';

async function main(): Promise<void> {
  const workspace = await prisma.workspace.upsert({
    where: { id: WORKSPACE_ID },
    update: { name: 'ConnectAI Dev Workspace' },
    create: {
      id: WORKSPACE_ID,
      name: 'ConnectAI Dev Workspace',
    },
  });

  const user = await prisma.user.upsert({
    where: { authSubjectId: 'dev-owner-subject' },
    update: { email: 'fastpuma21@gmail.com', role: UserRole.OWNER },
    create: {
      id: USER_ID,
      workspaceId: workspace.id,
      authSubjectId: 'dev-owner-subject',
      email: 'fastpuma21@gmail.com',
      role: UserRole.OWNER,
    },
  });

  const gmail = await prisma.connectorType.upsert({
    where: { key: 'gmail' },
    update: { displayName: 'Gmail', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'gmail',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['email_thread'], act: ['send_email_reply'] },
      tosRisk: TosRisk.LOW,
      displayName: 'Gmail',
    },
  });

  const calendar = await prisma.connectorType.upsert({
    where: { key: 'google_calendar' },
    update: {
      displayName: 'Google Calendar',
      mechanism: ConnectorMechanism.API,
      tosRisk: TosRisk.LOW,
    },
    create: {
      key: 'google_calendar',
      mechanism: ConnectorMechanism.API,
      capabilities: {
        read: ['calendar_event'],
        act: ['create_calendar_event', 'update_calendar_event'],
      },
      tosRisk: TosRisk.LOW,
      displayName: 'Google Calendar',
    },
  });

  // Granola (connector-platform): read-only meeting-notes source, API mechanism, key-paste (grn_).
  const granola = await prisma.connectorType.upsert({
    where: { key: 'granola' },
    update: { displayName: 'Granola', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'granola',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['meeting_transcript'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Granola',
    },
  });

  // Slack (connector-platform): read-only chat threads, OAuth API mechanism.
  const slack = await prisma.connectorType.upsert({
    where: { key: 'slack' },
    update: { displayName: 'Slack', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'slack',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['chat_thread'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Slack',
    },
  });

  // Notion (connector-platform): read-only documents, OAuth public-integration API mechanism.
  const notion = await prisma.connectorType.upsert({
    where: { key: 'notion' },
    update: { displayName: 'Notion', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'notion',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['document'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Notion',
    },
  });
  // Stripe (connector-platform): read-only payment signal source, Stripe Apps OAuth API mechanism.
  const stripe = await prisma.connectorType.upsert({
    where: { key: 'stripe' },
    update: { displayName: 'Stripe', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'stripe',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['payment'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Stripe',
    },
  });

  // Calendly (connector-platform): read-only scheduled events with invitee context, OAuth API mechanism.
  const calendly = await prisma.connectorType.upsert({
    where: { key: 'calendly' },
    update: { displayName: 'Calendly', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'calendly',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['calendar_event'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Calendly',
    },
  })

  // Linear (connector-platform): read-only engineering issue items, OAuth API mechanism.
  const linear = await prisma.connectorType.upsert({
    where: { key: 'linear' },
    update: { displayName: 'Linear', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'linear',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['issue_item'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Linear',
    },
  })

  // GitHub (connector-platform): read-only issue and pull-request signal via GitHub App API.
  const github = await prisma.connectorType.upsert({
    where: { key: 'github' },
    update: { displayName: 'GitHub', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'github',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['issue_item'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'GitHub',
    },
  })

  // Intercom (connector-platform): read-only support and sales conversations, OAuth API mechanism.
  const intercom = await prisma.connectorType.upsert({
    where: { key: 'intercom' },
    update: { displayName: 'Intercom', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'intercom',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['support_ticket'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Intercom',
    },
  })

  // QuickBooks Online (connector-platform): read-only accounting payments and transactions.
  const quickbooksOnline = await prisma.connectorType.upsert({
    where: { key: 'quickbooks_online' },
    update: { displayName: 'QuickBooks Online', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'quickbooks_online',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['payment'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'QuickBooks Online',
    },
  })

  // Jira (connector-platform): read-only issue tracker items, OAuth API mechanism.
  const jira = await prisma.connectorType.upsert({
    where: { key: 'jira' },
    update: { displayName: 'Jira', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'jira',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['issue_item'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Jira',
    },
  })

  // Zoom (connector-platform): read-only cloud recording transcripts, OAuth API mechanism.
  const zoom = await prisma.connectorType.upsert({
    where: { key: 'zoom' },
    update: { displayName: 'Zoom', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'zoom',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['meeting_transcript'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Zoom',
    },
  })

  // Attio (connector-platform): read-only CRM records, OAuth API mechanism.
  const attio = await prisma.connectorType.upsert({
    where: { key: 'attio' },
    update: { displayName: 'Attio', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'attio',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['crm_record'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Attio',
    },
  })

  // HubSpot (connector-platform): read-only CRM deal records, OAuth public-app API mechanism.
  const hubspot = await prisma.connectorType.upsert({
    where: { key: 'hubspot' },
    update: { displayName: 'HubSpot', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'hubspot',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['crm_record'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'HubSpot',
    },
  })

  // Discord (connector-platform): read-only chat.thread records over Discord REST, authenticated as a
  // bot (Discord user OAuth cannot read channel message history). Bot-token paste onboarding.
  const discord = await prisma.connectorType.upsert({
    where: { key: 'discord' },
    update: { displayName: 'Discord', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.MEDIUM },
    create: {
      key: 'discord',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['chat_thread'], act: [] },
      tosRisk: TosRisk.MEDIUM,
      displayName: 'Discord',
    },
  })

  // Microsoft 365 (connector-platform): one suite connector over Microsoft Graph that reads four
  // surfaces (Outlook mail, Outlook calendar, OneDrive/SharePoint documents, Teams chat), read-only,
  // OAuth API mechanism.
  const microsoft365 = await prisma.connectorType.upsert({
    where: { key: 'microsoft_365' },
    update: { displayName: 'Microsoft 365', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: 'microsoft_365',
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['email_thread', 'calendar_event', 'document', 'chat_thread'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Microsoft 365',
    },
  })

  console.log('Seed complete:', {
    workspace: workspace.id,
    user: user.id,
    connectorTypes: [gmail.key, calendar.key, granola.key, slack.key, notion.key, calendly.key, linear.key, github.key, intercom.key, quickbooksOnline.key, jira.key, zoom.key, stripe.key, attio.key, hubspot.key, discord.key, microsoft365.key],
  })
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
