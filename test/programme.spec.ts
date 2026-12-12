import { sql } from 'drizzle-orm';
import { rowsOf } from '../src/db/rows';
import {
  eligibility,
  MIN_DECISIONS_30D,
  MIN_HISTORY_DAYS,
  yearOf,
} from '../src/modules/programme/eligibility';
import { httpCall, REFUND, useApi } from './api-harness';

// The cover programme (docs/adr/0052): who may join, what joining
// records, a claim read against the record, and the yearly cap.

const OPERATOR_KEY = 'rb_operator_test_key_for_the_programme';
const CAP = 100_000;
const TERMS = 'https://example.test/terms/1';

const h = useApi({
  edition: () => null,
  env: {
    WAITLIST: true,
    RISKBOUND_OPERATOR_KEY: OPERATOR_KEY,
    DASHBOARD_URL: 'http://localhost:3210',
    COVER_PROGRAMME: true,
    COVER_PROGRAMME_PROVIDER: 'Example Assurance Ltd',
    COVER_PROGRAMME_CAP_MINOR: CAP,
    COVER_PROGRAMME_TERMS_VERSION: '1',
    COVER_PROGRAMME_TERMS_URL: TERMS,
  },
});

type Method = 'GET' | 'POST';
const call = (
  method: Method,
  path: string,
  options: { key?: string; body?: unknown } = {},
) => httpCall(h.baseUrl, method, path, options);
const asAdmin = (method: Method, path: string, body?: unknown) =>
  call(method, path, { key: h.adminKey, body });
const asOperator = (method: Method, path: string, body?: unknown) =>
  call(method, path, { key: OPERATOR_KEY, body });
const events = async (type: string) =>
  rowsOf<{ payload: Record<string, unknown> }>(
    await h.db.execute(sql`select payload from events where type = ${type} order by seq`),
  );

async function decide(): Promise<string> {
  const res = await call('POST', '/v1/decisions', {
    key: h.agentKey,
    body: { agent: 'support-bot', tool: 'refund', params: REFUND(1_000) },
  });
  expect(res.status).toBe(200);
  return res.body.id as string;
}

