import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// Every table carries tenant_id, and every query filters on it.

const createdAt = () =>
  timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  // Blocks every agent of the tenant at once.
  killSwitch: boolean('kill_switch').notNull().default(false),
  killSwitchReason: text('kill_switch_reason'),
  // A monthly limit on checked actions for this tenant alone, on a hosted
  // service that meters usage (docs/adr/0024). Null means the server's
  // default allowance; 0 means no limit.
  actionLimit: integer('action_limit'),
  // When on, an agent key that is bound to no agent is refused, and none
  // can be made (docs/adr/0034). Off by default.
  boundKeysOnly: boolean('bound_keys_only').notNull().default(false),
  // When on, the gateway offers an agent only the tools a person approved,
  // as they were approved (docs/adr/0038). Off by default.
  approvedToolsOnly: boolean('approved_tools_only').notNull().default(false),
  // When on, an admin key no longer signs a person in to the dashboard and
  // no longer answers an approval (docs/adr/0040). Off by default.
  peopleOnly: boolean('people_only').notNull().default(false),
  // The public id this organisation's passports carry (docs/adr/0041). Made
  // the first time one is asked for.
  passportOrgId: text('passport_org_id').unique(),
  // Whether outside agents are admitted on a passport: 'none', or 'listed'
  // for the organisations in admitted_orgs. Off by default.
  // Whether this organisation's figures are counted in the pooled benchmark,
  // and whether it may read it (docs/adr/0043). Off by default.
  benchmarkOptIn: boolean('benchmark_opt_in').notNull().default(false),
  admitPassports: text('admit_passports')
    .$type<'none' | 'listed'>()
    .notNull()
    .default('none'),
  createdAt: createdAt(),
});

// The organisations whose agents this one admits on a passport
// (docs/adr/0041), by their public id.
export const admittedOrgs = pgTable('admitted_orgs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  orgId: text('org_id').notNull(),
  label: text('label').notNull(),
  addedAt: timestamp('added_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
  addedBy: text('added_by').notNull(),
  removedAt: timestamp('removed_at', { withTimezone: true, mode: 'date' }),
});

// Each passport shown to this organisation, once, with what was answered.
export const passportsSeen = pgTable(
  'passports_seen',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    passportId: text('passport_id').notNull(),
    orgId: text('org_id').notNull(),
    orgName: text('org_name').notNull(),
    agent: text('agent').notNull(),
    admitted: boolean('admitted').notNull(),
    reason: text('reason'),
    // The rules it did not meet, when that is why (docs/adr/0045).
    unmet: jsonb('unmet').$type<string[]>(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.passportId] })],
);

// People who sign in to the dashboard as themselves, with a passkey
// (docs/adr/0040). Removed, never deleted, so the record still names them.
export const people = pgTable('people', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  email: text('email').notNull(),
  name: text('name').notNull(),
  role: text('role').$type<'viewer' | 'approver' | 'admin'>().notNull(),
  createdAt: createdAt(),
  createdBy: text('created_by').notNull(),
  removedAt: timestamp('removed_at', { withTimezone: true, mode: 'date' }),
  // A salted scrypt hash, never the password (ADR 0046). Null for none.
  passwordHash: text('password_hash'),
  passwordSetAt: timestamp('password_set_at', { withTimezone: true, mode: 'date' }),
  failedSignIns: integer('failed_sign_ins').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true, mode: 'date' }),
});

// Billing (docs/adr/0051): where an organisation stands with the payment
// provider. No card and no invoice is held here.
export const billingAccounts = pgTable('billing_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .unique()
    .references(() => tenants.id),
  providerCustomerId: text('provider_customer_id'),
  providerSubscriptionId: text('provider_subscription_id'),
  status: text('status')
    .$type<'none' | 'active' | 'past_due' | 'cancelled'>()
    .notNull()
    .default('none'),
  currentPeriodEnd: timestamp('current_period_end', { withTimezone: true, mode: 'date' }),
  reportedThrough: timestamp('reported_through', { withTimezone: true, mode: 'date' }),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
});

// The cover programme (docs/adr/0052): who joined, on what terms, and
// what they claimed.
export const programmeEnrolments = pgTable('programme_enrolments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  status: text('status').$type<'enrolled' | 'left'>().notNull().default('enrolled'),
  provider: text('provider').notNull(),
  termsVersion: text('terms_version').notNull(),
  termsUrl: text('terms_url').notNull(),
  capMinor: bigint('cap_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'date' }).notNull(),
  acceptedBy: text('accepted_by').notNull(),
  leftAt: timestamp('left_at', { withTimezone: true, mode: 'date' }),
  leftBy: text('left_by'),
});

