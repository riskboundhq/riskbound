import type { PersonRole } from '../../../src/modules/auth/dashboard-sso';
import {
  bigint,
  boolean,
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
import { decisions, losses, tenants } from '../../../src/db/schema';

// The tables only Enterprise features read and write (docs/adr/0018). The
// migrations that make them stay in drizzle/, in the one linear journal,
// so every database has them whichever edition runs. Community code never
// queries them.

const createdAt = () =>
  timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();

// ---- Evidence sealing. See docs/adr/0009.

// One row per object written to the evidence bucket: a tenant's events
// first_seq to last_seq, sealed outside our database under S3 Object Lock.
// Append-only, like events: never updated, never deleted.
export const evidenceSeals = pgTable(
  'evidence_seals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    firstSeq: bigint('first_seq', { mode: 'number' }).notNull(),
    lastSeq: bigint('last_seq', { mode: 'number' }).notNull(),
    eventCount: integer('event_count').notNull(),
    // The hash before first_seq: the last seal's last_hash, or the genesis hash.
    prevHash: text('prev_hash').notNull(),
    // The hash of the event at last_seq. It pins every event up to it.
    lastHash: text('last_hash').notNull(),
    // 's3' or 'local', and the bucket or directory.
    store: text('store').notNull(),
    location: text('location').notNull(),
    objectKey: text('object_key').notNull(),
    versionId: text('version_id').notNull(),
    // Base64 SHA-256 of the object, as S3 reports it in ChecksumSHA256.
    checksumSha256: text('checksum_sha256').notNull(),
    retainUntil: timestamp('retain_until', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('evidence_seals_tenant_first_uq').on(t.tenantId, t.firstSeq),
    uniqueIndex('evidence_seals_tenant_last_uq').on(t.tenantId, t.lastSeq),
  ],
);

// How sealing is going for one tenant, so a failing seal is visible and
// retried with a backoff. A working table, not evidence: it is updated.
export const evidenceSealStatus = pgTable('evidence_seal_status', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id),
  lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true, mode: 'date' }),
  lastSuccessAt: timestamp('last_success_at', { withTimezone: true, mode: 'date' }),
  // Failures in a row since the last success. Zero when healthy.
  failures: integer('failures').notNull().default(0),
  lastError: text('last_error'),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'date' }),
});

// ---- SSO for the dashboard. See docs/adr/0016.

export type SsoProtocol = 'oidc' | 'saml';

// For each role, the values of the role claim that give it.
export type RoleMap = Partial<Record<PersonRole, string[]>>;

// How a tenant's people sign in with OpenID Connect. One row per tenant.
// The client secret is never stored here: client_secret_name names it in
// the server's secret store (SSO_CLIENT_SECRETS), outside the database and
// outside git.
export const ssoSettings = pgTable(
  'sso_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    // What people type on the sign-in page to find their organisation.
    loginName: text('login_name').notNull(),
    issuer: text('issuer').notNull(),
    clientId: text('client_id').notNull(),
    // Null for a public client, which proves itself with PKCE alone.
    clientSecretName: text('client_secret_name'),
    // Lower-case email domains allowed to sign in. Empty means any account
    // the identity provider accepts for this client.
    allowedDomains: jsonb('allowed_domains').$type<string[]>().notNull().default([]),
    // When on, people sign in to the dashboard only with SSO and only a
    // person signed in with SSO can answer an approval. Admin keys still
    // work for machines.
    requireSso: boolean('require_sso').notNull().default(false),
    // Roles for people (ADR 0016, addendum). The claim of the ID token
    // that names a person's groups, the values of it that give each role,
    // and the role for a person none matches. A null default means such a
    // person may not sign in.
    // Which protocol people sign in with. For SAML, `issuer` is the
    // identity provider's entity ID and `clientId` is this service's own
    // entity ID, which the provider names as the audience.
    protocol: text('protocol').$type<SsoProtocol>().notNull().default('oidc'),
    // SAML only: where the browser is sent to sign in, and the provider's
    // signing certificate or public key as PEM. Public data.
    samlEntryPoint: text('saml_entry_point'),
    samlIdpCert: text('saml_idp_cert'),
    roleClaim: text('role_claim').notNull().default('groups'),
    roleMap: jsonb('role_map').$type<RoleMap>().notNull().default({}),
    defaultRole: text('default_role').$type<PersonRole>(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex('sso_settings_login_name_uq').on(t.loginName)],
);