// A person of the organisation, an admin, signed in with a password.
async function person(email: string): Promise<string> {
  const added = await asAdmin('POST', '/v1/people', {
    email,
    name: 'Ada',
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

// An incident with one decision and a cost, worth `cost` in USD.
async function incident(decisionId: string, cost: number): Promise<string> {
  const opened = await asAdmin('POST', '/v1/incidents', {
    title: 'A wrong refund',
    decision_ids: [decisionId],
  });
  expect(opened.status).toBe(201);
  const added = await asAdmin('POST', `/v1/incidents/${opened.body.id}/items`, {
    kind: 'cost',
    cost_kind: 'compensation',
    amount_minor: cost,
    currency: 'USD',
  });
  expect(added.status).toBe(200);
  return opened.body.id as string;
}

describe('who may join', () => {
  const now = new Date('2026-12-12T00:00:00Z');
  const long = new Date(now.getTime() - MIN_HISTORY_DAYS * 86_400_000);

  it('asks for a certificate in force, a history and use', () => {
    const good = {
      certificate: 'certified' as const,
      firstDecisionAt: long,
      decisions30d: MIN_DECISIONS_30D,
    };
    expect(eligibility(good, now).eligible).toBe(true);
    const failing = (facts: Parameters<typeof eligibility>[0]) =>
      eligibility(facts, now)
        .checks.filter((c) => !c.ok)
        .map((c) => c.key);
    expect(failing({ ...good, certificate: 'lapsed' })).toEqual(['certified']);
    expect(failing({ ...good, certificate: null })).toEqual(['certified']);
    expect(
      failing({ ...good, firstDecisionAt: new Date(long.getTime() + 86_400_000) }),
    ).toEqual(['history']);
    expect(
      failing({ certificate: null, firstDecisionAt: null, decisions30d: 0 }),
    ).toEqual(['certified', 'history', 'in_use']);
  });

  it('counts years from the day the terms were accepted', () => {
    const accepted = new Date('2026-03-10T12:00:00Z');
    expect(yearOf(accepted, new Date('2026-03-10T12:00:00Z')).end.toISOString()).toBe(
      '2027-03-10T12:00:00.000Z',
    );
    expect(yearOf(accepted, new Date('2027-03-10T12:00:00Z')).start.toISOString()).toBe(
      '2027-03-10T12:00:00.000Z',
    );
    expect(yearOf(accepted, new Date('2028-06-01T00:00:00Z')).start.toISOString()).toBe(
      '2028-03-10T12:00:00.000Z',
    );
  });
});

describe('the cover programme', () => {
  let ada = '';
  let before = '';

  it('shows the offer and why the organisation may not join yet', async () => {
    const res = await asAdmin('GET', '/v1/programme');
    expect(res.body.open).toBe(true);
    expect(res.body.offer).toEqual({
      provider: 'Example Assurance Ltd',
      capMinor: CAP,
      currency: 'USD',
      termsVersion: '1',
      termsUrl: TERMS,
    });
    expect(res.body.eligibility.eligible).toBe(false);
    expect(res.body.enrolment).toBeNull();
    expect(res.body.note).toContain('the provider decides every claim');
  });

  it('refuses to enrol an organisation that is not eligible', async () => {
    ada = await person('ada@acme.example');
    const res = await call('POST', '/v1/programme/enrol', {
      key: ada,
      body: { accept_terms_version: '1' },
    });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('certified');
  });

  it('enrols a person who accepts the terms on offer, and records what was agreed', async () => {
    // Make the organisation eligible: use, a history and a certificate.
    for (let i = 0; i < MIN_DECISIONS_30D; i += 1) before = await decide();
    await h.db.execute(sql`
      update decisions set created_at = now() - interval '40 days'
      where id = (select id from decisions where tenant_id = ${h.tenantId}
                  and id <> ${before} order by created_at limit 1)`);
    await h.db.execute(sql`
      insert into certificates (tenant_id, public_id, name, domain, standard, statement, signature, issued_by)
      values (${h.tenantId}, 'rbc_test', 'Acme', 'acme.example', 'RB-1', '{}'::jsonb, '{}'::jsonb, 'test')`);
    // One more decision, to stay at the minimum after the backdating.
    await decide();
    expect((await asAdmin('GET', '/v1/programme')).body.eligibility.eligible).toBe(true);

    // A key is not a person.
    const byKey = await asAdmin('POST', '/v1/programme/enrol', {
      accept_terms_version: '1',
    });
    expect(byKey.status).toBe(403);
    // Old terms are not accepted.
    const old = await call('POST', '/v1/programme/enrol', {
      key: ada,
      body: { accept_terms_version: '0' },
    });
    expect(old.status).toBe(409);

    const res = await call('POST', '/v1/programme/enrol', {
      key: ada,
      body: { accept_terms_version: '1' },
    });
    expect(res.status).toBe(200);
    expect(res.body.enrolment).toMatchObject({
      provider: 'Example Assurance Ltd',
      termsVersion: '1',
      capMinor: CAP,
      usedMinor: 0,
      remainingMinor: CAP,
    });
    const [enrolled] = await events('programme.enrolled');
    expect(enrolled!.payload).toMatchObject({
      provider: 'Example Assurance Ltd',
      terms_version: '1',
      terms_url: TERMS,
      cap_minor: CAP,
      currency: 'USD',
    });
    // Twice is refused.
    const again = await call('POST', '/v1/programme/enrol', {
      key: ada,
      body: { accept_terms_version: '1' },
    });
    expect(again.status).toBe(409);
  });

  let first = '';
  it('reads the record against a claim, and lets a failing check through to the provider', async () => {
    // A decision made before joining: the record says so.
    const early = await incident(before, 30_000);
    const res = await asAdmin('POST', '/v1/programme/claims', {
      incident_id: early,
      amount_minor: 30_000,
    });
    expect(res.status).toBe(201);
    const ok = Object.fromEntries(
      res.body.checks.map((c: { key: string; ok: boolean }) => [c.key, c.ok]),
    );
    expect(ok).toEqual({
      on_the_record: true,
      after_joining: false,
      amount_recorded: true,
      within_cap: true,
      certified_now: true,
    });
    // The same incident is not claimed twice.
    const dup = await asAdmin('POST', '/v1/programme/claims', {
      incident_id: early,
      amount_minor: 1_000,
    });
    expect(dup.status).toBe(409);
    // Withdrawn, it leaves the queue's waiting claims.
    const gone = await asAdmin(
      'POST',
      `/v1/programme/claims/${res.body.id}/withdraw`,
      {},
    );
    expect(gone.body.claims[0].status).toBe('withdrawn');

    // A decision made after joining, claimed for more than was recorded.
    const later = await incident(await decide(), 60_000);
    const claim = await asAdmin('POST', '/v1/programme/claims', {
      incident_id: later,
      amount_minor: 70_000,
    });
    first = claim.body.id;
    const checks = Object.fromEntries(
      claim.body.checks.map((c: { key: string; ok: boolean }) => [c.key, c.ok]),
    );
    expect(checks.after_joining).toBe(true);
    expect(checks.amount_recorded).toBe(false);
    const [submitted] = (await events('programme.claim_submitted')).slice(-1);
    expect(submitted!.payload).toMatchObject({ claim_id: first, amount_minor: 70_000 });
  });

  it('gives the operator the queue, and only the operator', async () => {
    expect((await asAdmin('GET', '/v1/operator/programme/claims')).status).toBe(401);
    const res = await asOperator('GET', '/v1/operator/programme/claims');
    expect(res.status).toBe(200);
    expect(res.body.claims).toHaveLength(2);
    expect(res.body.claims[0]).toMatchObject({
      id: first,
      tenantId: h.tenantId,
      organisation: 'API test',
      status: 'submitted',
      capMinor: CAP,
    });
  });

  it('records the decision, never more than was claimed', async () => {
    const path = `/v1/operator/programme/claims/${h.tenantId}/${first}/decide`;
    const over = await asOperator('POST', path, {
      decision: 'approve',
      approved_minor: 70_001,
      reason: 'As claimed.',
      actor: 'Operator',
    });
    expect(over.status).toBe(409);
    const res = await asOperator('POST', path, {
      decision: 'approve',
      approved_minor: 60_000,
      reason: 'What the incident records.',
      actor: 'Operator',
    });
    expect(res.body).toMatchObject({ status: 'approved', decidedMinor: 60_000 });
    // Decided once.
    expect(
      (await asOperator('POST', path, { decision: 'decline', reason: 'No.', actor: 'O' }))
        .status,
    ).toBe(409);
    const [decided] = await events('programme.claim_decided');
    expect(decided!.payload).toMatchObject({
      decision: 'approve',
      approved_minor: 60_000,
    });
    // The provider's words stay off the record.
    expect(JSON.stringify(decided!.payload)).not.toContain('records');
    const status = await asAdmin('GET', '/v1/programme');
    expect(status.body.enrolment).toMatchObject({
      usedMinor: 60_000,
      remainingMinor: 40_000,
    });
  });

  it('never approves past the yearly cap', async () => {
    const second = await incident(await decide(), 50_000);
    const claim = await asAdmin('POST', '/v1/programme/claims', {
      incident_id: second,
      amount_minor: 50_000,
    });
    // The record already says it does not fit.
    expect(
      claim.body.checks.find((c: { key: string }) => c.key === 'within_cap').ok,
    ).toBe(false);
    const path = `/v1/operator/programme/claims/${h.tenantId}/${claim.body.id}/decide`;
    const over = await asOperator('POST', path, {
      decision: 'approve',
      approved_minor: 40_001,
      reason: 'Most of it.',
      actor: 'Operator',
    });
    expect(over.status).toBe(409);
    expect(over.body.message).toContain('40000');
    const fits = await asOperator('POST', path, {
      decision: 'approve',
      approved_minor: 40_000,
      reason: 'What is left.',
      actor: 'Operator',
    });
    expect(fits.body.status).toBe('approved');
    expect((await asAdmin('GET', '/v1/programme')).body.enrolment.remainingMinor).toBe(0);
  });

  it('marks an approved claim as paid, and moves no money', async () => {
    const res = await asOperator(
      'POST',
      `/v1/operator/programme/claims/${h.tenantId}/${first}/paid`,
      { actor: 'Operator' },
    );
    expect(res.body).toMatchObject({ status: 'paid' });
    const [paid] = await events('programme.claim_paid');
    expect(paid!.payload).toMatchObject({ claim_id: first, paid_minor: 60_000 });
    // Paid still counts against the cap.
    expect((await asAdmin('GET', '/v1/programme')).body.enrolment.usedMinor).toBe(
      100_000,
    );
  });

  it('lets the organisation leave, keeping its claims', async () => {
    const res = await asAdmin('POST', '/v1/programme/leave', {});
    expect(res.body.enrolment).toBeNull();
    expect(res.body.claims).toHaveLength(3);
    expect(await events('programme.left')).toHaveLength(1);
  });
});
