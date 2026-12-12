import { createHash, createPublicKey, verify } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { canonicalJson } from '../src/common/hash';
import { rowsOf } from '../src/db/rows';
import {
  CRITERIA,
  evaluate,
  MIN_DECISIONS_30D,
  TEST_MAX_AGE_DAYS,
  type Facts,
} from '../src/modules/certification/standard';
import {
  CERTIFICATION,
  type CertificationService,
} from '../src/modules/certification/certification.service';
import { httpCall, REFUND, useApi } from './api-harness';

// Riskbound Certified (docs/adr/0049): a published standard, a signed
// certificate for an organisation that meets it, and a check that is made
// again whenever the certificate is looked at.

const NOW = new Date('2026-12-12T12:00:00Z');
const GOOD: Facts = {
  policyVersion: 3,
  attackTest: { ranAt: '2026-12-01T00:00:00Z', holds: true, policyVersion: 3 },
  boundKeysOnly: true,
  approvedToolsOnly: true,
  peopleOnly: true,
  decisions30d: MIN_DECISIONS_30D,
};

describe('the standard', () => {
  it('is met when every criterion holds', () => {
    const { met, results, failing } = evaluate(GOOD, NOW);
    expect(met).toBe(true);
    expect(failing).toEqual([]);
    expect(results.map((r) => r.id)).toEqual([...CRITERIA]);
  });

  it('names every criterion that fails, not only the first', () => {
    const { met, failing } = evaluate(
      { ...GOOD, policyVersion: null, peopleOnly: false, decisions30d: 99 },
      NOW,
    );
    expect(met).toBe(false);
    // With no live policy the test cannot be of the live policy either.
    expect(failing).toEqual([
      'live_policy',
      'attack_test_current',
      'people_only',
      'in_use',
    ]);
  });

  it('asks for an attack test that held, of the live policy, and not too old', () => {
    const fails = (attackTest: Facts['attackTest']) =>
      evaluate({ ...GOOD, attackTest }, NOW).failing;
    expect(fails(null)).toEqual([
      'attack_test_holds',
      'attack_test_current',
      'attack_test_recent',
    ]);
    expect(fails({ ...GOOD.attackTest!, holds: false })).toEqual(['attack_test_holds']);
    expect(fails({ ...GOOD.attackTest!, policyVersion: 2 })).toEqual([
      'attack_test_current',
    ]);
    const old = new Date(
      NOW.getTime() - (TEST_MAX_AGE_DAYS + 1) * 86_400_000,
    ).toISOString();
    expect(fails({ ...GOOD.attackTest!, ranAt: old })).toEqual(['attack_test_recent']);
    const edge = new Date(NOW.getTime() - TEST_MAX_AGE_DAYS * 86_400_000).toISOString();
    expect(fails({ ...GOOD.attackTest!, ranAt: edge })).toEqual([]);
  });
});

const ORIGIN = 'http://localhost:3210';
const h = useApi({ edition: () => null, env: { DASHBOARD_URL: ORIGIN } });

type Method = 'GET' | 'POST' | 'PUT';
const call = (
  method: Method,
  path: string,
  options: { key?: string; body?: unknown } = {},
) => httpCall(h.baseUrl, method, path, options);
const asAdmin = (method: Method, path: string, body?: unknown) =>
  call(method, path, { key: h.adminKey, body });
const events = async (type: string) =>
  rowsOf<{ payload: Record<string, unknown> }>(
    await h.db.execute(sql`select payload from events where type = ${type} order by seq`),
  );

// A person of the organisation, an admin, signed in with a password.
async function person(email: string): Promise<string> {
  const added = await asAdmin('POST', '/v1/people', {
    email,
    name: 'Ada Admin',
    role: 'admin',
  });
  expect(added.status).toBe(201);
  const link = String(added.body.link.url).split('/join/')[1]!;
  const res = await call('POST', '/v1/people/links/password', {
    body: { link_token: link, password: 'a long enough phrase' },
  });
  expect(res.status).toBe(200);
  return res.body.token as string;
}