export interface ProgrammeCheck {
  key: string;
  ok: boolean;
  detail: string;
}

export const programmeClaims = pgTable('programme_claims', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  enrolmentId: uuid('enrolment_id')
    .notNull()
    .references(() => programmeEnrolments.id),
  incidentId: uuid('incident_id').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull(),
  status: text('status')
    .$type<'submitted' | 'approved' | 'declined' | 'paid' | 'withdrawn'>()
    .notNull()
    .default('submitted'),
  checks: jsonb('checks').$type<ProgrammeCheck[]>().notNull(),
  submittedAt: timestamp('submitted_at', { withTimezone: true, mode: 'date' }).notNull(),
  submittedBy: text('submitted_by').notNull(),
  decidedMinor: bigint('decided_minor', { mode: 'number' }),
  decidedAt: timestamp('decided_at', { withTimezone: true, mode: 'date' }),
  decidedBy: text('decided_by'),
  reason: text('reason'),
  paidAt: timestamp('paid_at', { withTimezone: true, mode: 'date' }),
});

// Incidents (docs/adr/0050): what went wrong, kept together.
export const incidents = pgTable('incidents', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  title: text('title').notNull(),
  summary: text('summary'),
  status: text('status').$type<'open' | 'closed'>().notNull().default('open'),
  openedAt: timestamp('opened_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
  openedBy: text('opened_by').notNull(),
  closedAt: timestamp('closed_at', { withTimezone: true, mode: 'date' }),
  closedBy: text('closed_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
});

export const incidentItems = pgTable('incident_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  incidentId: uuid('incident_id')
    .notNull()
    .references(() => incidents.id),
  kind: text('kind').$type<'decision' | 'loss' | 'cost' | 'note'>().notNull(),
  decisionId: uuid('decision_id'),
  lossId: uuid('loss_id'),
  costKind: text('cost_kind').$type<
    'response' | 'remediation' | 'compensation' | 'legal' | 'other'
  >(),
  amountMinor: bigint('amount_minor', { mode: 'number' }),
  currency: text('currency'),
  text: text('text'),
  addedAt: timestamp('added_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
  addedBy: text('added_by').notNull(),
});

// Riskbound Certified (docs/adr/0049): a certificate an organisation holds
// while it meets the published standard.
export const certificates = pgTable('certificates', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  publicId: text('public_id').notNull().unique(),
  name: text('name').notNull(),
  domain: text('domain').notNull(),
  standard: text('standard').notNull(),
  statement: jsonb('statement').$type<Record<string, unknown>>().notNull(),
  signature: jsonb('signature').$type<Record<string, unknown>>().notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
  issuedBy: text('issued_by').notNull(),
  status: text('status').$type<'certified' | 'lapsed'>().notNull().default('certified'),
  checkedAt: timestamp('checked_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
  failing: jsonb('failing').$type<string[]>().notNull().default([]),
  listedAt: timestamp('listed_at', { withTimezone: true, mode: 'date' }),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true, mode: 'date' }),
});

// What an admin says a tool exposes (docs/adr/0047). One row for a tool.
export const toolExposures = pgTable(
  'tool_exposures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    tool: text('tool').notNull(),
    kinds: jsonb('kinds').$type<string[]>().notNull().default([]),
    setBy: text('set_by').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex('tool_exposures_tool_uq').on(t.tenantId, t.tool)],
);

// The public half of each person's passkeys. Nothing here can sign in.
export const personPasskeys = pgTable('person_passkeys', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  personId: uuid('person_id')
    .notNull()
    .references(() => people.id),
  credentialId: text('credential_id').notNull().unique(),
  publicKey: text('public_key').notNull(),
  counter: bigint('counter', { mode: 'number' }).notNull().default(0),
  transports: text('transports'),
  label: text('label'),
  createdAt: createdAt(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'date' }),
  removedAt: timestamp('removed_at', { withTimezone: true, mode: 'date' }),
});

