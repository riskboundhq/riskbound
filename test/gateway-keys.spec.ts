import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { DomainError } from '../src/common/errors';
import * as schema from '../src/db/schema';
import { apiKeys, decisions, events, gatewayKeyAgents, tenants } from '../src/db/schema';
import { rowsOf } from '../src/db/rows';
import type { Db } from '../src/db/types';
import { runWithTenant } from '../src/db/tenant-scope';
import { setup } from './helpers';

// Gateway keys (docs/adr/0012). Only a gateway key may mark a decision as
// made through the gateway, and only for the agents it is bound to.

type T = Awaited<ReturnType<typeof setup>>;

const refund = (amountMinor: number) => ({
  agent: 'support-bot',
  tool: 'refund',
  params: { amount_minor: amountMinor, currency: 'USD' },
});

async function row(t: T, id: string) {
  const [r] = await t.db
    .select()
    .from(decisions)
    .where(and(eq(decisions.tenantId, t.tenantId), eq(decisions.id, id)));
  return r!;
}

async function madeEvent(t: T, decisionId: string) {
  const [e] = await t.db
    .select()
    .from(events)
    .where(
      and(
        eq(events.tenantId, t.tenantId),
        eq(events.decisionId, decisionId),
        eq(events.type, 'decision.made'),
      ),
    );
  return e!;
}

async function registerBillingBot(t: T) {
  await t.agents.register(t.tenantId, { key: 'billing-bot', name: 'Billing bot' });
}

async function expectDomainError(
  promise: Promise<unknown>,
  status: number,
  code: string,
) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(DomainError);
  expect((err as DomainError).status).toBe(status);
  expect((err as DomainError).code).toBe(code);
}

describe('gateway keys: making and revoking', () => {
  it('makes a key bound to registered agents, records it, and shows it once', async () => {
    const t = await setup();
    await registerBillingBot(t);
    const created = await t.gatewayKeys.create(t.tenantId, {
      name: 'edge gateway',
      agents: ['support-bot', 'billing-bot', 'support-bot'],
    });
    expect(created.key).toMatch(/^rb_gateway_/);
    expect(created.agents).toEqual(['billing-bot', 'support-bot']);

    expect(await t.apiKeys.verify(created.key)).toEqual({
      tenantId: t.tenantId,
      keyId: created.id,
      role: 'gateway',
      agents: ['billing-bot', 'support-bot'],
      bound: true,
      boundKeysOnly: false,
    });

    const [event] = await t.db
      .select()
      .from(events)
      .where(
        and(eq(events.tenantId, t.tenantId), eq(events.type, 'gateway_key.created')),
      );
    expect(event!.payload).toEqual({
      key_id: created.id,
      prefix: created.prefix,
      name: 'edge gateway',
      agents: ['billing-bot', 'support-bot'],
    });

    const [listed] = await t.gatewayKeys.list(t.tenantId);
    expect(listed).toMatchObject({
      id: created.id,
      agents: ['billing-bot', 'support-bot'],
      revokedAt: null,
    });
    expect(JSON.stringify(listed)).not.toContain(created.key);
  });

  it('refuses an unregistered agent or an empty list, and writes nothing', async () => {
    const t = await setup();
    await expectDomainError(
      t.gatewayKeys.create(t.tenantId, { name: 'g', agents: ['support-bot', 'nobody'] }),
      400,
      'invalid_input',
    );
    await expectDomainError(
      t.gatewayKeys.create(t.tenantId, { name: 'g', agents: [] }),
      400,
      'invalid_input',
    );
    expect(await t.db.select().from(apiKeys)).toEqual([]);
    expect(await t.db.select().from(gatewayKeyAgents)).toEqual([]);
  });

  it('does not bind to an agent of another tenant with the same name', async () => {
    const t = await setup();
    const [other] = await t.db.insert(tenants).values({ name: 'Other' }).returning();
    // As a request with the other tenant's key would (row-level security).
    await runWithTenant(other!.id, () =>
      t.agents.register(other!.id, { key: 'only-there', name: 'Elsewhere' }),
    );
    await expectDomainError(
      t.gatewayKeys.create(t.tenantId, { name: 'g', agents: ['only-there'] }),
      400,
      'invalid_input',
    );
  });

  it('revokes a key, records it, and the key stops working', async () => {
    const t = await setup();
    const gw = await t.gatewayCaller();
    await t.gatewayKeys.revoke(t.tenantId, gw.id, 'ops');
    expect(await t.apiKeys.verify(gw.key)).toBeNull();
    const [event] = await t.db
      .select()
      .from(events)
      .where(
        and(eq(events.tenantId, t.tenantId), eq(events.type, 'gateway_key.revoked')),
      );
    expect(event!.payload).toEqual({ key_id: gw.id, prefix: gw.prefix, actor: 'ops' });

    await expectDomainError(
      t.gatewayKeys.revoke(t.tenantId, gw.id, 'ops'),
      409,
      'conflict',
    );
  });

  it('revokes only gateway keys of the same tenant', async () => {
    const t = await setup();
    const agentKey = await t.apiKeys.create(t.tenantId, 'agent', 'agent');
    await expectDomainError(
      t.gatewayKeys.revoke(t.tenantId, agentKey.id, 'ops'),
      404,
      'not_found',
    );
    const gw = await t.gatewayCaller();
    const [other] = await t.db.insert(tenants).values({ name: 'Other' }).returning();
    await expectDomainError(
      t.gatewayKeys.revoke(other!.id, gw.id, 'ops'),
      404,
      'not_found',
    );
    expect(await t.apiKeys.verify(gw.key)).not.toBeNull();
  });
});