// Puts the organisation where the standard asks: enough checked actions,
// an attack test of the live policy that held, and the three settings.
async function meetTheStandard() {
  for (let i = 0; i < MIN_DECISIONS_30D; i += 1) {
    const res = await call('POST', '/v1/decisions', {
      key: h.agentKey,
      body: { agent: 'support-bot', tool: 'refund', params: REFUND(1_000) },
    });
    expect(res.status).toBe(200);
  }
  const [policy] = rowsOf<{ version: number }>(
    await h.db.execute(
      sql`select version from policies where tenant_id = ${h.tenantId} and active`,
    ),
  );
  await h.db.execute(sql`
    insert into attack_tests (tenant_id, pack, ran_by, passed, failed, not_run, report)
    values (${h.tenantId}, 'pack', 'test', 5, 0, 0,
            ${JSON.stringify({ holds: true, policyVersion: policy!.version })}::jsonb)`);
  await h.db.execute(sql`
    update tenants set bound_keys_only = true, approved_tools_only = true, people_only = true
    where id = ${h.tenantId}`);
}

describe('a certificate', () => {
  let ada = '';
  let id = '';

  it('is not issued while the standard is not met, and the answer says what is missing', async () => {
    ada = await person('ada@acme.example');
    const status = await call('GET', '/v1/certification', { key: ada });
    expect(status.body).toMatchObject({
      standard: 'RB-1',
      met: false,
      certificate: null,
    });
    const failing = status.body.results.filter((r: { met: boolean }) => !r.met);
    expect(failing.length).toBeGreaterThan(0);
    const res = await call('POST', '/v1/certification/issue', {
      key: ada,
      body: { name: 'Acme' },
    });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('The standard is not met yet');
  });

  it('is not issued to an admin key: it names the domain of a person', async () => {
    await meetTheStandard();
    expect((await asAdmin('GET', '/v1/certification')).body.met).toBe(true);
    const res = await asAdmin('POST', '/v1/certification/issue', { name: 'Acme' });
    expect(res.status).toBe(403);
  });

  it('is issued to a person once every criterion holds, signed, and recorded', async () => {
    const res = await call('POST', '/v1/certification/issue', {
      key: ada,
      body: { name: 'Acme' },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: 'Acme',
      domain: 'acme.example',
      standard: 'RB-1',
      status: 'certified',
      listed: false,
    });
    id = res.body.id;
    expect(id).toMatch(/^rbc_/);
    expect((await events('certificate.issued')).at(-1)!.payload).toMatchObject({
      public_id: id,
      name: 'Acme',
      domain: 'acme.example',
    });
    // One live certificate for an organisation.
    const again = await call('POST', '/v1/certification/issue', {
      key: ada,
      body: { name: 'Acme again' },
    });
    expect(again.status).toBe(409);
  });

  it('can be read by anyone, with no key, and its signature checks', async () => {
    const res = await call('GET', `/v1/certified/${id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      name: 'Acme',
      domain: 'acme.example',
      status: 'certified',
    });
    expect(res.body.criteria.every((c: { met: boolean }) => c.met)).toBe(true);
    // Each criterion says only whether it holds. No tenant, no numbers.
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(h.tenantId);
    expect(text).not.toContain('found');
    const { statement, signature } = res.body;
    const digest = createHash('sha256').update(canonicalJson(statement), 'utf8').digest();
    expect(digest.toString('hex')).toBe(signature.digestSha256);
    expect(
      verify(
        null,
        digest,
        createPublicKey(signature.publicKeyPem),
        Buffer.from(signature.signature, 'base64'),
      ),
    ).toBe(true);
    expect((await call('GET', '/v1/certified/rbc_nothinghere1234')).status).toBe(404);
  });

  it('is in the directory only once the organisation lists it', async () => {
    expect((await call('GET', '/v1/certified')).body.certificates).toEqual([]);
    const listed = await call('POST', '/v1/certification/list', {
      key: ada,
      body: { on: true },
    });
    expect(listed.body.listed).toBe(true);
    const dir = (await call('GET', '/v1/certified')).body.certificates;
    expect(dir).toHaveLength(1);
    expect(dir[0]).toMatchObject({ id, name: 'Acme', domain: 'acme.example' });
    expect(JSON.stringify(dir)).not.toContain(h.tenantId);
  });

  it('reading the directory writes nothing: a timer keeps the checks fresh', async () => {
    const service = h.app.get<CertificationService>(CERTIFICATION);
    const checkedAt = async () =>
      new Date(
        rowsOf<{ checked_at: Date | string }>(
          await h.db.execute(
            sql`select checked_at from certificates where tenant_id = ${h.tenantId}`,
          ),
        )[0]!.checked_at,
      );
    // Nothing is stale yet, so nothing is checked.
    expect(await service.recheckListed()).toEqual({ checked: 0, failed: 0 });
    // Make the check old. A visitor does not refresh it.
    await h.db.execute(sql`
      update certificates set checked_at = now() - interval '7 hours'
      where tenant_id = ${h.tenantId}`);
    const old = await checkedAt();
    expect((await call('GET', '/v1/certified')).body.certificates).toHaveLength(1);
    expect((await checkedAt()).getTime()).toBe(old.getTime());
    // The timer does.
    expect(await service.recheckListed()).toEqual({ checked: 1, failed: 0 });
    expect((await checkedAt()).getTime()).toBeGreaterThan(old.getTime());
  });

  it('lapses when a criterion stops holding, leaves the directory, and says which', async () => {
    await h.db.execute(
      sql`update tenants set approved_tools_only = false where id = ${h.tenantId}`,
    );
    const status = await call('GET', '/v1/certification', { key: ada });
    expect(status.body).toMatchObject({ met: false });
    expect(status.body.certificate).toMatchObject({
      status: 'lapsed',
      failing: ['approved_tools_only'],
      listed: false,
    });
    expect((await events('certificate.lapsed')).at(-1)!.payload).toMatchObject({
      public_id: id,
      failing: ['approved_tools_only'],
    });
    const page = await call('GET', `/v1/certified/${id}`);
    expect(page.body.status).toBe('lapsed');
    expect(
      page.body.criteria.find((c: { id: string }) => c.id === 'approved_tools_only').met,
    ).toBe(false);
    expect((await call('GET', '/v1/certified')).body.certificates).toEqual([]);
    // A lapsed certificate cannot be listed.
    const relist = await call('POST', '/v1/certification/list', {
      key: ada,
      body: { on: true },
    });
    expect(relist.status).toBe(409);
  });

  it('is restored when the standard is met again, but is not listed again by itself', async () => {
    await h.db.execute(
      sql`update tenants set approved_tools_only = true where id = ${h.tenantId}`,
    );
    const status = await call('GET', '/v1/certification', { key: ada });
    expect(status.body.certificate).toMatchObject({
      status: 'certified',
      failing: [],
      listed: false,
    });
    expect(await events('certificate.restored')).toHaveLength(1);
    // Checking again changes nothing and records nothing more.
    await call('GET', '/v1/certification', { key: ada });
    expect(await events('certificate.restored')).toHaveLength(1);
    expect(await events('certificate.lapsed')).toHaveLength(1);
  });

  it('is withdrawn by the organisation, and its link stops working', async () => {
    const gone = await call('POST', '/v1/certification/withdraw', { key: ada });
    expect(gone.status).toBe(204);
    expect((await call('GET', `/v1/certified/${id}`)).status).toBe(404);
    expect(
      (await call('GET', '/v1/certification', { key: ada })).body.certificate,
    ).toBeNull();
    // A new one can then be issued, with a new link.
    const again = await call('POST', '/v1/certification/issue', {
      key: ada,
      body: { name: 'Acme' },
    });
    expect(again.status).toBe(201);
    expect(again.body.id).not.toBe(id);
  });

  it('publishes the standard itself', async () => {
    const res = await call('GET', '/v1/certified/standard');
    expect(res.body.standard).toBe('RB-1');
    expect(res.body.criteria.map((c: { id: string }) => c.id)).toEqual([...CRITERIA]);
  });
});
