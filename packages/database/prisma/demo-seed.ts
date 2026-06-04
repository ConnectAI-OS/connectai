// Idempotent DEMO seed for the ConnectAI queryable demo (stage/queryable-demo).
//
// SEPARATE from the lean seed.ts (which stays minimal: workspace + owner +
// connector catalog). This seed adds REAL grounding so the /query path has
// facts to answer over, plus a connected-looking provider account and a PENDING
// proposal so the approve -> ledger e2e has a target.
//
// What it creates for the seeded workspace `wsp_seed_default`:
//   - 7 BrainFact rows (APPROVED, bi-temporal, derived `statement` + a
//     `{provider, externalId, permalink}` breadcrumb) telling a small coherent
//     company story. Statements are DERIVED text (allowed, database.md sec 3);
//     no raw bodies, no participant emails (first-name / opaque handle only).
//   - A brain Connection (google_calendar) the proposal targets.
//   - A READY ProviderConnection + ProviderAccount (GMAIL) + a Credential whose
//     plaintext is best-effort written to the vault under `cred_<id>` so the
//     account "looks" connected (refresh-token-only shape).
//   - One Insight + one PENDING ProposedAction (actionType
//     `create_or_update_calendar_event`) drafting a calendar event, so the
//     approval -> EXECUTED -> ledger e2e has a concrete proposal id.
//
// Idempotent: stable ids + upserts everywhere. Re-runnable after the lean seed.
//
// No em dashes (CLAUDE.md).

import {
  PrismaClient,
  BrainFactKind,
  BrainStatus,
  ConnectionStatus,
  ConnectorMechanism,
  CredentialType,
  DerivedEntityKind,
  ExternalProvider,
  ProviderAccountKind,
  ProposedActionState,
  TosRisk,
} from '../src/generated/prisma/index.js'

const prisma = new PrismaClient()

const WORKSPACE_ID = 'wsp_seed_default'

// Stable demo ids so every re-run upserts the same rows.
const CALENDAR_CONNECTOR_KEY = 'google_calendar'
const INTERCOM_CONNECTOR_KEY = 'intercom'
const BRAIN_CONNECTION_ID = 'con_demo_calendar'
const INTERCOM_BRAIN_CONNECTION_ID = 'con_demo_intercom'
const PROVIDER_CONNECTION_ID = 'pcn_demo_gmail'
const PROVIDER_ACCOUNT_ID = 'pac_demo_gmail'
const CREDENTIAL_LABEL = 'gmail_oauth'
const INTERCOM_PROVIDER_CONNECTION_ID = 'pcn_demo_intercom'
const INTERCOM_PROVIDER_ACCOUNT_ID = 'pac_demo_intercom'
const INTERCOM_CREDENTIAL_LABEL = 'intercom_oauth'
const INSIGHT_ID = 'ins_demo_board_prep'
const PROPOSAL_ID = 'pra_demo_board_prep'

// A fixed transaction-time floor for the bi-temporal columns so re-runs are stable.
const VALID_FROM = new Date('2026-05-01T00:00:00.000Z')

