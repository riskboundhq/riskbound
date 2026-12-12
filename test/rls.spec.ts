import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { createTenant } from '../src/db/create-tenant';
import { rowsOf } from '../src/db/rows';
import { rowSecurityProblem } from '../src/db/row-security-check';
import {
  agents,
  decisions,
  events,
  slackApprovers,
  slackSettings,
  tenants,
} from '../src/db/schema';
import {
  bindRequestTenant,
  runInRequestScope,
  runWithTenant,
  TenantScopeError,
} from '../src/db/tenant-scope';
import type { Db } from '../src/db/types';
import { ApiKeysService } from '../src/modules/auth/api-keys.service';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { ApprovalEmailSettings } from '../src/modules/approvals/approval-email';
import { ToolsService } from '../src/modules/tools/tools.service';
import { RunControlService } from '../src/modules/limits/run';
import { TracesService } from '../src/modules/traces/traces.service';
import { createAppDb, createTestDatabase, REFUND_POLICY, setup } from './helpers';

// Row-level security (docs/adr/0015). The API runs as riskbound_app, and
// Postgres itself keeps each tenant's rows away from every other tenant,
// even from a query that forgets its tenant_id filter.

const NO_RLS = ['signing_keys'];

// Drizzle wraps the Postgres error. Returns both messages.
async function failure(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (err) {
    const cause = (err as { cause?: { message?: string } }).cause?.message ?? '';
    return `${(err as Error).message} ${cause}`;
  }
  throw new Error('Expected the query to fail');
}

async function tenantTables(db: Db): Promise<string[]> {
  return rowsOf<{ name: string }>(
    await db.execute(sql`
      select c.relname as name from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and exists (select 1 from pg_attribute a
                    where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
      order by 1`),
  ).map((r) => r.name);
}