// A signed-in browser of a person. Only the SHA-256 of its token is kept.
export const personSessions = pgTable('person_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  tokenHash: text('token_hash').notNull().unique(),
  personId: uuid('person_id')
    .notNull()
    .references(() => people.id),
  // Null for a session opened with a password (ADR 0046).
  passkeyId: uuid('passkey_id').references(() => personPasskeys.id),
  role: text('role').$type<'viewer' | 'approver' | 'admin'>().notNull(),
  createdAt: createdAt(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
});

// One-time links to add a passkey, and challenges that have been used. Only
// the SHA-256 of each is kept.
export const personTokens = pgTable('person_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  kind: text('kind').$type<'link' | 'once'>().notNull(),
  personId: uuid('person_id').references(() => people.id),
  createdAt: createdAt(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true, mode: 'date' }),
});

// Attack tests: a fixed pack of known attacks tried against the live policy
// and setup, and the report of each run (docs/adr/0039).
export const attackTests = pgTable('attack_tests', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  pack: text('pack').notNull(),
  ranAt: timestamp('ran_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  ranBy: text('ran_by').notNull(),
  passed: integer('passed').notNull(),
  failed: integer('failed').notNull(),
  notRun: integer('not_run').notNull(),
  report: jsonb('report').$type<Record<string, unknown>>().notNull(),
  signature: jsonb('signature').$type<Record<string, unknown>>(),
  publicId: text('public_id'),
  publicName: text('public_name'),
  publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
  // Set when the organisation put the published report in the public list
  // (docs/adr/0045). One report for an organisation at a time.
  listedAt: timestamp('listed_at', { withTimezone: true, mode: 'date' }),
});

// What an organisation requires of an outside agent, read against its
// passport (docs/adr/0045). One row for an organisation.
export const requirements = pgTable('requirements', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id),
  rules: jsonb('rules').$type<Record<string, unknown>>().notNull().default({}),
  // When on, a passport that does not meet the rules is not admitted.
  enforce: boolean('enforce').notNull().default(false),
  publicId: text('public_id'),
  publicName: text('public_name'),
  publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
  updatedBy: text('updated_by').notNull(),
});

// The tools each agent is offered, by the hash of their definition, and the
// hash a person approved (docs/adr/0038).
export const agentTools = pgTable(
  'agent_tools',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    agentKey: text('agent_key').notNull(),
    server: text('server').notNull(),
    tool: text('tool').notNull(),
    seenHash: text('seen_hash').notNull(),
    approvedHash: text('approved_hash'),
    // Finding codes from screening the description. Never the text.
    findings: jsonb('findings').$type<string[]>().notNull().default([]),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    changedAt: timestamp('changed_at', { withTimezone: true, mode: 'date' }),
    approvedAt: timestamp('approved_at', { withTimezone: true, mode: 'date' }),
    approvedBy: text('approved_by'),
  },
  (t) => [uniqueIndex('agent_tools_uq').on(t.tenantId, t.agentKey, t.server, t.tool)],
);

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    name: text('name').notNull(),
    // First characters of the key, shown in listings so a key can be told apart.
    prefix: text('prefix').notNull(),
    // SHA-256 of the full key. The key itself is never stored.
    keyHash: text('key_hash').notNull(),
    role: text('role').$type<ApiKeyRole>().notNull(),
    createdAt: createdAt(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    // When the key last authenticated a request, to the minute or so. Not
    // evidence: a hint for spotting keys nobody uses.
    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [uniqueIndex('api_keys_key_hash_uq').on(t.keyHash)],
);

export const agents = pgTable(
  'agents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    // The name agent code uses, for example "support-bot".
    key: text('key').notNull(),
    name: text('name').notNull(),
    status: text('status').$type<AgentStatus>().notNull().default('active'),
    // Null means no cap. Amounts are in minor units (cents).
    dailySpendCapMinor: bigint('daily_spend_cap_minor', { mode: 'number' }),
    ratePerMinute: integer('rate_per_minute'),
    // The budget for one run of this agent (docs/adr/0033). Null means no
    // limit. Counted from the decisions made in the run.
    runMaxActions: integer('run_max_actions'),
    runMaxSpendMinor: bigint('run_max_spend_minor', { mode: 'number' }),
    runMaxMinutes: integer('run_max_minutes'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex('agents_tenant_key_uq').on(t.tenantId, t.key)],
);

