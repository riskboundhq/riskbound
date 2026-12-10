import { and, eq } from 'drizzle-orm';
import { DomainError } from '../src/common/errors';
import { apiKeys, events, tenants } from '../src/db/schema';
import type { Principal } from '../src/modules/auth/api-keys.service';
import { KeysService } from '../src/modules/auth/keys.service';
import { setup } from './helpers';

// Agent and admin keys through the API (docs/adr/0017). Shown once, stored
// as a hash, recorded as events, and held back by a tenant that requires
// SSO.

type T = Awaited<ReturnType<typeof setup>>;

async function keysFor(t: T) {
  const sso = {
    on: false,
    required: async () => (sso.on ? ('sso' as const) : null),
  };
  const keys = new KeysService(t.appDb, t.clock, t.eventLog, sso);
  // The admin key the caller uses, as the guard would see it.
  const admin = await t.apiKeys.create(t.tenantId, 'admin', 'admin');
  const caller = (await t.apiKeys.verify(admin.key))!;
  const person: Principal = {
    tenantId: t.tenantId,
    keyId: '6a2b1c3d-0000-4000-8000-000000000001',
    role: 'admin',
    agents: [],
    person: {
      sessionId: 's1',
      issuer: 'https://idp.test',
      subject: 'u1',
      email: 'ana@acme.test',
      name: 'Ana',
      role: 'admin',
    },
  };
  return { keys, sso, admin, caller, person };
}

async function eventsOf(
  t: T,
  type: 'api_key.created' | 'api_key.revoked' | 'gateway_key.revoked',
) {
  return t.db
    .select()
    .from(events)
    .where(and(eq(events.tenantId, t.tenantId), eq(events.type, type)));
}

async function failure(promise: Promise<unknown>) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(DomainError);
  return err as DomainError;
}