// The little company story. Each fact is a DERIVED statement (never a raw body)
// plus a plausible gmail/calendar breadcrumb.
const DEMO_FACTS: ReadonlyArray<{
  id: string
  factKey: string
  kind: BrainFactKind
  statement: string
  confidence: number
  breadcrumb: { provider: string; externalId: string; permalink: string }
}> = [
  {
    id: 'fct_demo_board_meeting',
    factKey: 'q3_board_meeting',
    kind: BrainFactKind.DECISION,
    statement: 'The Q3 board meeting is scheduled for 2026-07-15 at 10:00am.',
    confidence: 0.96,
    breadcrumb: {
      provider: 'google_calendar',
      externalId: 'evt_q3board_0715',
      permalink: 'https://calendar.google.com/event?eid=evt_q3board_0715',
    },
  },
  {
    id: 'fct_demo_acme_contract',
    factKey: 'acme_contract',
    kind: BrainFactKind.CONTEXT,
    statement: 'Acme Corp signed a $42,000 annual contract on 2026-05-20.',
    confidence: 0.94,
    breadcrumb: {
      provider: 'gmail',
      externalId: 'msg_acme_contract_0520',
      permalink: 'https://mail.google.com/mail/u/0/#all/msg_acme_contract_0520',
    },
  },
  {
    id: 'fct_demo_refund_policy',
    factKey: 'refund_policy',
    kind: BrainFactKind.POLICY,
    statement: 'The refund policy allows returns within 30 days of purchase.',
    confidence: 0.98,
    breadcrumb: {
      provider: 'gmail',
      externalId: 'msg_refund_policy_def',
      permalink: 'https://mail.google.com/mail/u/0/#all/msg_refund_policy_def',
    },
  },
  {
    id: 'fct_demo_acme_contact',
    factKey: 'acme_primary_contact',
    kind: BrainFactKind.CONTEXT,
    statement: 'Maria is the primary contact at Acme Corp.',
    confidence: 0.9,
    breadcrumb: {
      provider: 'gmail',
      externalId: 'msg_acme_intro_0418',
      permalink: 'https://mail.google.com/mail/u/0/#all/msg_acme_intro_0418',
    },
  },
  {
    id: 'fct_demo_renewal',
    factKey: 'acme_renewal_window',
    kind: BrainFactKind.CONTEXT,
    statement: 'The Acme Corp contract is up for renewal on 2027-05-20.',
    confidence: 0.88,
    breadcrumb: {
      provider: 'google_calendar',
      externalId: 'evt_acme_renewal_2027',
      permalink: 'https://calendar.google.com/event?eid=evt_acme_renewal_2027',
    },
  },
  {
    id: 'fct_demo_support_sla',
    factKey: 'support_sla',
    kind: BrainFactKind.POLICY,
    statement: 'Support requests are answered within one business day.',
    confidence: 0.93,
    breadcrumb: {
      provider: 'gmail',
      externalId: 'msg_support_sla_def',
      permalink: 'https://mail.google.com/mail/u/0/#all/msg_support_sla_def',
    },
  },
  {
    id: 'fct_demo_pricing_pref',
    factKey: 'pricing_preference',
    kind: BrainFactKind.PREFERENCE,
    statement: 'The team prefers annual contracts over monthly billing for new deals.',
    confidence: 0.85,
    breadcrumb: {
      provider: 'gmail',
      externalId: 'msg_pricing_pref_def',
      permalink: 'https://mail.google.com/mail/u/0/#all/msg_pricing_pref_def',
    },
  },
]

const INTERCOM_FACTS: ReadonlyArray<{
  id: string
  factKey: string
  kind: BrainFactKind
  statement: string
  confidence: number
  breadcrumb: { provider: string; externalId: string }
}> = [
  {
    id: 'fct_demo_intercom_billing_export',
    factKey: 'intercom_billing_export_gap',
    kind: BrainFactKind.CONTEXT,
    statement:
      'Intercom support shows billing export is blocked for date-filtered invoices and needs a support follow-up; the product gap is date-filter export reliability and the current resolution is escalation to support operations.',
    confidence: 0.91,
    breadcrumb: {
      provider: 'INTERCOM',
      externalId: 'ic-ticket-billing-export-2026-06-04',
    },
  },
  {
    id: 'fct_demo_intercom_finance_delay',
    factKey: 'intercom_finance_reporting_pain',
    kind: BrainFactKind.CONTEXT,
    statement:
      'Intercom support shows the customer pain is finance reporting delay from unavailable billing exports.',
    confidence: 0.88,
    breadcrumb: {
      provider: 'INTERCOM',
      externalId: 'ic-ticket-billing-export-2026-06-04',
    },
  },
]

async function seedFacts(): Promise<number> {
  for (const fact of [...DEMO_FACTS, ...INTERCOM_FACTS]) {
    await prisma.brainFact.upsert({
      where: { id: fact.id },
      update: {
        statement: fact.statement,
        confidence: fact.confidence,
        status: BrainStatus.APPROVED,
        breadcrumb: fact.breadcrumb,
      },
      create: {
        id: fact.id,
        workspaceId: WORKSPACE_ID,
        factKey: fact.factKey,
        kind: fact.kind,
        statement: fact.statement,
        confidence: fact.confidence,
        validFrom: VALID_FROM,
        validTo: null,
        status: BrainStatus.APPROVED,
        breadcrumb: fact.breadcrumb,
      },
    })
  }
  return DEMO_FACTS.length + INTERCOM_FACTS.length
}