describe('gateway keys: decisions', () => {
  it('marks a decision from a bound gateway key as made through the gateway', async () => {
    const t = await setup();
    const gw = await t.gatewayCaller();
    const view = await t.decisions.decide(
      t.tenantId,
      { ...refund(100), via: 'gateway' },
      gw.principal,
    );
    expect(view.outcome).toBe('allow');
    expect(await row(t, view.id)).toMatchObject({ via: 'gateway', gatewayKeyId: gw.id });
    expect((await madeEvent(t, view.id)).payload).toMatchObject({
      via: 'gateway',
      gateway_key_id: gw.id,
      claimed_via: 'gateway',
    });
  });

  it('takes the channel from the key, whatever the body says', async () => {
    const t = await setup();
    const gw = await t.gatewayCaller();
    const asSdk = await t.decisions.decide(
      t.tenantId,
      { ...refund(100), via: 'sdk' },
      gw.principal,
    );
    const silent = await t.decisions.decide(t.tenantId, refund(100), gw.principal);
    for (const id of [asSdk.id, silent.id]) {
      expect(await row(t, id)).toMatchObject({ via: 'gateway', gatewayKeyId: gw.id });
    }
  });

  it('refuses a gateway key acting for an agent it is not bound to, and records nothing', async () => {
    const t = await setup();
    await registerBillingBot(t);
    const gw = await t.gatewayCaller(['billing-bot']);
    const before = await t.db.select().from(events);
    await expectDomainError(
      t.decisions.decide(t.tenantId, { ...refund(100), via: 'gateway' }, gw.principal),
      403,
      'agent_not_bound',
    );
    // An unregistered name is refused the same way, not recorded as a block.
    await expectDomainError(
      t.decisions.decide(t.tenantId, { ...refund(100), agent: 'ghost' }, gw.principal),
      403,
      'agent_not_bound',
    );
    expect(await t.db.select().from(decisions)).toEqual([]);
    expect(await t.db.select().from(events)).toHaveLength(before.length);
  });

  it('blocks an agent key that says it is the gateway, and records the lie', async () => {
    const t = await setup();
    const agentKey = await t.apiKeys.create(t.tenantId, 'agent', 'agent');
    const liar = (await t.apiKeys.verify(agentKey.key))!;
    // Small enough that policy would allow it.
    const view = await t.decisions.decide(
      t.tenantId,
      { ...refund(100), via: 'gateway' },
      liar,
    );
    expect(view.outcome).toBe('block');
    expect(view.reasons).toEqual(['via_not_trusted']);
    expect(await row(t, view.id)).toMatchObject({ via: null, gatewayKeyId: null });
    expect((await madeEvent(t, view.id)).payload).toMatchObject({
      via: null,
      gateway_key_id: null,
      claimed_via: 'gateway',
      reasons: ['via_not_trusted'],
    });
    // Blocked, so it cannot report that it ran.
    await expectDomainError(
      t.decisions.reportResult(t.tenantId, view.id, { status: 'executed' }, liar),
      409,
      'conflict',
    );
  });

  it('blocks the same claim from an admin key or with no caller at all', async () => {
    const t = await setup();
    const adminKey = await t.apiKeys.create(t.tenantId, 'admin', 'admin');
    const admin = (await t.apiKeys.verify(adminKey.key))!;
    const fromAdmin = await t.decisions.decide(
      t.tenantId,
      { ...refund(100), via: 'gateway' },
      admin,
    );
    const anonymous = await t.decisions.decide(t.tenantId, {
      ...refund(100),
      via: 'gateway',
    });
    for (const view of [fromAdmin, anonymous]) {
      expect(view.outcome).toBe('block');
      expect(view.reasons).toEqual(['via_not_trusted']);
    }
  });

  it('blocks a gateway key that was made without bindings', async () => {
    const t = await setup();
    const bare = await t.apiKeys.create(t.tenantId, 'bare', 'gateway');
    const principal = (await t.apiKeys.verify(bare.key))!;
    expect(principal.agents).toEqual([]);
    await expectDomainError(
      t.decisions.decide(t.tenantId, refund(100), principal),
      403,
      'agent_not_bound',
    );
  });

  it('still records an agent key that says sdk, and one that says nothing', async () => {
    const t = await setup();
    const agentKey = await t.apiKeys.create(t.tenantId, 'agent', 'agent');
    const agent = (await t.apiKeys.verify(agentKey.key))!;
    const sdk = await t.decisions.decide(
      t.tenantId,
      { ...refund(100), via: 'sdk' },
      agent,
    );
    const direct = await t.decisions.decide(t.tenantId, refund(100), agent);
    expect(sdk.outcome).toBe('allow');
    expect(await row(t, sdk.id)).toMatchObject({ via: 'sdk', gatewayKeyId: null });
    expect(await row(t, direct.id)).toMatchObject({ via: null, gatewayKeyId: null });
  });

  it('lets a gateway key read and report only on its own agents', async () => {
    const t = await setup();
    await registerBillingBot(t);
    const gw = await t.gatewayCaller(['support-bot']);
    const mine = await t.decisions.decide(t.tenantId, refund(100), gw.principal);
    expect((await t.decisions.get(t.tenantId, mine.id, gw.principal)).id).toBe(mine.id);
    expect(
      (
        await t.decisions.reportResult(
          t.tenantId,
          mine.id,
          { status: 'executed' },
          gw.principal,
        )
      ).status,
    ).toBe('executed');

    // A decision for another agent of the same tenant, made by an agent key.
    const theirs = await t.decisions.decide(t.tenantId, {
      agent: 'billing-bot',
      tool: 'refund',
      params: {},
    });
    await expectDomainError(
      t.decisions.get(t.tenantId, theirs.id, gw.principal),
      404,
      'not_found',
    );
    await expectDomainError(
      t.decisions.reportResult(t.tenantId, theirs.id, { status: 'failed' }, gw.principal),
      404,
      'not_found',
    );
  });

  it('does not hand a gateway key another agent decision through an idempotency key', async () => {
    const t = await setup();
    await registerBillingBot(t);
    const gw = await t.gatewayCaller(['support-bot']);
    await t.decisions.decide(t.tenantId, {
      agent: 'billing-bot',
      tool: 'refund',
      params: {},
      idempotencyKey: 'shared-idem-key',
    });
    await expectDomainError(
      t.decisions.decide(
        t.tenantId,
        { ...refund(100), idempotencyKey: 'shared-idem-key' },
        gw.principal,
      ),
      404,
      'not_found',
    );
  });

  it('keeps a decision of a revoked gateway key marked as gateway', async () => {
    const t = await setup();
    const gw = await t.gatewayCaller();
    const view = await t.decisions.decide(t.tenantId, refund(100), gw.principal);
    await t.gatewayKeys.revoke(t.tenantId, gw.id, 'ops');
    expect(await row(t, view.id)).toMatchObject({ via: 'gateway', gatewayKeyId: gw.id });
  });

  it('cannot store a gateway decision without the key that made it', async () => {
    const t = await setup();
    const err = await t.db
      .insert(decisions)
      .values({
        tenantId: t.tenantId,
        agentKey: 'support-bot',
        tool: 'refund',
        params: {},
        outcome: 'allow',
        status: 'allowed',
        reasons: [],
        via: 'gateway',
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(Error);
    const cause = (err as { cause?: { message?: string; constraint?: string } }).cause;
    expect(`${cause?.constraint ?? ''} ${cause?.message ?? ''}`).toMatch(
      /decisions_gateway_via_ck/,
    );
  });
});

describe('gateway keys: Watch', () => {
  it('gives no gateway credit to an agent that lies, and shows the lie as a failure', async () => {
    const t = await setup();
    const agentKey = await t.apiKeys.create(t.tenantId, 'agent', 'agent');
    const liar = (await t.apiKeys.verify(agentKey.key))!;
    for (let i = 0; i < 4; i++) {
      await t.decisions.decide(t.tenantId, { ...refund(100), via: 'gateway' }, liar);
    }
    await t.decisions.decide(t.tenantId, { ...refund(100), via: 'sdk' }, liar);

    const [agent] = await t.watch.inventory(t.tenantId);
    expect(agent!.via).toEqual({ sdk: 1, gateway: 0, direct: 4 });

    const score = await t.watch.score(t.tenantId, 'support-bot', 30);
    const controls = score.parts.find((p) => p.name === 'controls')!;
    expect(controls.inputs).toMatchObject({ via_gateway: 0, via_direct: 4 });
    expect(controls.why.join(' ')).toMatch(/0% of requests were made by a gateway key/);

    const failures = await t.watch.failures(t.tenantId, { windowDays: 30 });
    expect(failures.groups).toEqual([
      expect.objectContaining({ cause: 'control:via_not_trusted', count: 4 }),
    ]);
  });

  it('gives gateway credit for decisions made by a gateway key', async () => {
    const t = await setup();
    const gw = await t.gatewayCaller();
    for (let i = 0; i < 3; i++) {
      await t.decisions.decide(t.tenantId, refund(100), gw.principal);
    }
    await t.decisions.decide(t.tenantId, { ...refund(100), via: 'sdk' });
    const [agent] = await t.watch.inventory(t.tenantId);
    expect(agent!.via).toEqual({ sdk: 1, gateway: 3, direct: 0 });
    const score = await t.watch.score(t.tenantId, 'support-bot', 30);
    const controls = score.parts.find((p) => p.name === 'controls')!;
    expect(controls.inputs).toMatchObject({ via_gateway: 3 });
    expect(controls.why.join(' ')).toMatch(/75% of requests were made by a gateway key/);
  });
});

describe('migration 0006', () => {
  it('turns earlier unproven gateway claims into direct calls and keeps the rest', async () => {
    // Apply the migrations up to 0005, write rows as the old code did, then
    // apply 0006.
    const full = path.resolve(__dirname, '../drizzle');
    const partial = mkdtempSync(path.join(tmpdir(), 'riskbound-migrations-'));
    cpSync(full, partial, { recursive: true });
    const journalPath = path.join(partial, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: Array<{ tag: string }>;
    };
    const upTo = journal.entries.findIndex((e) => e.tag.startsWith('0006_'));
    expect(upTo).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, upTo);
    writeFileSync(journalPath, JSON.stringify(journal));

    const db = drizzle(new PGlite(), { schema }) as unknown as Db;
    await migrate(db as never, { migrationsFolder: partial });
    // Plain SQL: the tenants table at 0005 has none of the later columns
    // that the current schema would name in an insert.
    const [tenant] = rowsOf<{ id: string }>(
      await db.execute(sql`insert into tenants (name) values ('Old') returning id`),
    );
    for (const via of ['gateway', 'sdk', null]) {
      await db.execute(
        sql`insert into decisions (tenant_id, agent_key, tool, params, outcome, status, reasons, via)
            values (${tenant!.id}, 'support-bot', 'refund', '{}'::jsonb, 'allow', 'allowed', '[]'::jsonb, ${via})`,
      );
    }

    await migrate(db as never, { migrationsFolder: full });
    const rows = await db
      .select({ via: decisions.via, gatewayKeyId: decisions.gatewayKeyId })
      .from(decisions)
      .where(eq(decisions.tenantId, tenant!.id));
    expect(rows.filter((r) => r.via === 'sdk')).toHaveLength(1);
    expect(rows.filter((r) => r.via === null)).toHaveLength(2);
    expect(rows.every((r) => r.gatewayKeyId === null)).toBe(true);
  });
});