export const policies = pgTable(
  'policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    version: integer('version').notNull(),
    // Cedar policy text. Never edited in place: a change is a new version.
    source: text('source').notNull(),
    sourceHash: text('source_hash').notNull(),
    note: text('note'),
    active: boolean('active').notNull().default(false),
    createdAt: createdAt(),
    activatedAt: timestamp('activated_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [uniqueIndex('policies_tenant_version_uq').on(t.tenantId, t.version)],
);

// Current state of each decision. A read model: it can be rebuilt from events.
export const decisions = pgTable(
  'decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    // Null when the request named an agent that is not registered.
    agentId: uuid('agent_id').references(() => agents.id),
    agentKey: text('agent_key').notNull(),
    tool: text('tool').notNull(),
    params: jsonb('params').$type<Record<string, unknown>>().notNull(),
    outcome: text('outcome').$type<Outcome>().notNull(),
    status: text('status').$type<DecisionStatus>().notNull(),
    reasons: jsonb('reasons').$type<string[]>().notNull(),
    policyVersion: integer('policy_version'),
    amountMinor: bigint('amount_minor', { mode: 'number' }),
    currency: text('currency'),
    idempotencyKey: text('idempotency_key'),
    // How the request arrived. 'gateway' only when a gateway key made the
    // request, and then gateway_key_id names it. 'sdk' is what the client
    // says and proves nothing. Null for a direct API call or an older client
    // (ADR 0012).
    via: text('via').$type<DecisionVia>(),
    // The gateway key that made the request, set from the key, never from
    // the body. This is the field Watch trusts (ADR 0012).
    gatewayKeyId: uuid('gateway_key_id').references(() => apiKeys.id),
    // What the behaviour model said about the action when it was decided:
    // method, score, band and signals (docs/adr/0021). Null for decisions
    // made before the model existed.
    behaviour: jsonb('behaviour').$type<Record<string, unknown>>(),
    // What content screening found in the action when it was decided:
    // finding codes, where and how many, never the text (docs/adr/0027).
    // Null for decisions made before screening existed.
    screening: jsonb('screening').$type<Record<string, unknown>>(),
    // What the action exposes: a customer, the public, money or data, and
    // whether that was stated or guessed (docs/adr/0047). Null for older
    // decisions.
    exposure: jsonb('exposure').$type<{ kinds: string[]; source: string }>(),
    // The run and step this decision was made in, when the caller said
    // (docs/adr/0029). No foreign key: a decision is recorded whether or not
    // the run's steps ever arrive.
    runId: uuid('run_id'),
    stepId: text('step_id'),
    // What the run had used before this decision, as the policy read it
    // (docs/adr/0033). Null outside a run, and for older decisions.
    runSeen: jsonb('run_seen').$type<RunSeen>(),
    // Whether the caller said it could do a dry run. Kept so a policy can
    // be replayed against this decision later (docs/adr/0031). Null for
    // decisions made before it was recorded.
    dryRunSupported: boolean('dry_run_supported'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('decisions_tenant_idem_uq').on(t.tenantId, t.idempotencyKey),
    index('decisions_spend_idx').on(t.tenantId, t.agentId, t.createdAt),
    // A decision marked as made through the gateway must name the gateway
    // key that made it.
    check(
      'decisions_gateway_via_ck',
      sql`${t.via} is distinct from 'gateway' or ${t.gatewayKeyId} is not null`,
    ),
  ],
);

export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    decisionId: uuid('decision_id')
      .notNull()
      .references(() => decisions.id),
    status: text('status').$type<ApprovalStatus>().notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    resolvedBy: text('resolved_by'),
    note: text('note'),
    createdAt: createdAt(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    uniqueIndex('approvals_decision_uq').on(t.decisionId),
    index('approvals_tenant_status_idx').on(t.tenantId, t.status),
  ],
);

// The evidence. Append-only and hash-chained per tenant: each row stores the
// hash of the row before it. Never updated, never deleted.
export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    type: text('type').$type<EventType>().notNull(),
    // Null for events that are not about one decision, such as a kill switch.
    decisionId: uuid('decision_id'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    prevHash: text('prev_hash').notNull(),
    hash: text('hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull(),
    // Signature over the 32 bytes of `hash`, base64. Null for events written
    // before signing was turned on. See docs/adr/0007.
    signature: text('signature'),
    signingKeyId: text('signing_key_id'),
    signatureAlg: text('signature_alg').$type<SignatureAlgorithm>(),
  },
  (t) => [uniqueIndex('events_tenant_seq_uq').on(t.tenantId, t.seq)],
);

