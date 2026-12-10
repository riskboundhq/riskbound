import { createHash, createPublicKey, verify } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { canonicalJson } from '../src/common/hash';
import { tenants } from '../src/db/schema';
import { rowsOf } from '../src/db/rows';
import { runWithTenant } from '../src/db/tenant-scope';
import { AGENTS, type AgentsService } from '../src/modules/agents/agents.service';
import { API_KEYS, type ApiKeysService } from '../src/modules/auth/api-keys.service';
import { DB, type Db } from '../src/db/types';
import { EVENT_LOG, type EventLog } from '../src/modules/decisions/event-log';
import { EVENT_SIGNER, type EventSigner } from '../src/modules/evidence/signer';
import { SIGNING_KEYS, type SigningKeyStore } from '../src/modules/evidence/signing-keys';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { PassportService } from '../src/modules/passport/passport.service';
import { POLICY_STORE, type PolicyStore } from '../src/modules/policy/policy.store';
import { httpCall, useApi } from './api-harness';

// A passport for an agent, and admitting an outside agent on one
// (docs/adr/0041). Two organisations on one server: the holder runs the
// agent "support-bot", the host owns the tools and decides whom to admit.

const h = useApi({ edition: () => null });

const AUDIENCE = 'https://tools.host.example/mcp';

// The host admits an outside agent to refunds, as its own agent "visitors",
// only on a passport whose organisation ran an attack test that held.
const HOST_POLICY = `
@id("visitors-refund")
permit (principal, action == Action::"act", resource == Tool::"refund")
when { context.amount_minor <= 5000 };

@id("visitors-need-a-passport")
forbid (principal == Agent::"visitors", action, resource)
when { !context.passport.present };

@id("visitors-need-a-test-that-held")
forbid (principal == Agent::"visitors", action, resource)
when { context.passport.present && !context.passport.attack_test_holds };
`;

const host = { tenantId: '', adminKey: '', gatewayKey: '' };

type Method = 'GET' | 'POST' | 'PUT';
const call = (method: Method, path: string, key: string, body?: unknown) =>
  httpCall(h.baseUrl, method, path, { key, body });
const holder = (method: Method, path: string, body?: unknown) =>
  call(method, path, h.adminKey, body);
const asHost = (method: Method, path: string, body?: unknown) =>
  call(method, path, host.adminKey, body);
const events = async (tenantId: string, type: string) =>
  rowsOf<{ payload: Record<string, unknown> }>(
    await h.db.execute(
      sql`select payload from events where tenant_id = ${tenantId} and type = ${type} order by seq`,
    ),
  );

async function issue(audience = AUDIENCE, key = h.adminKey) {
  const res = await call('POST', '/v1/passports', key, {
    agent: 'support-bot',
    audience,
  });
  expect(res.status).toBe(200);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests check fields one by one
  return res.body as { passport: string; expiresAt: string; statement: any };
}

const check = (passport: string, audience = AUDIENCE) =>
  asHost('POST', '/v1/passports/check', { passport, audience });

// What a passport holds, as its holder would read it.
const open = (passport: string) =>
  JSON.parse(Buffer.from(passport.slice('rbp1.'.length), 'base64url').toString('utf8'));
const seal = (value: unknown) =>
  `rbp1.${Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')}`;

const decideAsVisitor = (passport: string | null, amount = 1000) =>
  call('POST', '/v1/decisions', host.gatewayKey, {
    agent: 'visitors',
    tool: 'refund',
    params: { order_id: 'ord_9', amount_minor: amount, currency: 'USD' },
    ...(passport ? { passport: { token: passport, audience: AUDIENCE } } : {}),
  });

let holderOrg = '';

