import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { DomainError } from '../src/common/errors';
import { decisions, events, tenants } from '../src/db/schema';
import { runWithTenant } from '../src/db/tenant-scope';
import { agentsHeldTo, type Principal } from '../src/modules/auth/api-keys.service';
import { KeysService } from '../src/modules/auth/keys.service';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { TracesService } from '../src/modules/traces/traces.service';
import { setup, type Setup } from './helpers';

// Agent keys bound to the agents they may act for (docs/adr/0034). A bound
// key proves which agent is asking. A key with no binding may name any
// agent, as every agent key could before, unless the organisation says it
// only accepts bound keys.

async function keysFor(t: Setup) {
  const sso = { requiresSso: async () => false };
  const keys = new KeysService(t.appDb, t.clock, t.eventLog, sso);
  const admin = await t.apiKeys.create(t.tenantId, 'admin', 'admin');
  const caller = (await t.apiKeys.verify(admin.key))!;
  return { keys, caller };
}

// What the guard would hand on for a key made here.
async function principalOf(t: Setup, key: string): Promise<Principal> {
  const p = await t.apiKeys.verify(key);
  if (!p) throw new Error('the key did not verify');
  return p;
}

async function failure(promise: Promise<unknown>) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(DomainError);
  return err as DomainError;
}

const refundAs = (t: Setup, agent: string, caller: Principal, amount = 100) =>
  t.decisions.decide(
    t.tenantId,
    { agent, tool: 'refund', params: { amount_minor: amount, currency: 'USD' } },
    caller,
  );

const traces = (t: Setup) =>
  new TracesService(t.appDb, t.eventLog, new InMemoryRateLimiter(t.clock), t.clock);

async function twoAgents() {
  const t = await setup();
  await t.agents.register(t.tenantId, { key: 'billing-bot', name: 'Billing bot' });
  const { keys, caller } = await keysFor(t);
  return { t, keys, caller };
}

describe('who a key is held to', () => {
  it('holds a gateway key and a bound agent key, and nobody else', () => {
    expect(agentsHeldTo({ role: 'gateway', agents: ['a'] })).toEqual(['a']);
    expect(agentsHeldTo({ role: 'gateway', agents: [] })).toEqual([]);
    expect(agentsHeldTo({ role: 'agent', agents: ['a'], bound: true })).toEqual(['a']);
    expect(agentsHeldTo({ role: 'agent', agents: [], bound: false })).toBeNull();
    expect(agentsHeldTo({ role: 'agent', agents: [] })).toBeNull();
    expect(agentsHeldTo({ role: 'admin', agents: [] })).toBeNull();
  });
});

describe('making a bound agent key', () => {
  it('binds the key to its agents, records them, and reads them back with the key', async () => {
    const { t, keys, caller } = await twoAgents();
    const made = await keys.create(
      caller,
      { name: 'support', role: 'agent', agents: ['support-bot', 'support-bot'] },
      'Ana',
    );
    expect(made.agents).toEqual(['support-bot']);
    expect(await t.apiKeys.verify(made.key)).toMatchObject({
      role: 'agent',
      agents: ['support-bot'],
      bound: true,
      boundKeysOnly: false,
    });

    const [event] = await t.db
      .select()
      .from(events)
      .where(and(eq(events.tenantId, t.tenantId), eq(events.type, 'api_key.created')));
    expect(event!.payload).toMatchObject({ role: 'agent', agents: ['support-bot'] });

    const listed = await keys.list(t.tenantId);
    expect(listed.find((k) => k.id === made.id)!.agents).toEqual(['support-bot']);
  });

  it('refuses an agent that is not registered, and binds nothing', async () => {
    const { t, keys, caller } = await twoAgents();
    const err = await failure(
      keys.create(caller, { name: 'typo', role: 'agent', agents: ['suport-bot'] }, 'Ana'),
    );
    expect(err).toMatchObject({ status: 400 });
    expect(err.message).toContain('suport-bot');
    expect((await keys.list(t.tenantId)).some((k) => k.name === 'typo')).toBe(false);
  });

  it('refuses agents on an admin key', async () => {
    const { keys, caller } = await twoAgents();
    const err = await failure(
      keys.create(caller, { name: 'ops', role: 'admin', agents: ['support-bot'] }, 'Ana'),
    );
    expect(err).toMatchObject({ status: 400 });
  });

  it('one key may be bound to several agents', async () => {
    const { t, keys, caller } = await twoAgents();
    const made = await keys.create(
      caller,
      { name: 'both', role: 'agent', agents: ['support-bot', 'billing-bot'] },
      'Ana',
    );
    const key = await principalOf(t, made.key);
    expect((await refundAs(t, 'support-bot', key)).outcome).toBe('allow');
    // billing-bot is registered, so the policy is what answers.
    expect((await refundAs(t, 'billing-bot', key)).outcome).toBe('allow');
  });
});