// Every public key that has ever signed evidence, so events signed before a
// key rotation still verify. Public keys only: a private key is never
// stored. This is the one table without tenant_id, because the signing key
// belongs to the server, not to a tenant, and the table holds nothing about
// any tenant. Readers look up only the key ids a tenant's events name. See
// docs/adr/0007.
export const signingKeys = pgTable('signing_keys', {
  // As written to events.signing_key_id.
  keyId: text('key_id').primaryKey(),
  algorithm: text('algorithm').$type<SignatureAlgorithm>().notNull(),
  publicKeyPem: text('public_key_pem').notNull(),
  // When a server first registered the key, at startup, before it signed
  // anything with it.
  firstUsedAt: timestamp('first_used_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
  // When a server started with a different key. A key verifies only events
  // dated inside its window, first_used_at to retired_at, give or take 15
  // minutes (ADR 0009).
  retiredAt: timestamp('retired_at', { withTimezone: true, mode: 'date' }),
});

// 'gateway' keys belong to a Riskbound gateway and may decide only for the
// agents they are bound to (ADR 0012).
// 'feed' keys read the security feed and nothing else (docs/adr/0042).
export type ApiKeyRole = 'agent' | 'admin' | 'gateway' | 'feed';
export type DecisionVia = 'sdk' | 'gateway';
export type AgentStatus = 'active' | 'paused' | 'killed';
export type Outcome = 'allow' | 'ask_human' | 'dry_run' | 'block';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export type DecisionStatus =
  | 'allowed'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'dry_run'
  | 'blocked'
  | 'executed'
  | 'failed';
export type EventType =
  | 'decision.made'
  | 'approval.resolved'
  | 'approval.expired'
  | 'decision.result'
  | 'policy.activated'
  | 'agent.status_changed'
  | 'tenant.kill_switch_changed'
  | 'tenant.bound_keys_only_changed'
  | 'slack.settings_changed'
  | 'slack.approver_changed'
  | 'gateway_key.created'
  | 'gateway_key.revoked'
  | 'api_key.created'
  | 'api_key.revoked'
  | 'sso.settings_changed'
  | 'sso.signed_in'
  | 'run.closed'
  | 'traces.settings_changed'
  | 'run.content_read'
  | 'alerts.settings_changed'
  | 'approvals.settings_changed'
  | 'run.stopped'
  | 'agent.run_budget_changed'
  | 'result.screened'
  | 'tool.changed'
  | 'tool.approved'
  // People who sign in as themselves (docs/adr/0040).
  | 'person.added'
  | 'person.link_made'
  | 'person.role_changed'
  | 'person.removed'
  | 'person.passkey_added'
  | 'person.passkey_removed'
  | 'person.signed_in'
  // A password beside a passkey (docs/adr/0046).
  // What an admin says a tool exposes (docs/adr/0047).
  | 'tool.exposure_set'
  // Billing (docs/adr/0051).
  | 'billing.changed'
  // The cover programme (docs/adr/0052).
  | 'programme.enrolled'
  | 'programme.left'
  | 'programme.claim_submitted'
  | 'programme.claim_withdrawn'
  | 'programme.claim_decided'
  | 'programme.claim_paid'
  // Incidents (docs/adr/0050).
  | 'incident.opened'
  | 'incident.item_added'
  | 'incident.closed'
  | 'incident.reopened'
  // Riskbound Certified (docs/adr/0049).
  | 'certificate.issued'
  | 'certificate.withdrawn'
  | 'certificate.lapsed'
  | 'certificate.restored'
  | 'certificate.listed'
  | 'person.password_set'
  | 'person.sign_in_held'
  | 'tenant.people_only_changed'
  // Passports (docs/adr/0041).
  | 'passport.issued'
  | 'passport.presented'
  | 'passport.admission_changed'
  // Alerts, so the record and the feed hold them (docs/adr/0042).
  | 'alert.raised'
  | 'alert.resolved'
  // What a failure cost, and the pooled benchmark (docs/adr/0043).
  | 'loss.recorded'
  | 'loss.updated'
  | 'tenant.benchmark_opt_in_changed'
  // Cover and claims (Enterprise, docs/adr/0044).
  | 'cover.activated'
  | 'cover.ended'
  | 'claim.opened'
  | 'claim.submitted'
  | 'claim.decided'
  | 'claim.paid'
  | 'claim.withdrawn'
  | 'tenant.approved_tools_only_changed'
  | 'attack_test.ran'
  | 'attack_test.published'
  // Requirements and the public list (docs/adr/0045).
  | 'attack_test.listed'
  | 'requirements.changed'
  | 'requirements.published';
// Ed25519 as in RFC 8032, or ECDSA on P-256 over SHA-256 with a DER-encoded
// signature. See docs/adr/0007.
export type SignatureAlgorithm = 'ed25519' | 'ecdsa-p256-sha256';

// ---- Evidence sealing (Phase 3, Enterprise). The evidence_seals and
// evidence_seal_status tables are made by migration 0003, and their Drizzle
// definitions are in ee/src/db/schema.ts. Community code never reads them
// (docs/adr/0018).

// ---- Watch (Phase 4). See docs/adr/0010.

// A saved risk score for one agent: the five parts, the inputs each was
// computed from, and why. A read model, not evidence: a score can always be
// recomputed from decisions and events. Rows are only ever added, so a
// score's history can be shown.
export const riskScores = pgTable(
  'risk_scores',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    agentKey: text('agent_key').notNull(),
    // Version of the scoring method, so old rows stay readable after it changes.
    method: text('method').notNull(),
    // 0 to 100, higher is riskier. Null when there was not enough data.
    overall: integer('overall'),
    // The whole score: parts, inputs, reasons, window.
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull(),
    windowStart: timestamp('window_start', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    windowEnd: timestamp('window_end', { withTimezone: true, mode: 'date' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('risk_scores_tenant_agent_idx').on(t.tenantId, t.agentKey, t.createdAt)],
);

// ---- Traces. See docs/adr/0029.

// abandoned: closed by Riskbound because the caller never ended it.
export type RunStatus = 'open' | 'ok' | 'error' | 'abandoned';
export type StepKind = 'model' | 'retrieval' | 'tool' | 'guardrail' | 'agent' | 'other';
export type StepSource = 'sdk' | 'gateway';

// One text a step read or wrote, as its name, length and SHA-256. The text
// itself is never sent to Riskbound.
export interface StepText {
  name: string;
  chars: number;
  sha256: string;
}

// One run of an agent: the steps it reports, tied together. The id is made
// by the caller, so steps and decisions can name it before it is stored.
export const runs = pgTable(
  'runs',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    id: uuid('id').notNull(),
    agentKey: text('agent_key').notNull(),
    name: text('name'),
    status: text('status').$type<RunStatus>().notNull().default('open'),
    // The caller's clock.
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true, mode: 'date' }),
    stepCount: integer('step_count').notNull().default(0),
    // Set when the run is closed: the SHA-256 of its steps and decisions,
    // also written to the evidence log in a run.closed event.
    digest: text('digest'),
    closedEventSeq: bigint('closed_event_seq', { mode: 'number' }),
    // When the steps were deleted, after the retention period. The seal
    // stays in the evidence log.
    purgedAt: timestamp('purged_at', { withTimezone: true, mode: 'date' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'runs_pk', columns: [t.tenantId, t.id] }),
    index('runs_tenant_started_idx').on(t.tenantId, t.startedAt),
    index('runs_tenant_agent_idx').on(t.tenantId, t.agentKey, t.startedAt),
  ],
);