beforeAll(async () => {
  const [tenant] = await h.db.insert(tenants).values({ name: 'Host Co' }).returning();
  host.tenantId = tenant!.id;
  await runWithTenant(host.tenantId, async () => {
    const keys = h.app.get<ApiKeysService>(API_KEYS);
    host.adminKey = (await keys.create(host.tenantId, 'admin', 'admin')).key;
    await h.app.get<AgentsService>(AGENTS).register(host.tenantId, {
      key: 'visitors',
      name: 'Outside agents',
      dailySpendCapMinor: 200_000,
      ratePerMinute: 1_000,
    });
    const policies = h.app.get<PolicyStore>(POLICY_STORE);
    const policy = await policies.create(host.tenantId, HOST_POLICY);
    await policies.activate(host.tenantId, policy.version, 'test');
  });
  const gateway = await asHost('POST', '/v1/gateway-keys', {
    name: 'tools gateway',
    agents: ['visitors'],
  });
  expect(gateway.status).toBe(201);
  host.gatewayKey = gateway.body.key;
  holderOrg = (await holder('GET', '/v1/passports/org')).body.org.id;
});

describe('a passport', () => {
  it('states what the server holds about the agent, and is signed', async () => {
    expect(holderOrg).toMatch(/^org_[a-z2-7]{20}$/);
    // The same id every time.
    expect((await holder('GET', '/v1/passports/org')).body.org.id).toBe(holderOrg);

    const made = await issue();
    const { passport, signature } = open(made.passport);
    expect(passport).toEqual(made.statement);
    expect(passport).toMatchObject({
      kind: 'riskbound-passport-1',
      audience: AUDIENCE,
      org: { id: holderOrg, name: 'API test' },
      agent: { name: 'support-bot', title: 'Support bot' },
      // An admin key asked, so nothing proves it was the agent's own.
      keyBound: false,
      policy: { version: 1 },
      controls: { boundKeysOnly: false, approvedToolsOnly: false, peopleOnly: false },
      attackTest: null,
      record: { days: 30 },
    });
    // It lasts minutes.
    const life = Date.parse(passport.expiresAt) - Date.parse(passport.issuedAt);
    expect(life).toBe(15 * 60 * 1000);
    // No tenant id and no key anywhere in it.
    expect(made.passport).not.toContain(h.tenantId);
    expect(JSON.stringify(passport)).not.toContain(h.tenantId);

    // Anyone with the server's public key can check it.
    const [key] = rowsOf<{ public_key_pem: string }>(
      await h.db.execute(
        sql`select public_key_pem from signing_keys where key_id = ${signature.keyId}`,
      ),
    );
    const digest = createHash('sha256').update(canonicalJson(passport), 'utf8').digest();
    expect(
      verify(
        null,
        digest,
        createPublicKey(key!.public_key_pem),
        Buffer.from(signature.signature, 'base64'),
      ),
    ).toBe(true);

    const [event] = (await events(h.tenantId, 'passport.issued')).slice(-1);
    expect(event!.payload).toMatchObject({
      passport_id: passport.id,
      agent: 'support-bot',
      audience: AUDIENCE,
      key_bound: false,
    });
  });

  it('says when the agent proved itself with its own key, and a key gets one for its own agent only', async () => {
    const bound = await holder('POST', '/v1/keys', {
      name: 'support-bot only',
      role: 'agent',
      agents: ['support-bot'],
    });
    const made = await issue(AUDIENCE, bound.body.key);
    expect(made.statement.keyBound).toBe(true);

    await holder('POST', '/v1/agents', { key: 'billing-bot', name: 'Billing bot' });
    const other = await call('POST', '/v1/passports', bound.body.key, {
      agent: 'billing-bot',
      audience: AUDIENCE,
    });
    expect(other.status).toBe(403);
    expect(other.body.code).toBe('agent_not_bound');
  });

  it('is not made for an unknown agent, a place too short to name, or for too long', async () => {
    expect(
      (await holder('POST', '/v1/passports', { agent: 'nobody', audience: AUDIENCE }))
        .status,
    ).toBe(404);
    expect(
      (await holder('POST', '/v1/passports', { agent: 'support-bot', audience: 'x' }))
        .status,
    ).toBe(400);
    expect(
      (
        await holder('POST', '/v1/passports', {
          agent: 'support-bot',
          audience: AUDIENCE,
          minutes: 600,
        })
      ).status,
    ).toBe(400);
  });

  it('carries the last attack test, and whether the live policy is still the tested one', async () => {
    const ran = await holder('POST', '/v1/attack-tests', {});
    expect(ran.status).toBe(201);
    const made = await issue();
    expect(made.statement.attackTest).toMatchObject({
      pack: 'riskbound-attack-pack-1',
      policyVersion: 1,
      current: true,
    });
    expect(typeof made.statement.attackTest.holds).toBe('boolean');
    const preview = await holder('GET', '/v1/passports/preview?agent=support-bot');
    expect(preview.body.attackTest.ranAt).toBe(made.statement.attackTest.ranAt);
    expect(preview.body.id).toBeUndefined();
  });
});