// Two tenants with a full history each: agents, policies, decisions,
// approvals, results, events, seals, Slack settings, risk scores, SSO.
//
// Seals and SSO are Enterprise (docs/adr/0018), but their tables are in
// every database, so row-level security must cover them too. This test
// fills them with plain SQL, as a stand-in for the ee/ code that writes
// them. No Community code reads them.
async function twoTenants() {
  const t = await setup();
  const [other] = await t.db.insert(tenants).values({ name: 'Other' }).returning();
  const b = other!.id;
  const fill = async (tenantId: string) => {
    if (tenantId === b) {
      await t.agents.register(b, { key: 'support-bot', name: 'Support bot' });
      const policy = await t.policies.create(b, REFUND_POLICY);
      await t.policies.activate(b, policy.version, 'test');
    }
    const decide = (amount: number) =>
      t.decisions.decide(tenantId, {
        agent: 'support-bot',
        tool: 'refund',
        params: { amount_minor: amount, currency: 'USD' },
      });
    const done = await decide(100);
    await t.decisions.reportResult(tenantId, done.id, { status: 'executed' });
    await decide(48_000);
    // run_totals and run_stops, through the real path (ADR 0033).
    const runId = randomUUID();
    await t.decisions.decide(tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 100, currency: 'USD' },
      runId,
    });
    await new RunControlService(t.appDb, t.clock, t.eventLog).stop(
      tenantId,
      runId,
      'test',
    );
    await t.apiKeys.create(tenantId, 'admin', 'admin');
    await t.appDb.execute(sql`
      insert into evidence_seals (tenant_id, first_seq, last_seq, event_count,
        prev_hash, last_hash, store, location, object_key, version_id,
        checksum_sha256, retain_until)
      values (${tenantId}, 1, 1, 1, 'prev', 'last', 'memory', 'memory',
        ${`evidence/${tenantId}/1.jsonl`}, 'v1', 'sum', '2030-01-01T00:00:00Z')`);
    await t.appDb.execute(
      sql`insert into evidence_seal_status (tenant_id, failures) values (${tenantId}, 0)`,
    );
    await t.watch.saveScores(tenantId, 30);
    await t.appDb
      .insert(slackSettings)
      .values({ tenantId, teamId: 'T1', channelId: 'C1' });
    await t.appDb
      .insert(slackApprovers)
      .values({ tenantId, slackUserId: 'U1', approver: 'Dana' });
    // gateway_key_agents, through the real path (ADR 0012).
    await t.gatewayKeys.create(tenantId, { name: 'edge', agents: ['support-bot'] });
    await t.appDb.execute(sql`
      insert into sso_settings (tenant_id, login_name, issuer, client_id)
      values (${tenantId}, ${`org-${tenantId}`}, 'https://idp.test', 'client')`);
    await t.appDb.execute(sql`
      insert into user_sessions (tenant_id, token_hash, issuer, subject, expires_at)
      values (${tenantId}, ${`hash-${tenantId}`}, 'https://idp.test', 'person',
        '2030-01-01T00:00:00Z')`);
    await t.appDb.execute(sql`
      insert into saml_assertions (tenant_id, key, expires_at)
      values (${tenantId}, ${`assertion-${tenantId}`}, '2030-01-01T00:00:00Z')`);
    // people, their passkeys, links and sessions (ADR 0040).
    const [person] = rowsOf<{ id: string }>(
      await t.appDb.execute(sql`
        insert into people (tenant_id, email, name, role, created_by)
        values (${tenantId}, ${`p-${tenantId}@example.com`}, 'P', 'admin', 'test')
        returning id`),
    );
    const [passkey] = rowsOf<{ id: string }>(
      await t.appDb.execute(sql`
        insert into person_passkeys (tenant_id, person_id, credential_id, public_key)
        values (${tenantId}, ${person!.id}, ${`cred-${tenantId}`}, 'key')
        returning id`),
    );
    await t.appDb.execute(sql`
      insert into person_tokens (tenant_id, token_hash, kind, person_id, expires_at)
      values (${tenantId}, ${`link-${tenantId}`}, 'link', ${person!.id}, '2030-01-01T00:00:00Z')`);
    await t.appDb.execute(sql`
      insert into person_sessions (tenant_id, token_hash, person_id, passkey_id, role, expires_at)
      values (${tenantId}, ${`session-${tenantId}`}, ${person!.id}, ${passkey!.id}, 'admin',
        '2030-01-01T00:00:00Z')`);
    // admitted_orgs and passports_seen (ADR 0041).
    await t.appDb.execute(sql`
      insert into admitted_orgs (tenant_id, org_id, label, added_by)
      values (${tenantId}, 'org_aaaaaaaaaaaaaaaaaaaa', 'A', 'test')`);
    await t.appDb.execute(sql`
      insert into passports_seen (tenant_id, passport_id, org_id, org_name, agent, admitted, expires_at)
      values (${tenantId}, 'passport-1', 'org_aaaaaaaaaaaaaaaaaaaa', 'A', 'bot', true,
        '2030-01-01T00:00:00Z')`);
    // losses (ADR 0043).
    await t.appDb.execute(sql`
      insert into losses (tenant_id, agent_key, kind, amount_minor, currency, occurred_at, recorded_by)
      values (${tenantId}, 'bot', 'other', 100, 'USD', '2026-01-01T00:00:00Z', 'test')`);
    // insure_covers and insure_claims (ADR 0044). A claim needs a loss and
    // a decision of the same organisation.
    await t.appDb.execute(sql`
      with d as (
        insert into decisions (tenant_id, agent_key, tool, params, outcome, status, reasons)
        values (${tenantId}, 'bot', 'refund', '{}'::jsonb, 'allow', 'allowed', '[]'::jsonb)
        returning id
      ), l as (
        insert into losses (tenant_id, decision_id, agent_key, kind, amount_minor, currency, occurred_at, recorded_by)
        select ${tenantId}, d.id, 'bot', 'other', 100, 'USD', '2026-01-01T00:00:00Z', 'test' from d
        returning id, decision_id
      ), c as (
        insert into insure_covers (tenant_id, name, provider, agent_key, tool, currency,
          per_action_limit_minor, term_limit_minor, fee_bps, starts_at, ends_at, created_by)
        values (${tenantId}, 'Cover', 'Provider', 'bot', 'refund', 'USD', 100, 1000, 100,
          '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z', 'test')
        returning id
      )
      insert into insure_claims (tenant_id, cover_id, loss_id, decision_id, checks, supported,
        currency, claimed_minor, opened_by)
      select ${tenantId}, c.id, l.id, l.decision_id, '[]'::jsonb, true, 'USD', 100, 'test'
      from c, l`);
    // billing_accounts (ADR 0051).
    await t.appDb.execute(sql`
      insert into billing_accounts (tenant_id, provider_customer_id, status)
      values (${tenantId}, ${'cus_' + tenantId.slice(0, 8)}, 'active')`);
    // incidents and what is in them (ADR 0050).
    const [incident] = rowsOf<{ id: string }>(
      await t.appDb.execute(sql`
        insert into incidents (tenant_id, title, opened_by)
        values (${tenantId}, 'A wrong reply', 'test') returning id`),
    );
    await t.appDb.execute(sql`
      insert into incident_items (tenant_id, incident_id, kind, text, added_by)
      values (${tenantId}, ${incident!.id}, 'note', 'What happened', 'test')`);
    // the cover programme (ADR 0052).
    const [enrolment] = rowsOf<{ id: string }>(
      await t.appDb.execute(sql`
        insert into programme_enrolments
          (tenant_id, provider, terms_version, terms_url, cap_minor, currency, accepted_at, accepted_by)
        values (${tenantId}, 'A provider', '1', 'https://example.test/terms', 100000, 'USD', now(), 'test')
        returning id`),
    );
    await t.appDb.execute(sql`
      insert into programme_claims
        (tenant_id, enrolment_id, incident_id, amount_minor, currency, checks, submitted_at, submitted_by)
      values (${tenantId}, ${enrolment!.id}, ${incident!.id}, 5000, 'USD', '[]'::jsonb, now(), 'test')`);
    // certificates (ADR 0049).
    await t.appDb.execute(sql`
      insert into certificates (tenant_id, public_id, name, domain, standard, statement, signature, issued_by)
      values (${tenantId}, ${'rbc_' + tenantId.slice(0, 12)}, 'Acme', 'acme.test', 'RB-1', '{}'::jsonb, '{}'::jsonb, 'test')`);
    // tool_exposures (ADR 0047).
    await t.appDb.execute(sql`
      insert into tool_exposures (tenant_id, tool, kinds, set_by)
      values (${tenantId}, 'send_reply', '["customer"]'::jsonb, 'test')`);
    // requirements (ADR 0045).
    await t.appDb.execute(sql`
      insert into requirements (tenant_id, rules, updated_by)
      values (${tenantId}, '{"live_policy": true}'::jsonb, 'test')`);
    // attack_tests (ADR 0039).
    await t.appDb.execute(sql`
      insert into attack_tests (tenant_id, pack, ran_by, passed, failed, not_run, report)
      values (${tenantId}, 'pack', 'test', 1, 0, 0, '{}'::jsonb)`);
    // agent_tools, through the real path (ADR 0038).
    await new ToolsService({ db: t.appDb, eventLog: t.eventLog, clock: t.clock }).seen(
      tenantId,
      {
        agent: 'support-bot',
        server: 'payments',
        tools: [
          { name: 'refund', hash: 'a'.repeat(64) },
          { name: 'list_orders', hash: 'b'.repeat(64) },
        ],
      },
    );
    // approval_settings, through the real path (ADR 0035).
    await new ApprovalEmailSettings(t.appDb, t.clock, t.eventLog, true).set(
      tenantId,
      { enabled: true, addresses: [] },
      'test',
    );
    // alert_settings and alerts, through the real path (ADR 0030).
    await t.alerts.setRules(tenantId, { secret_found: { enabled: true } }, 'test');
    t.alerts.evidenceCheckFailed(tenantId, { problem: 'test' });
    await t.alerts.settled();
    // runs, run_steps, trace_settings and run_step_content, through the
    // real path (ADR 0029).
    const tracing = new TracesService(
      t.appDb,
      t.eventLog,
      new InMemoryRateLimiter(t.clock),
      t.clock,
    );
    await tracing.setSettings(
      tenantId,
      { contentMode: 'store', contentRetentionDays: 7 },
      'test',
    );
    await new TracesService(
      t.appDb,
      t.eventLog,
      new InMemoryRateLimiter(t.clock),
      t.clock,
    ).ingest(
      tenantId,
      {
        run: { id: randomUUID(), agent: 'support-bot', startedAt: t.clock() },
        steps: [
          {
            id: '00000000000000a1',
            seq: 1,
            kind: 'tool',
            name: 'refund',
            status: 'ok',
            startedAt: t.clock(),
            endedAt: t.clock(),
            io: [
              {
                name: 'input',
                chars: 5,
                sha256: createHash('sha256').update('hello').digest('hex'),
                text: 'hello',
              },
            ],
          },
        ],
        content: 'store',
      },
      { tenantId, keyId: randomUUID(), role: 'agent', agents: [] },
    );
  };
  await runWithTenant(t.tenantId, () => fill(t.tenantId));
  await runWithTenant(b, () => fill(b));
  return { t, a: t.tenantId, b };
}