// One step of a run, as reported. Written once and never changed.
export const runSteps = pgTable(
  'run_steps',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    runId: uuid('run_id').notNull(),
    // 16 hex characters, made by the caller.
    id: text('id').notNull(),
    parentId: text('parent_id'),
    // The caller's counter, for a stable order.
    seq: integer('seq').notNull(),
    kind: text('kind').$type<StepKind>().notNull(),
    name: text('name').notNull(),
    status: text('status').$type<'ok' | 'error'>().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true, mode: 'date' }).notNull(),
    // Only the keys in STEP_ATTRIBUTES (src/modules/traces/steps.ts).
    attrs: jsonb('attrs').$type<Record<string, string | number>>().notNull().default({}),
    io: jsonb('io').$type<StepText[]>().notNull().default([]),
    // What content screening found in the texts this step sent, as codes
    // and places (ADR 0027). Null when it sent no text.
    screening: jsonb('screening').$type<Record<string, unknown>>(),
    // Who reported it, from the key, never from the body.
    source: text('source').$type<StepSource>().notNull(),
    apiKeyId: uuid('api_key_id').notNull(),
    // The server's clock.
    receivedAt: timestamp('received_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ name: 'run_steps_pk', columns: [t.tenantId, t.runId, t.id] })],
);

export type TraceContentMode = 'none' | 'store';