describe('showing a passport', () => {
  it('is refused until the host admits passports and lists the organisation', async () => {
    const { passport } = await issue();
    const off = await check(passport);
    expect(off.body).toMatchObject({ admitted: false, reason: 'not_admitting' });

    // An agent key cannot check or change who is admitted.
    expect(
      (
        await call('POST', '/v1/passports/check', h.agentKey, {
          passport,
          audience: AUDIENCE,
        })
      ).status,
    ).toBe(403);
    expect(
      (await call('PUT', '/v1/passports/admission', h.agentKey, { mode: 'listed' }))
        .status,
    ).toBe(403);

    expect(
      (await asHost('PUT', '/v1/passports/admission', { mode: 'listed' })).body.mode,
    ).toBe('listed');
    const second = await issue();
    expect((await check(second.passport)).body).toMatchObject({
      admitted: false,
      reason: 'org_not_listed',
    });

    const listed = await asHost('POST', '/v1/passports/admission/orgs', {
      org_id: holderOrg,
      label: 'Our support vendor',
    });
    expect(listed.status).toBe(200);
    expect(listed.body.orgs).toEqual([
      expect.objectContaining({ orgId: holderOrg, label: 'Our support vendor' }),
    ]);
    // Not twice, and not itself.
    expect(
      (
        await asHost('POST', '/v1/passports/admission/orgs', {
          org_id: holderOrg,
          label: 'x',
        })
      ).status,
    ).toBe(409);
    const own = (await asHost('GET', '/v1/passports/org')).body.org.id;
    expect(
      (await asHost('POST', '/v1/passports/admission/orgs', { org_id: own, label: 'us' }))
        .status,
    ).toBe(400);

    const third = await issue();
    const ok = await check(third.passport);
    expect(ok.body.admitted).toBe(true);
    expect(ok.body.passport.org).toEqual({ id: holderOrg, name: 'API test' });

    // Each passport is on the host's record once, with what was answered.
    await check(third.passport);
    const seen = (await events(host.tenantId, 'passport.presented')).filter(
      (e) => e.payload.passport_id === third.statement.id,
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]!.payload).toMatchObject({
      org_id: holderOrg,
      agent: 'support-bot',
      admitted: true,
      reason: null,
    });
    const admission = await asHost('GET', '/v1/passports/admission');
    expect(admission.body.seen[0]).toMatchObject({ orgId: holderOrg, admitted: true });
    expect((await events(host.tenantId, 'passport.admission_changed')).length).toBe(2);
  });

  it('is refused at another place, after it runs out, and when anything in it was changed', async () => {
    const { passport } = await issue();
    expect((await check(passport, 'https://elsewhere.example/mcp')).body.reason).toBe(
      'wrong_audience',
    );

    // Changed on the way: a better record than the signed one.
    const opened = open(passport);
    const forged = seal({
      ...opened,
      passport: { ...opened.passport, keyBound: true },
    });
    expect((await check(forged)).body).toMatchObject({
      admitted: false,
      reason: 'bad_signature',
    });
    // Signed by a key this server never had.
    const stranger = seal({
      ...opened,
      signature: { ...opened.signature, keyId: 'local:0000000000000000' },
    });
    expect((await check(stranger)).body.reason).toBe('unknown_key');
    // Not a passport at all, or one with more in it than a passport has.
    expect((await check('rbp1.bm90LWEtcGFzc3BvcnQtYXQtYWxs')).body.reason).toBe(
      'malformed',
    );
    expect(
      (await check(seal({ ...opened, passport: { ...opened.passport, extra: 1 } }))).body
        .reason,
    ).toBe('malformed');
    // A forged one leaves nothing on the host's record.
    const before = (await events(host.tenantId, 'passport.presented')).length;
    await check(forged);
    expect((await events(host.tenantId, 'passport.presented')).length).toBe(before);

    // One minute, then it has run out: the same check, two minutes later.
    const short = await holder('POST', '/v1/passports', {
      agent: 'support-bot',
      audience: AUDIENCE,
      minutes: 1,
    });
    expect((await check(short.body.passport)).body.admitted).toBe(true);
    const later = new PassportService({
      db: h.app.get<Db>(DB),
      clock: () => new Date(Date.now() + 2 * 60 * 1000),
      eventLog: h.app.get<EventLog>(EVENT_LOG),
      limiter: new InMemoryRateLimiter(() => new Date()),
      signer: h.app.get<EventSigner>(EVENT_SIGNER),
      keys: h.app.get<SigningKeyStore>(SIGNING_KEYS),
    });
    const expired = await runWithTenant(host.tenantId, () =>
      later.check(host.tenantId, { passport: short.body.passport, audience: AUDIENCE }),
    );
    expect(expired).toMatchObject({ admitted: false, reason: 'expired' });
  });

  it('stops being admitted the moment its holder stops the agent', async () => {
    const { passport } = await issue();
    expect((await check(passport)).body.admitted).toBe(true);
    expect(
      (
        await holder('POST', '/v1/agents/support-bot/status', {
          status: 'paused',
          actor: 't',
        })
      ).status,
    ).toBeLessThan(300);
    expect((await check(passport)).body).toMatchObject({
      admitted: false,
      reason: 'holder_stopped',
    });
    // And no new passport is made for it.
    expect(
      (
        await holder('POST', '/v1/passports', {
          agent: 'support-bot',
          audience: AUDIENCE,
        })
      ).status,
    ).toBe(409);
    await holder('POST', '/v1/agents/support-bot/status', {
      status: 'active',
      actor: 't',
    });
    expect((await check(passport)).body.admitted).toBe(true);
  });
});