async function seedConnectedAccount(): Promise<void> {
  // A Credential metadata row + best-effort vault write so the account "looks"
  // connected. The plaintext is a refresh-token-only shape. The vault write is
  // best-effort: when Infisical soft-failed in dev:stack, the metadata row alone
  // is enough for the demo (no act actually dials Google; the act is dev-stubbed).
  const credential = await prisma.credential.upsert({
    where: { workspaceId_label: { workspaceId: WORKSPACE_ID, label: CREDENTIAL_LABEL } },
    update: { type: CredentialType.GMAIL_OAUTH },
    create: { workspaceId: WORKSPACE_ID, label: CREDENTIAL_LABEL, type: CredentialType.GMAIL_OAUTH },
    select: { id: true },
  })

  try {
    // Lazy import so a missing/soft-failed vault never blocks fact + proposal seeding.
    const { saveCredential } = await import('@connectai/vault')
    await saveCredential(WORKSPACE_ID, CREDENTIAL_LABEL, CredentialType.GMAIL_OAUTH, {
      provider: 'GMAIL',
      refreshToken: 'demo-refresh-token-not-real',
      emailAddress: 'owner@cobrain.local',
      scopes: ['https://www.googleapis.com/auth/gmail.send'],
    })
    console.log('    vault: wrote cred_' + credential.id + ' (refresh-token-only demo shape)')
  } catch (e) {
    console.log(
      '    vault: skipped live write (metadata row cred_' +
        credential.id +
        ' is sufficient for the demo): ' +
        (e instanceof Error ? e.message : String(e)),
    )
  }

  const providerConnection = await prisma.providerConnection.upsert({
    where: { workspaceId_provider: { workspaceId: WORKSPACE_ID, provider: ExternalProvider.GMAIL } },
    update: { status: ConnectionStatus.READY, credentialId: credential.id },
    create: {
      id: PROVIDER_CONNECTION_ID,
      workspaceId: WORKSPACE_ID,
      provider: ExternalProvider.GMAIL,
      status: ConnectionStatus.READY,
      accountLabel: 'Gmail (demo)',
      credentialId: credential.id,
    },
    select: { id: true },
  })

  await prisma.providerAccount.upsert({
    where: {
      connectionId_kind_externalAccountId: {
        connectionId: providerConnection.id,
        kind: ProviderAccountKind.GMAIL_MAILBOX,
        externalAccountId: 'owner@cobrain.local',
      },
    },
    update: { status: ConnectionStatus.READY, credentialId: credential.id },
    create: {
      id: PROVIDER_ACCOUNT_ID,
      workspaceId: WORKSPACE_ID,
      connectionId: providerConnection.id,
      credentialId: credential.id,
      provider: ExternalProvider.GMAIL,
      kind: ProviderAccountKind.GMAIL_MAILBOX,
      status: ConnectionStatus.READY,
      externalAccountId: 'owner@cobrain.local',
      displayName: 'Gmail - owner@cobrain.local',
    },
  })
}