describe('keys: making, listing and revoking', () => {
  it('makes an agent key that works, shows it once, and stores only its hash', async () => {
    const t = await setup();
    const { keys, caller } = await keysFor(t);
    const made = await keys.create(caller, { name: 'support bot', role: 'agent' }, 'Ana');

    expect(made.key).toMatch(/^rb_agent_/);
    expect(made.prefix).toBe(made.key.slice(0, 14));
    expect(await t.apiKeys.verify(made.key)).toEqual({
      tenantId: t.tenantId,
      keyId: made.id,
      role: 'agent',
      // Made with no agents: it may name any (docs/adr/0034).
      agents: [],
      bound: false,
      boundKeysOnly: false,
    });

    const [row] = await t.db.select().from(apiKeys).where(eq(apiKeys.id, made.id));
    expect(row!.keyHash).not.toContain(made.key);
    expect(JSON.stringify(row)).not.toContain(made.key);

    // The event names the key, never the key itself.
    const [event] = await eventsOf(t, 'api_key.created');
    expect(event!.payload).toEqual({
      key_id: made.id,
      prefix: made.prefix,
      name: 'support bot',
      role: 'agent',
      agents: [],
      actor: 'Ana',
    });
    expect(JSON.stringify(event)).not.toContain(made.key);
  });

  it('makes admin keys too', async () => {
    const t = await setup();
    const { keys, caller } = await keysFor(t);
    const made = await keys.create(caller, { name: 'ops', role: 'admin' }, 'Ana');
    expect(made.key).toMatch(/^rb_admin_/);
    expect((await t.apiKeys.verify(made.key))!.role).toBe('admin');
  });

  it('lists every key with role, prefix, created, last used, and gateway agents', async () => {
    const t = await setup();
    const { keys, caller } = await keysFor(t);
    const agent = await keys.create(caller, { name: 'bot', role: 'agent' }, 'Ana');
    const gateway = await t.gatewayKeys.create(t.tenantId, {
      name: 'edge',
      agents: ['support-bot'],
    });

    let list = await keys.list(t.tenantId);
    expect(list.map((k) => k.role).sort()).toEqual(['admin', 'agent', 'gateway']);
    expect(list.find((k) => k.id === gateway.id)).toMatchObject({
      name: 'edge',
      prefix: gateway.prefix,
      agents: ['support-bot'],
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(list.find((k) => k.id === agent.id)).toMatchObject({
      agents: [],
      lastUsedAt: null,
    });
    for (const k of list) expect(JSON.stringify(k)).not.toMatch(/key_hash|keyHash/);

    // Using a key records when, at most once a minute.
    const principal = (await t.apiKeys.verify(agent.key))!;
    await t.apiKeys.markUsed(principal);
    list = await keys.list(t.tenantId);
    expect(list.find((k) => k.id === agent.id)!.lastUsedAt).toBe(t.clock().toISOString());
  });

  it('revokes a key: it stops working and the revocation is an event', async () => {
    const t = await setup();
    const { keys, caller } = await keysFor(t);
    const agent = await keys.create(caller, { name: 'bot', role: 'agent' }, 'Ana');
    t.advance(5);
    await keys.revoke(caller, agent.id, 'Ana');

    expect(await t.apiKeys.verify(agent.key)).toBeNull();
    const [event] = await eventsOf(t, 'api_key.revoked');
    expect(event!.payload).toEqual({
      key_id: agent.id,
      prefix: agent.prefix,
      role: 'agent',
      actor: 'Ana',
    });
    expect((await keys.list(t.tenantId)).find((k) => k.id === agent.id)!.revokedAt).toBe(
      t.clock().toISOString(),
    );

    // Twice is refused, and so is a key that is not there.
    expect((await failure(keys.revoke(caller, agent.id, 'Ana'))).status).toBe(409);
    expect(
      (await failure(keys.revoke(caller, '0f0f0f0f-0000-4000-8000-000000000000', 'Ana')))
        .status,
    ).toBe(404);
    expect(await t.evidence.verify(t.tenantId)).toMatchObject({ ok: true });
  });

  it('revokes a gateway key as a gateway key revocation', async () => {
    const t = await setup();
    const { keys, caller } = await keysFor(t);
    const gateway = await t.gatewayKeys.create(t.tenantId, {
      name: 'edge',
      agents: ['support-bot'],
    });
    await keys.revoke(caller, gateway.id, 'Ana');
    expect(await t.apiKeys.verify(gateway.key)).toBeNull();
    expect(await eventsOf(t, 'api_key.revoked')).toHaveLength(0);
    const [event] = await eventsOf(t, 'gateway_key.revoked');
    expect(event!.payload).toEqual({
      key_id: gateway.id,
      prefix: gateway.prefix,
      actor: 'Ana',
    });
  });

  it('will not revoke the key the caller is using', async () => {
    const t = await setup();
    const { keys, caller, admin } = await keysFor(t);
    expect((await failure(keys.revoke(caller, admin.id, 'Ana'))).status).toBe(409);
    expect(await t.apiKeys.verify(admin.key)).not.toBeNull();
  });

  it('cannot see or revoke the keys of another tenant', async () => {
    const t = await setup();
    const { keys, caller } = await keysFor(t);
    // Another tenant's key in the same database, written as the owner.
    const [otherTenant] = await t.db
      .insert(tenants)
      .values({ name: 'Other' })
      .returning();
    const foreign = await t.db
      .insert(apiKeys)
      .values({
        tenantId: otherTenant!.id,
        name: 'foreign',
        role: 'agent',
        prefix: 'rb_agent_xxxxx',
        keyHash: 'not-a-real-hash',
      })
      .returning();
    expect((await keys.list(t.tenantId)).some((k) => k.id === foreign[0]!.id)).toBe(
      false,
    );
    expect((await failure(keys.revoke(caller, foreign[0]!.id, 'Ana'))).status).toBe(404);
    const [still] = await t.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.id, foreign[0]!.id));
    expect(still!.revokedAt).toBeNull();
  });
});

describe('keys: a tenant that requires SSO', () => {
  it('lets only a person signed in with SSO make keys', async () => {
    const t = await setup();
    const { keys, sso, caller, person } = await keysFor(t);
    sso.on = true;

    const err = await failure(keys.create(caller, { name: 'bot', role: 'agent' }, 'Ana'));
    expect(err).toMatchObject({ status: 403, code: 'sso_required' });
    await expect(keys.assertMayMakeKeys(caller)).rejects.toMatchObject({
      code: 'sso_required',
    });
    expect(await eventsOf(t, 'api_key.created')).toHaveLength(0);

    const made = await keys.create(
      person,
      { name: 'bot', role: 'agent' },
      'Ana <ana@acme.test>',
    );
    expect(made.key).toMatch(/^rb_agent_/);

    // Revoking only takes access away, so a key may still do it.
    await keys.revoke(caller, made.id, 'Ana');
    expect(await t.apiKeys.verify(made.key)).toBeNull();
  });
});