// Whether a tenant keeps the text of its traces, and for how long. No row
// means the defaults: nothing kept.
export const traceSettings = pgTable('trace_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id),
  contentMode: text('content_mode').$type<TraceContentMode>().notNull().default('none'),
  contentRetentionDays: integer('content_retention_days').notNull().default(7),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
});

// The text of one thing a step read or wrote, kept only when the tenant has
// turned storing on and the caller asked for it. It has an expiry and is
// deleted after it. Never in the evidence log.
export const runStepContent = pgTable(
  'run_step_content',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    runId: uuid('run_id').notNull(),
    stepId: text('step_id').notNull(),
    name: text('name').notNull(),
    body: text('body').notNull(),
    // Of the whole text, which may be longer than what is kept.
    chars: integer('chars').notNull(),
    sha256: text('sha256').notNull(),
    truncated: boolean('truncated').notNull().default(false),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: 'run_step_content_pk',
      columns: [t.tenantId, t.runId, t.stepId, t.name],
    }),
    index('run_step_content_expires_idx').on(t.expiresAt),
  ],
);

// ---- Slack approvals. See docs/adr/0011.

// Where a tenant's approval requests go in Slack. One row per tenant. The
// team id is checked on every button press, so a press from another Slack
// workspace is refused.
export const slackSettings = pgTable('slack_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id),
  teamId: text('team_id').notNull(),
  channelId: text('channel_id').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
});

// Who may answer an approval from Slack, and the name recorded when they
// do. A Slack user not listed here cannot approve or deny. Every change is
// an event.
export const slackApprovers = pgTable(
  'slack_approvers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    slackUserId: text('slack_user_id').notNull(),
    approver: text('approver').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('slack_approvers_tenant_user_uq').on(t.tenantId, t.slackUserId)],
);

// ---- Gateway keys. See docs/adr/0012.

// The agents one key may decide for: every gateway key, and each agent key
// that is bound (docs/adr/0034). Fixed when the key is created: to change
// the list, issue a new key and revoke the old one. The table keeps the name
// it had when only gateway keys were bound.
export const gatewayKeyAgents = pgTable(
  'gateway_key_agents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    apiKeyId: uuid('api_key_id')
      .notNull()
      .references(() => apiKeys.id),
    agentKey: text('agent_key').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('gateway_key_agents_key_agent_uq').on(t.apiKeyId, t.agentKey),
    index('gateway_key_agents_tenant_key_idx').on(t.tenantId, t.apiKeyId),
  ],
);

// ---- Alerts. See docs/adr/0030.

// What an alert is about. Each kind has one rule, which an organisation can
// turn off or tune.
export const ALERT_KINDS = [
  'blocked_repeatedly',
  'secret_found',
  'injection_found',
  'unusual_action',
  'risk_score_high',
  'kill_switch_on',
  'evidence_check_failed',
  'run_limit_reached',
  'tool_changed',
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export type AlertStatus = 'open' | 'resolved';

// One rule as stored. A kind that takes no number ignores `threshold`, and
// only blocked_repeatedly reads `windowMinutes`.
export interface AlertRule {
  enabled: boolean;
  threshold?: number;
  windowMinutes?: number;
}

// Who is emailed when an action waits for a person (docs/adr/0035). No row
// means the email is on and goes to the address the invite was sent to.
export const approvalSettings = pgTable('approval_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id),
  emailEnabled: boolean('email_enabled').notNull().default(true),
  emailTo: text('email_to').array().notNull().default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
});

// An organisation's own rules. No row means the defaults.
export const alertSettings = pgTable('alert_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id),
  rules: jsonb('rules')
    .$type<Partial<Record<AlertKind, AlertRule>>>()
    .notNull()
    .default({}),
  // Whether a raised alert is emailed to the organisation, where the server
  // has a receiver that sends email (ADR 0030, second addendum).
  emailEnabled: boolean('email_enabled').notNull().default(true),
  // Who it is emailed to. Empty means the address the invite was sent to.
  emailTo: text('email_to').array().notNull().default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
});