async function seedIntercomMockConnection(): Promise<void> {
  const intercomConnector = await prisma.connectorType.upsert({
    where: { key: INTERCOM_CONNECTOR_KEY },
    update: { displayName: 'Intercom', mechanism: ConnectorMechanism.API, tosRisk: TosRisk.LOW },
    create: {
      key: INTERCOM_CONNECTOR_KEY,
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['support_ticket'], act: [] },
      tosRisk: TosRisk.LOW,
      displayName: 'Intercom',
    },
    select: { id: true },
  })

  await prisma.connection.upsert({
    where: { id: INTERCOM_BRAIN_CONNECTION_ID },
    update: {
      status: ConnectionStatus.READY,
      lastSyncAt: new Date('2026-06-04T12:00:00.000Z'),
      config: { mock: true },
    },
    create: {
      id: INTERCOM_BRAIN_CONNECTION_ID,
      workspaceId: WORKSPACE_ID,
      connectorTypeId: intercomConnector.id,
      status: ConnectionStatus.READY,
      lastSyncAt: new Date('2026-06-04T12:00:00.000Z'),
      config: { mock: true },
    },
  })

  const credential = await prisma.credential.upsert({
    where: { workspaceId_label: { workspaceId: WORKSPACE_ID, label: INTERCOM_CREDENTIAL_LABEL } },
    update: { type: CredentialType.INTERCOM_OAUTH },
    create: {
      workspaceId: WORKSPACE_ID,
      label: INTERCOM_CREDENTIAL_LABEL,
      type: CredentialType.INTERCOM_OAUTH,
    },
    select: { id: true },
  })

  try {
    const { saveCredential } = await import('@connectai/vault')
    await saveCredential(WORKSPACE_ID, INTERCOM_CREDENTIAL_LABEL, CredentialType.INTERCOM_OAUTH, {
      provider: 'intercom',
      accessToken: 'demo-intercom-token-not-real',
      scopes: ['read_conversations'],
    })
    console.log('    vault: wrote cred_' + credential.id + ' (Intercom demo token shape)')
  } catch (e) {
    console.log(
      '    vault: skipped Intercom mock write (metadata row cred_' +
        credential.id +
        ' is sufficient for the demo): ' +
        (e instanceof Error ? e.message : String(e)),
    )
  }

  const providerConnection = await prisma.providerConnection.upsert({
    where: { workspaceId_provider: { workspaceId: WORKSPACE_ID, provider: ExternalProvider.INTERCOM } },
    update: {
      status: ConnectionStatus.READY,
      credentialId: credential.id,
      accountLabel: 'Intercom (demo)',
      accountUrl: 'https://app.intercom.com',
      metadata: { mock: true },
    },
    create: {
      id: INTERCOM_PROVIDER_CONNECTION_ID,
      workspaceId: WORKSPACE_ID,
      provider: ExternalProvider.INTERCOM,
      status: ConnectionStatus.READY,
      accountLabel: 'Intercom (demo)',
      accountUrl: 'https://app.intercom.com',
      credentialId: credential.id,
      metadata: { mock: true },
    },
    select: { id: true },
  })

  await prisma.providerAccount.upsert({
    where: {
      connectionId_kind_externalAccountId: {
        connectionId: providerConnection.id,
        kind: ProviderAccountKind.INTERCOM_WORKSPACE,
        externalAccountId: 'demo-intercom-workspace',
      },
    },
    update: {
      status: ConnectionStatus.READY,
      credentialId: credential.id,
      displayName: 'Intercom (demo)',
      accountUrl: 'https://app.intercom.com',
      metadata: { mock: true },
    },
    create: {
      id: INTERCOM_PROVIDER_ACCOUNT_ID,
      workspaceId: WORKSPACE_ID,
      connectionId: providerConnection.id,
      credentialId: credential.id,
      provider: ExternalProvider.INTERCOM,
      kind: ProviderAccountKind.INTERCOM_WORKSPACE,
      status: ConnectionStatus.READY,
      externalAccountId: 'demo-intercom-workspace',
      displayName: 'Intercom (demo)',
      accountUrl: 'https://app.intercom.com',
      metadata: { mock: true },
    },
  })
}

async function seedProposal(): Promise<void> {
  // A brain-side Connection (google_calendar) the proposal targets. The
  // connector-act-port resolves this connection's connector type, then a READY
  // provider account. In dev the act is stubbed (see the dev-stub act port), so
  // no real Calendar API call is made.
  const calendarConnector = await prisma.connectorType.findUnique({
    where: { key: CALENDAR_CONNECTOR_KEY },
    select: { id: true },
  })
  if (!calendarConnector) {
    throw new Error(
      'Missing connectorType ' +
        CALENDAR_CONNECTOR_KEY +
        '. Run the lean seed (npm run db:seed) before the demo seed.',
    )
  }

  await prisma.connection.upsert({
    where: { id: BRAIN_CONNECTION_ID },
    update: { status: ConnectionStatus.READY },
    create: {
      id: BRAIN_CONNECTION_ID,
      workspaceId: WORKSPACE_ID,
      connectorTypeId: calendarConnector.id,
      status: ConnectionStatus.READY,
      config: {},
    },
  })

  await prisma.insight.upsert({
    where: { id: INSIGHT_ID },
    update: {},
    create: {
      id: INSIGHT_ID,
      workspaceId: WORKSPACE_ID,
      observation: 'The Q3 board meeting on 2026-07-15 has no prep block scheduled.',
      rationale: 'Board meetings benefit from a dedicated prep session the day before.',
      confidence: 0.82,
      insightType: 'SCHEDULING_GAP',
    },
  })

  // The PENDING proposal. actionType MUST be a registered tool name with a
  // persistence redactor (create_or_update_calendar_event) so resume.ts can
  // redact the payload fail-closed before the ledger write. draftPayload matches
  // that tool's input schema.
  await prisma.proposedAction.upsert({
    where: { id: PROPOSAL_ID },
    // Reset to PENDING on re-run so the approve e2e is repeatable.
    update: {
      state: ProposedActionState.PENDING,
      approvedByUserId: null,
      decidedAt: null,
      executedAt: null,
      actionLedgerEntryId: null,
    },
    create: {
      id: PROPOSAL_ID,
      insightId: INSIGHT_ID,
      workspaceId: WORKSPACE_ID,
      connectionId: BRAIN_CONNECTION_ID,
      actionType: 'create_or_update_calendar_event',
      state: ProposedActionState.PENDING,
      draftPayload: {
        operation: 'CREATE',
        title: 'Q3 board meeting prep',
        startTime: '2026-07-14T15:00:00.000Z',
        endTime: '2026-07-14T16:00:00.000Z',
        description: 'Prep block ahead of the Q3 board meeting.',
      },
    },
  })
}