describe('what a bound agent key may do', () => {
  it('asks for its own agent, and is refused when it names another', async () => {
    const { t, keys, caller } = await twoAgents();
    const made = await keys.create(
      caller,
      { name: 'support', role: 'agent', agents: ['support-bot'] },
      'Ana',
    );
    const key = await principalOf(t, made.key);

    expect((await refundAs(t, 'support-bot', key)).outcome).toBe('allow');
    const before = await t.db.select().from(decisions);

    const err = await failure(refundAs(t, 'billing-bot', key));
    expect(err).toMatchObject({ code: 'agent_not_bound', status: 403 });
    expect(err.message).toContain('agent key');
    // Refused before anything is recorded: the agent did not ask.
    expect(await t.db.select().from(decisions)).toHaveLength(before.length);
  });

  it('cannot read another agent decision, or report its result', async () => {
    const { t, keys, caller } = await twoAgents();
    const support = await principalOf(
      t,
      (
        await keys.create(
          caller,
          { name: 's', role: 'agent', agents: ['support-bot'] },
          'Ana',
        )
      ).key,
    );
    const billing = await principalOf(
      t,
      (
        await keys.create(
          caller,
          { name: 'b', role: 'agent', agents: ['billing-bot'] },
          'Ana',
        )
      ).key,
    );
    const theirs = await refundAs(t, 'billing-bot', billing);

    // To the support key, that decision does not exist.
    expect(await failure(t.decisions.get(t.tenantId, theirs.id, support))).toMatchObject({
      status: 404,
    });
    expect(
      await failure(
        t.decisions.reportResult(t.tenantId, theirs.id, { status: 'failed' }, support),
      ),
    ).toMatchObject({ status: 404 });
    // The key it belongs to can do both.
    expect((await t.decisions.get(t.tenantId, theirs.id, billing)).id).toBe(theirs.id);
    const done = await t.decisions.reportResult(
      t.tenantId,
      theirs.id,
      { status: 'executed' },
      billing,
    );
    expect(done.status).toBe('executed');
  });

  it("cannot get another agent's answer by sending its idempotency key", async () => {
    const { t, keys, caller } = await twoAgents();
    const support = await principalOf(
      t,
      (
        await keys.create(
          caller,
          { name: 's', role: 'agent', agents: ['support-bot'] },
          'Ana',
        )
      ).key,
    );
    const first = await t.decisions.decide(t.tenantId, {
      agent: 'billing-bot',
      tool: 'refund',
      params: { amount_minor: 100, currency: 'USD' },
      idempotencyKey: 'shared-key',
    });
    expect(first.outcome).toBe('allow');

    const err = await failure(
      t.decisions.decide(
        t.tenantId,
        {
          agent: 'support-bot',
          tool: 'refund',
          params: { amount_minor: 100, currency: 'USD' },
          idempotencyKey: 'shared-key',
        },
        support,
      ),
    );
    expect(err).toMatchObject({ status: 404 });
  });

  it('writes and ends traces for its own agent only', async () => {
    const { t, keys, caller } = await twoAgents();
    const support = await principalOf(
      t,
      (
        await keys.create(
          caller,
          { name: 's', role: 'agent', agents: ['support-bot'] },
          'Ana',
        )
      ).key,
    );
    const run = (agent: string) => ({
      id: randomUUID(),
      agent,
      name: 'ticket',
      startedAt: t.clock(),
    });
    const step = {
      id: '00000000000000a1',
      seq: 0,
      kind: 'tool' as const,
      name: 'refund',
      status: 'ok' as const,
      startedAt: t.clock(),
      endedAt: new Date(t.clock().getTime() + 100),
    };

    const mine = run('support-bot');
    expect(
      (await traces(t).ingest(t.tenantId, { run: mine, steps: [step] }, support))
        .accepted,
    ).toBe(1);

    const err = await failure(
      traces(t).ingest(t.tenantId, { run: run('billing-bot'), steps: [step] }, support),
    );
    expect(err).toMatchObject({ code: 'agent_not_bound', status: 403 });

    // A run another agent opened cannot be ended with this key.
    const theirs = run('billing-bot');
    const unbound: Principal = {
      tenantId: t.tenantId,
      keyId: randomUUID(),
      role: 'agent',
      agents: [],
    };
    await traces(t).ingest(t.tenantId, { run: theirs, steps: [step] }, unbound);
    expect(
      await failure(traces(t).end(t.tenantId, theirs.id, 'ok', support)),
    ).toMatchObject({ code: 'agent_not_bound' });
    expect((await traces(t).end(t.tenantId, mine.id, 'ok', support)).status).toBe('ok');
  });
});