describe('row-level security: the rules in the database', () => {
  it('covers every tenant table, and only signing_keys is left out', async () => {
    const { owner } = await createTestDatabase();
    const tables = await tenantTables(owner);
    expect(tables.length).toBeGreaterThanOrEqual(11);

    const secured = rowsOf<{ name: string; rls: boolean; policies: number }>(
      await owner.execute(sql`
        select c.relname as name, c.relrowsecurity as rls,
          (select count(*)::int from pg_policy p where p.polrelid = c.oid and p.polname = 'tenant_isolation') as policies
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'`),
    );
    for (const row of secured) {
      if (NO_RLS.includes(row.name)) {
        expect(row, row.name).toMatchObject({ rls: false, policies: 0 });
      } else {
        // Every other table, tenants included, must be covered. A new table
        // fails here until its migration calls riskbound_secure_tenant_table.
        expect(row, row.name).toMatchObject({ rls: true, policies: 1 });
      }
      // And the app can use it at all, through the policy.
      const [grant] = rowsOf<{ ok: boolean }>(
        await owner.execute(
          sql`select has_table_privilege('riskbound_app', ${row.name}, 'SELECT') as ok`,
        ),
      );
      expect(grant!.ok, `riskbound_app can read ${row.name}`).toBe(true);
    }
  });

  it('gives the app role no way around it', async () => {
    const { client, owner } = await createTestDatabase();
    const app = createAppDb(client);
    expect(await rowSecurityProblem(app)).toBeNull();
    // The owner is not bound, and the check says so.
    expect(await rowSecurityProblem(owner)).toMatch(/superuser/);

    const [role] = rowsOf<{ super: boolean; bypass: boolean; login: boolean }>(
      await owner.execute(sql`
        select rolsuper as super, rolbypassrls as bypass, rolcanlogin as login
        from pg_roles where rolname = 'riskbound_app'`),
    );
    // No login until the deploy gives it a password.
    expect(role).toEqual({ super: false, bypass: false, login: false });
  });

  it('makes append-only tables append-only for the app', async () => {
    const { owner } = await createTestDatabase();
    for (const table of ['events', 'evidence_seals', 'risk_scores', 'run_steps']) {
      const [p] = rowsOf<{ ins: boolean; upd: boolean; del: boolean }>(
        await owner.execute(sql`
          select has_table_privilege('riskbound_app', ${table}, 'INSERT') as ins,
                 has_table_privilege('riskbound_app', ${table}, 'UPDATE') as upd,
                 has_table_privilege('riskbound_app', ${table}, 'DELETE') as del`),
      );
      expect(p, table).toEqual({ ins: true, upd: false, del: false });
    }
  });
});