describe('an action that comes on a passport', () => {
  it('is decided by the host policy, which reads the passport', async () => {
    const { passport, statement } = await issue();
    // The host's own agent "visitors" with no passport is refused by policy.
    const bare = await decideAsVisitor(null);
    expect(bare.body.outcome).toBe('block');
    expect(bare.body.reasons).toContain('visitors-need-a-passport');

    const res = await decideAsVisitor(passport);
    expect(res.status).toBe(200);
    if (statement.attackTest.holds) {
      expect(res.body.outcome).toBe('allow');
    } else {
      expect(res.body.outcome).toBe('block');
      expect(res.body.reasons).toContain('visitors-need-a-test-that-held');
    }
    // The decision's record says whose agent it was.
    const [event] = (await events(host.tenantId, 'decision.made')).slice(-1);
    expect(event!.payload.passport).toEqual({
      id: statement.id,
      org_id: holderOrg,
      org_name: 'API test',
      agent: 'support-bot',
    });
    // A decision with no passport records none.
    const [earlier] = (await events(host.tenantId, 'decision.made')).slice(-2);
    expect(earlier!.payload.passport).toBeUndefined();
  });

  it('is blocked when the passport does not check out, whatever the policy says', async () => {
    const { passport } = await issue();
    const opened = open(passport);
    const forged = seal({ ...opened, passport: { ...opened.passport, keyBound: true } });
    const res = await decideAsVisitor(forged);
    expect(res.body.outcome).toBe('block');
    expect(res.body.reasons).toEqual(['passport_bad_signature']);

    // The organisation is taken off the list: the same passport stops working.
    expect((await decideAsVisitor(passport)).body.reasons).not.toContain(
      'passport_org_not_listed',
    );
    const removed = await asHost('POST', '/v1/passports/admission/orgs/remove', {
      org_id: holderOrg,
    });
    expect(removed.body.orgs).toEqual([]);
    const after = await decideAsVisitor(passport);
    expect(after.body.outcome).toBe('block');
    expect(after.body.reasons).toEqual(['passport_org_not_listed']);
  });
});