// A person signed in to the dashboard with SSO. The token is shown once and
// only its hash is kept, like an API key. Revoked on sign-out, never deleted.
export const userSessions = pgTable(
  'user_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    tokenHash: text('token_hash').notNull(),
    // Who it is, as the identity provider said: issuer and subject together
    // name one person; email and name are for people to read.
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    email: text('email'),
    name: text('name'),
    // The role given at sign-in. It holds for the whole session.
    role: text('role').$type<PersonRole>().notNull().default('admin'),
    protocol: text('protocol').$type<SsoProtocol>().notNull().default('oidc'),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [uniqueIndex('user_sessions_token_hash_uq').on(t.tokenHash)],
);

// Every SAML assertion accepted, kept until it would expire anyway, so the
// same assertion cannot open a second session.
export const samlAssertions = pgTable(
  'saml_assertions',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    key: text('key').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [primaryKey({ name: 'saml_assertions_pk', columns: [t.tenantId, t.key] })],
);

// ---- Cover and claims. See docs/adr/0044.

const when = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export type CoverStatus = 'draft' | 'active' | 'ended';

// The terms of one guarantee on one action of one agent, as a partner
// outside Riskbound agreed them. Riskbound does not give the guarantee and
// does not check that the partner did: a person states it.
export const insureCovers = pgTable(
  'insure_covers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    name: text('name').notNull(),
    // Who gives the guarantee, and their own number for it. Never checked.
    provider: text('provider').notNull(),
    providerReference: text('provider_reference'),
    agentKey: text('agent_key').notNull(),
    tool: text('tool').notNull(),
    currency: text('currency').notNull(),
    // The most paid for one action, and for the whole term.
    perActionLimitMinor: bigint('per_action_limit_minor', { mode: 'number' }).notNull(),
    termLimitMinor: bigint('term_limit_minor', { mode: 'number' }).notNull(),
    // The part of each loss the organisation keeps.
    excessMinor: bigint('excess_minor', { mode: 'number' }).notNull().default(0),
    // The fee as a share of the value guaranteed, in hundredths of a percent.
    feeBps: integer('fee_bps').notNull(),
    requiresProvenAgent: boolean('requires_proven_agent').notNull().default(false),
    requiresGateway: boolean('requires_gateway').notNull().default(false),
    // Days after the action in which a claim may be opened.
    claimDays: integer('claim_days').notNull().default(90),
    startsAt: when('starts_at').notNull(),
    endsAt: when('ends_at').notNull(),
    status: text('status').$type<CoverStatus>().notNull().default('draft'),
    // SHA-256 of the terms as they were when the cover came into force.
    termsDigest: text('terms_digest'),
    createdAt: createdAt(),
    createdBy: text('created_by').notNull(),
    activatedAt: when('activated_at'),
    activatedBy: text('activated_by'),
    endedAt: when('ended_at'),
    endedBy: text('ended_by'),
    updatedAt: when('updated_at').notNull().defaultNow(),
  },
  (t) => [index('insure_covers_tenant_action_idx').on(t.tenantId, t.agentKey, t.tool)],
);

export type ClaimStatus =
  'open' | 'submitted' | 'accepted' | 'declined' | 'paid' | 'withdrawn';

// One thing the record was asked about a claim, and what it showed.
export interface ClaimCheck {
  check: string;
  passed: boolean;
  detail: string;
}

// A claim on a cover for one recorded loss. The checks come from the
// record; the answer is the partner's, written down here by a person.
export const insureClaims = pgTable(
  'insure_claims',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    coverId: uuid('cover_id')
      .notNull()
      .references(() => insureCovers.id),
    lossId: uuid('loss_id')
      .notNull()
      .references(() => losses.id),
    decisionId: uuid('decision_id')
      .notNull()
      .references(() => decisions.id),
    status: text('status').$type<ClaimStatus>().notNull().default('open'),
    checks: jsonb('checks').$type<ClaimCheck[]>().notNull(),
    supported: boolean('supported').notNull(),
    currency: text('currency').notNull(),
    // What the terms give for this loss. Zero when a check fails.
    claimedMinor: bigint('claimed_minor', { mode: 'number' }).notNull(),
    agreedMinor: bigint('agreed_minor', { mode: 'number' }),
    paidMinor: bigint('paid_minor', { mode: 'number' }),
    // The partner's own number for the claim.
    providerReference: text('provider_reference'),
    // A person's own words. Never in the evidence log.
    note: text('note'),
    openedAt: when('opened_at').notNull().defaultNow(),
    openedBy: text('opened_by').notNull(),
    submittedAt: when('submitted_at'),
    submittedBy: text('submitted_by'),
    decidedAt: when('decided_at'),
    decidedBy: text('decided_by'),
    paidAt: when('paid_at'),
    paidBy: text('paid_by'),
    withdrawnAt: when('withdrawn_at'),
    withdrawnBy: text('withdrawn_by'),
    updatedAt: when('updated_at').notNull().defaultNow(),
  },
  (t) => [index('insure_claims_tenant_cover_idx').on(t.tenantId, t.coverId)],
);