describe('row-level security: a query that forgets its tenant filter', () => {
  it('still sees only its own tenant, in every tenant table', async () => {
    const { t, a, b } = await twoTenants();
    const tables = await tenantTables(t.db);

    for (const [mine, theirs] of [
      [a, b],
      [b, a],
    ] as const) {
      await runWithTenant(mine, async () => {
        for (const table of tables) {
          // No where clause at all.
          const seen = rowsOf<{ tenant_id: string }>(
            await t.appDb.execute(
              sql`select distinct tenant_id from ${sql.identifier(table)}`,
            ),
          ).map((r) => r.tenant_id);
          expect(seen, table).not.toContain(theirs);
        }
        // The same through the query builder, and the tenants table itself.
        const rows = await t.appDb.select().from(decisions);
        expect(rows.length).toBeGreaterThan(0);
        expect(new Set(rows.map((r) => r.tenantId))).toEqual(new Set([mine]));
        expect((await t.appDb.select().from(tenants)).map((r) => r.id)).toEqual([mine]);
      });
    }

    // Both tenants really do have rows in each table, so the check above
    // is not passing on empty tables.
    for (const table of tables) {
      const owners = rowsOf<{ tenant_id: string }>(
        await t.db.execute(sql`select distinct tenant_id from ${sql.identifier(table)}`),
      ).map((r) => r.tenant_id);
      expect(owners.sort(), table).toEqual([a, b].sort());
    }
  });

  it('sees nothing at all with no tenant in scope', async () => {
    const { t } = await twoTenants();
    // A fresh handle on the same database, with no fallback tenant: what a
    // request gets before the auth guard has bound its key.
    const bare = createAppDb(t.client);
    for (const table of await tenantTables(t.db)) {
      const [row] = rowsOf<{ n: number }>(
        await bare.execute(sql`select count(*)::int as n from ${sql.identifier(table)}`),
      );
      expect(row!.n, table).toBe(0);
    }
    await runInRequestScope(async () => {
      expect(await bare.select().from(tenants)).toEqual([]);
    });
    expect(await failure(bare.insert(tenants).values({ name: 'Sneaky' }))).toMatch(
      /row-level security/,
    );
  });

  it("cannot write another tenant's rows", async () => {
    const { t, a, b } = await twoTenants();
    await runWithTenant(a, async () => {
      // Insert with the other tenant's id.
      expect(
        await failure(
          t.appDb.insert(agents).values({ tenantId: b, key: 'planted', name: 'Planted' }),
        ),
      ).toMatch(/row-level security/);
      // Update and pause every agent, with no filter: only A's change.
      await t.appDb.update(agents).set({ status: 'paused' });
      // Append-only, whatever the tenant.
      expect(await failure(t.appDb.update(events).set({ payload: {} }))).toMatch(
        /permission denied/,
      );
      expect(await failure(t.appDb.delete(events))).toMatch(/permission denied/);
    });
    const statuses = await t.db
      .select({ tenantId: agents.tenantId, status: agents.status })
      .from(agents);
    for (const s of statuses)
      expect(s.status).toBe(s.tenantId === a ? 'paused' : 'active');
  });
});