// Running totals for each agent, one row for each minute it acted in
// (docs/adr/0032). A trigger on decisions keeps them (drizzle/0027), so the
// API only reads this table. A check reads it in place of adding up every
// earlier decision.
export const agentMinutes = pgTable(
  'agent_minutes',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id),
    minute: timestamp('minute', { withTimezone: true }).notNull(),
    // Every decision made for the agent in this minute, whatever the outcome.
    attempts: integer('attempts').notNull().default(0),
    // The amounts of this minute's decisions that count against the daily cap.
    spentMinor: bigint('spent_minor', { mode: 'number' }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.agentId, t.minute] })],
);

// What one agent has used in one run so far (docs/adr/0033).
export interface RunSeen {
  actions: number;
  spent_minor: number;
  minutes: number;
}

// Running totals for each agent in each run, kept by the same trigger as
// agent_minutes (migration 0030). The API only reads them.
export const runTotals = pgTable(
  'run_totals',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    runId: uuid('run_id').notNull(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id),
    firstAt: timestamp('first_at', { withTimezone: true, mode: 'date' }).notNull(),
    lastAt: timestamp('last_at', { withTimezone: true, mode: 'date' }).notNull(),
    // Every decision made in the run, whatever the outcome.
    actions: integer('actions').notNull().default(0),
    spentMinor: bigint('spent_minor', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.runId, t.agentId] }),
    index('run_totals_last_idx').on(t.tenantId, t.lastAt),
  ],
);

// A run a person stopped. Written once: a stopped run stays stopped.
export const runStops = pgTable(
  'run_stops',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    runId: uuid('run_id').notNull(),
    stoppedAt: timestamp('stopped_at', { withTimezone: true, mode: 'date' }).notNull(),
    stoppedBy: text('stopped_by').notNull(),
    reason: text('reason'),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.runId] })],
);

// Something a person should look at. A read model, not evidence: every
// alert can be traced to decisions and events, which are. At most one open
// alert for each kind and agent; a repeat adds to its count. agent_key is
// the empty string for an alert about the whole organisation.
export const alerts = pgTable(
  'alerts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    kind: text('kind').$type<AlertKind>().notNull(),
    agentKey: text('agent_key').notNull().default(''),
    status: text('status').$type<AlertStatus>().notNull().default('open'),
    summary: text('summary').notNull(),
    // Counts, codes and ids. Never params or text.
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull(),
    // The decision that raised it first, when one did.
    decisionId: uuid('decision_id'),
    occurrences: integer('occurrences').notNull().default(1),
    firstSeenAt: timestamp('first_seen_at', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'date' }).notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'date' }),
    resolvedBy: text('resolved_by'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('alerts_open_uq')
      .on(t.tenantId, t.kind, t.agentKey)
      .where(sql`${t.status} = 'open'`),
    index('alerts_tenant_seen_idx').on(t.tenantId, t.lastSeenAt),
  ],
);

// ---- SSO for the dashboard (Enterprise). The sso_settings and
// user_sessions tables are made by migration 0010, and their Drizzle
// definitions are in ee/src/db/schema.ts. Community code never reads them
// (docs/adr/0018).

// What a failure cost (docs/adr/0043): a loss an agent's action caused, as
// a person recorded it.
export const LOSS_KINDS = [
  'wrong_amount',
  'wrong_recipient',
  'duplicate',
  'should_not_have_run',
  'unauthorised',
  'data',
  'other',
] as const;
export type LossKind = (typeof LOSS_KINDS)[number];

export const losses = pgTable(
  'losses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    // Null when the action never went through Riskbound.
    decisionId: uuid('decision_id').references(() => decisions.id),
    decisionOutcome: text('decision_outcome').$type<Outcome>(),
    agentKey: text('agent_key').notNull(),
    tool: text('tool'),
    kind: text('kind').$type<LossKind>().notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    recoveredMinor: bigint('recovered_minor', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).notNull(),
    status: text('status').$type<'open' | 'closed'>().notNull().default('open'),
    // A person's own words. Never written to the evidence log.
    note: text('note'),
    recordedAt: timestamp('recorded_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    recordedBy: text('recorded_by').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('losses_tenant_time_idx').on(t.tenantId, t.occurredAt),
    index('losses_tenant_agent_idx').on(t.tenantId, t.agentKey),
  ],
);