describe('a key with no binding', () => {
  it('may name any agent, as every agent key could before', async () => {
    const { t, keys, caller } = await twoAgents();
    const made = await keys.create(caller, { name: 'legacy', role: 'agent' }, 'Ana');
    expect(made.agents).toEqual([]);
    const key = await principalOf(t, made.key);
    expect(key).toMatchObject({ bound: false, agents: [] });
    expect((await refundAs(t, 'support-bot', key)).outcome).toBe('allow');
    expect((await refundAs(t, 'billing-bot', key)).outcome).toBe('allow');
  });
});

describe('what the evidence says about the key', () => {
  it('records whether the agent name was proven by the key', async () => {
    const { t, keys, caller } = await twoAgents();
    const bound = await principalOf(
      t,
      (
        await keys.create(
          caller,
          { name: 's', role: 'agent', agents: ['support-bot'] },
          'Ana',
        )
      ).key,
    );
    const loose = await principalOf(
      t,
      (await keys.create(caller, { name: 'l', role: 'agent' }, 'Ana')).key,
    );
    const gateway = (await t.gatewayCaller(['support-bot'])).principal;

    const payloadOf = async (id: string) => {
      const [event] = await t.db
        .select()
        .from(events)
        .where(and(eq(events.decisionId, id), eq(events.type, 'decision.made')));
      return event!.payload as Record<string, unknown>;
    };
    expect(
      (await payloadOf((await refundAs(t, 'support-bot', bound)).id)).key_bound,
    ).toBe(true);
    expect(
      (await payloadOf((await refundAs(t, 'support-bot', loose)).id)).key_bound,
    ).toBe(false);
    expect(
      (await payloadOf((await refundAs(t, 'support-bot', gateway)).id)).key_bound,
    ).toBe(true);
    // No key at all, as in a test or a script inside the server.
    expect((await payloadOf((await t.refund(100)).id)).key_bound).toBe(false);
    // The log still verifies with the new field in it.
    expect((await t.evidence.verify(t.tenantId)).ok).toBe(true);
  });
});

describe('an organisation that only accepts bound keys', () => {
  it('counts the keys that would stop, turns the rule on, and records the change once', async () => {
    const { t, keys, caller } = await twoAgents();
    await keys.create(caller, { name: 'legacy', role: 'agent' }, 'Ana');
    const revoked = await keys.create(caller, { name: 'gone', role: 'agent' }, 'Ana');
    await keys.revoke(caller, revoked.id, 'Ana');
    await keys.create(
      caller,
      { name: 'bound', role: 'agent', agents: ['support-bot'] },
      'Ana',
    );

    // One live agent key is bound to nothing. Admin, gateway, revoked and
    // bound keys are not counted.
    await t.gatewayCaller(['support-bot']);
    expect(await keys.bindingRule(t.tenantId)).toEqual({
      boundOnly: false,
      unboundKeys: 1,
    });

    expect(await keys.setBoundOnly(t.tenantId, true, 'Ana')).toEqual({
      boundOnly: true,
      unboundKeys: 1,
    });
    // Turning on what is already on is not a change.
    await keys.setBoundOnly(t.tenantId, true, 'Ana');
    const changes = await t.db
      .select()
      .from(events)
      .where(eq(events.type, 'tenant.bound_keys_only_changed'));
    expect(changes).toHaveLength(1);
    expect(changes[0]!.payload).toEqual({ on: true, unbound_keys: 1, actor: 'Ana' });
    const [tenant] = await t.db.select().from(tenants).where(eq(tenants.id, t.tenantId));
    expect(tenant!.boundKeysOnly).toBe(true);
  });

  it('says so with every key, and will not make a key bound to nothing', async () => {
    const { t, keys, caller } = await twoAgents();
    const legacy = await keys.create(caller, { name: 'legacy', role: 'agent' }, 'Ana');
    await keys.setBoundOnly(t.tenantId, true, 'Ana');

    // The guard refuses on this: an unbound agent key in such an organisation.
    expect(await t.apiKeys.verify(legacy.key)).toMatchObject({
      role: 'agent',
      bound: false,
      boundKeysOnly: true,
    });

    const err = await failure(keys.create(caller, { name: 'new', role: 'agent' }, 'Ana'));
    expect(err).toMatchObject({ status: 400 });
    expect(err.message).toContain('agents');
    // A bound key and an admin key are made as before.
    await keys.create(
      caller,
      { name: 'ok', role: 'agent', agents: ['support-bot'] },
      'Ana',
    );
    await keys.create(caller, { name: 'ops', role: 'admin' }, 'Ana');

    // Off again: the old key reads as before.
    await keys.setBoundOnly(t.tenantId, false, 'Ana');
    expect(await t.apiKeys.verify(legacy.key)).toMatchObject({ boundKeysOnly: false });
  });

  it("is one organisation's own rule", async () => {
    const { t, keys } = await twoAgents();
    const [other] = await t.db.insert(tenants).values({ name: 'Other' }).returning();
    await runWithTenant(other!.id, () => keys.setBoundOnly(other!.id, true, 'Mallory'));
    expect((await keys.bindingRule(t.tenantId)).boundOnly).toBe(false);
  });
});