// A demo breadcrumb (the durable provenance shape: provider + externalId +
// permalink). Demo-only derived provenance, never raw provider content.
function crumb(provider: string, externalId: string): { provider: string; externalId: string; permalink: string } {
  return { provider, externalId, permalink: `https://example.test/${provider}/${externalId}` }
}

// Brain content for the knowledge bank: DerivedEntity rows (Entities) +
// ProceduralRecord rows keyed by prefix (voice. / policy. / playbook.). All
// derived/demo statements, never raw provider bodies (database.md section 2).
async function seedBrain(): Promise<void> {
  const entities: ReadonlyArray<{ id: string; entityKey: string; kind: DerivedEntityKind }> = [
    { id: 'den_demo_acme', entityKey: 'Acme Corp', kind: DerivedEntityKind.CUSTOMER },
    { id: 'den_demo_dana', entityKey: 'Dana at Sequoia', kind: DerivedEntityKind.PERSON },
    { id: 'den_demo_maya', entityKey: 'Maya (recurring 1:1)', kind: DerivedEntityKind.PERSON },
  ]
  for (const e of entities) {
    await prisma.derivedEntity.upsert({
      where: { id: e.id },
      update: { entityKey: e.entityKey, kind: e.kind },
      create: {
        id: e.id,
        workspaceId: WORKSPACE_ID,
        entityKey: e.entityKey,
        kind: e.kind,
        attributes: {},
        status: BrainStatus.APPROVED,
        breadcrumb: crumb('gmail', e.id),
      },
    })
  }

  const procedures: ReadonlyArray<{
    id: string
    procedureKey: string
    title: string
    statement: string
    status: BrainStatus
  }> = [
    { id: 'prc_voice_open', procedureKey: 'voice.opening', title: 'Greeting', statement: 'Opens warm and direct, "Hi [first name]," with an em dash, never "Dear".', status: BrainStatus.APPROVED },
    { id: 'prc_voice_apology', procedureKey: 'voice.apology', title: 'Apologies', statement: 'Apologizes briefly for delays, never over-explains. Keeps it to one clause.', status: BrainStatus.APPROVED },
    { id: 'prc_voice_signoff', procedureKey: 'voice.signoff', title: 'Sign off', statement: 'Signs off "Talk soon," for warm threads, "Best," for new contacts.', status: BrainStatus.APPROVED },
    { id: 'prc_policy_discount', procedureKey: 'policy.discount', title: 'Discounts', statement: 'Never offer more than a 20% annual discount without my sign off.', status: BrainStatus.APPROVED },
    { id: 'prc_policy_turnaround', procedureKey: 'policy.turnaround', title: 'Turnaround', statement: 'Standard customer turnaround we promise is two business days.', status: BrainStatus.APPROVED },
    { id: 'prc_policy_apology_pending', procedureKey: 'policy.apology_clause', title: 'Apology length', statement: 'Keep apologies to one clause (learned from a recent edit).', status: BrainStatus.PROPOSED },
    { id: 'prc_playbook_nudge', procedureKey: 'playbook.investor_nudge', title: 'Investor nudge', statement: 'When an investor thread goes quiet for 5 days mid-raise, send a light nudge with one fresh metric.', status: BrainStatus.APPROVED },
  ]
  for (const p of procedures) {
    await prisma.proceduralRecord.upsert({
      where: { id: p.id },
      update: { title: p.title, statement: p.statement, status: p.status, isCurrent: true },
      create: {
        id: p.id,
        workspaceId: WORKSPACE_ID,
        procedureKey: p.procedureKey,
        title: p.title,
        statement: p.statement,
        isCurrent: true,
        status: p.status,
        validFrom: VALID_FROM,
        breadcrumb: crumb('gmail', p.id),
      },
    })
  }
}