describe('row-level security: work that starts before the tenant is known', () => {
  it('finds an API key with no tenant in scope, and only a live one', async () => {
    const { t, b } = await twoTenants();
    const keys = new ApiKeysService(t.appDb);
    const issued = await runWithTenant(b, () => keys.create(b, 'ci', 'agent'));
    const bare = new ApiKeysService(createAppDb(t.client));
    expect(await bare.verify(issued.key)).toMatchObject({ tenantId: b, role: 'agent' });
    await runWithTenant(b, () => keys.revoke(b, issued.id));
    expect(await bare.verify(issued.key)).toBeNull();
  });

  it("finds a gateway key's bound agents with no tenant in scope, and only its own", async () => {
    const { t, a, b } = await twoTenants();
    const mine = await runWithTenant(b, async () => {
      await t.agents.register(b, { key: 'billing-bot', name: 'Billing bot' });
      return t.gatewayKeys.create(b, { name: 'edge-b', agents: ['billing-bot'] });
    });
    // Tenant A also has a gateway key, bound to its own support-bot.
    const bare = new ApiKeysService(createAppDb(t.client));
    expect(await bare.verify(mine.key)).toMatchObject({
      tenantId: b,
      role: 'gateway',
      agents: ['billing-bot'],
    });
    const theirs = await runWithTenant(a, () =>
      t.gatewayKeys.create(a, { name: 'edge-a2', agents: ['support-bot'] }),
    );
    expect(await bare.verify(theirs.key)).toMatchObject({
      tenantId: a,
      agents: ['support-bot'],
    });
    // Other roles carry no agents.
    const admin = await runWithTenant(b, () => t.apiKeys.create(b, 'x', 'admin'));
    expect(await bare.verify(admin.key)).toMatchObject({ role: 'admin', agents: [] });
  });

  it('creates a tenant as the app role', async () => {
    const { client } = await createTestDatabase();
    const app = createAppDb(client);
    const created = await createTenant(app, 'Acme');
    await expect(createTenant(app, 'acme')).rejects.toThrow(/already exists/);
    expect(await new ApiKeysService(app).verify(created.adminKey)).toMatchObject({
      tenantId: created.tenantId,
    });
  });
});

describe('tenant scope', () => {
  it('binds one tenant per request and refuses a second', async () => {
    const one = '00000000-0000-4000-8000-000000000001';
    const two = '00000000-0000-4000-8000-000000000002';
    runInRequestScope(() => {
      bindRequestTenant(one);
      bindRequestTenant(one);
      expect(() => bindRequestTenant(two)).toThrow(TenantScopeError);
    });
    // Outside a request there is nothing to bind to.
    expect(() => bindRequestTenant(one)).toThrow(TenantScopeError);
    expect(() => runWithTenant('not-a-uuid', () => 1)).toThrow(TenantScopeError);
  });
});