// Extra read-only insights (no proposal) so the feed shows a richer stream like
// the handoff. Each is a derived observation + rationale + a breadcrumb.
async function seedExtraInsights(): Promise<void> {
  const rows: ReadonlyArray<{
    id: string
    observation: string
    rationale: string
    confidence: number
    insightType: string
    relatedEntityId?: string
  }> = [
    {
      id: 'ins_demo_sequoia',
      observation: 'A Sequoia partner asked about the data room twice and has not heard back in 2 days.',
      rationale: 'Stalled investor diligence threads slow the round; your standard turnaround is same day during a raise.',
      confidence: 0.86,
      insightType: 'STALLED_THREAD',
      relatedEntityId: 'den_demo_dana',
    },
    {
      id: 'ins_demo_maya',
      observation: 'Your 1:1 with Maya moved twice this week and is not on the calendar for Friday.',
      rationale: 'Recurring 1:1s that fall off the calendar tend to lapse for weeks.',
      confidence: 0.78,
      insightType: 'SCHEDULING_GAP',
      relatedEntityId: 'den_demo_maya',
    },
    {
      id: 'ins_demo_leads',
      observation: 'Three leads from last week launch went cold, no reply after the first touch.',
      rationale: 'Low confidence: two of the three are warm intros, where tone matters, worth a glance.',
      confidence: 0.52,
      insightType: 'COLD_LEADS',
    },
  ]
  for (const r of rows) {
    await prisma.insight.upsert({
      where: { id: r.id },
      update: { dismissedAt: null },
      create: {
        id: r.id,
        workspaceId: WORKSPACE_ID,
        observation: r.observation,
        rationale: r.rationale,
        confidence: r.confidence,
        insightType: r.insightType,
        relatedEntityId: r.relatedEntityId ?? null,
      },
    })
  }
}

// A durable trialing subscription so the demo workspace is entitled (reaches the
// product surfaces) without a manual DB edit. Entitlement = status in
// {active, trialing} (packages/database/src/entitlement.ts).
async function seedSubscription(): Promise<void> {
  const now = new Date('2026-06-01T00:00:00.000Z')
  const end = new Date('2026-06-15T00:00:00.000Z')
  await prisma.subscription.upsert({
    where: { workspaceId: WORKSPACE_ID },
    update: { status: 'trialing', currentPeriodEnd: end },
    create: {
      id: 'sub_demo_seed',
      workspaceId: WORKSPACE_ID,
      stripeId: 'sub_stripe_demo_seed',
      stripeCustomerId: 'cus_demo_seed',
      status: 'trialing',
      currentPeriodStart: now,
      currentPeriodEnd: end,
    },
  })
}

async function main(): Promise<void> {
  // Ensure the launch connector catalog + workspace exist (lean seed). The demo
  // seed assumes the lean seed has run; we re-assert the workspace defensively.
  await prisma.workspace.upsert({
    where: { id: WORKSPACE_ID },
    update: {},
    create: { id: WORKSPACE_ID, name: 'ConnectAI Dev Workspace' },
  })

  // Defensively ensure the calendar connector exists (the lean seed creates it).
  await prisma.connectorType.upsert({
    where: { key: CALENDAR_CONNECTOR_KEY },
    update: {},
    create: {
      key: CALENDAR_CONNECTOR_KEY,
      mechanism: ConnectorMechanism.API,
      capabilities: { read: ['calendar_event'], act: ['create_calendar_event', 'update_calendar_event'] },
      tosRisk: TosRisk.LOW,
      displayName: 'Google Calendar',
    },
  })

  const factCount = await seedFacts()
  await seedConnectedAccount()
  await seedIntercomMockConnection()
  await seedProposal()
  await seedBrain()
  await seedExtraInsights()
  await seedSubscription()

  console.log('Demo seed complete:', {
    workspace: WORKSPACE_ID,
    facts: factCount,
    proposalId: PROPOSAL_ID,
    providerAccount: PROVIDER_ACCOUNT_ID,
    intercomProviderAccount: INTERCOM_PROVIDER_ACCOUNT_ID,
    brainConnection: BRAIN_CONNECTION_ID,
    intercomBrainConnection: INTERCOM_BRAIN_CONNECTION_ID,
  })
}

main()
  .then(async () => {
    await prisma.$disconnect()
  })
  .catch(async (err) => {
    console.error(err)
    await prisma.$disconnect()
    process.exit(1)
  })
