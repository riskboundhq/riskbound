import { sql } from 'drizzle-orm';
import { tenants } from '../src/db/schema';
import { rowsOf } from '../src/db/rows';
import { runWithTenant } from '../src/db/tenant-scope';
import { API_KEYS, type ApiKeysService } from '../src/modules/auth/api-keys.service';
import { httpCall, REFUND, useApi } from './api-harness';

// What a failure cost, and the pooled benchmark (docs/adr/0043).

const OPERATOR_KEY = 'operator-key-for-tests-0123456789abcdef';
const h = useApi({
  edition: () => null,
  env: { WAITLIST: true, RISKBOUND_OPERATOR_KEY: OPERATOR_KEY },
});

type Method = 'GET' | 'POST' | 'PUT';
const asAdmin = (method: Method, path: string, body?: unknown) =>
  httpCall(h.baseUrl, method, path, { key: h.adminKey, body });
const decide = (amount: number) =>
  httpCall(h.baseUrl, 'POST', '/v1/decisions', {
    key: h.agentKey,
    body: { agent: 'support-bot', tool: 'refund', params: REFUND(amount) },
  });
const events = async (type: string) =>
  rowsOf<{ payload: Record<string, unknown>; decision_id: string | null }>(
    await h.db.execute(
      sql`select payload, decision_id from events where type = ${type} order by seq`,
    ),
  );

describe('recording a loss', () => {
  it('ties it to the decision, and takes the agent, tool and currency from there', async () => {
    const allowed = await decide(8000);
    const res = await asAdmin('POST', '/v1/losses', {
      decision_id: allowed.body.id,
      kind: 'wrong_recipient',
      amount_minor: 8000,
      note: 'Refunded the wrong order for jo@example.com',
      actor: 'Fin Ance',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      decisionId: allowed.body.id,
      decisionOutcome: 'allow',
      agent: 'support-bot',
      tool: 'refund',
      kind: 'wrong_recipient',
      amountMinor: 8000,
      recoveredMinor: 0,
      netMinor: 8000,
      currency: 'USD',
      status: 'open',
      recordedBy: 'Fin Ance',
    });
    // It is on the record, tied to the decision. The note is not.
    const [event] = (await events('loss.recorded')).slice(-1);
    expect(event!.decision_id).toBe(allowed.body.id);
    expect(event!.payload).toMatchObject({
      loss_id: res.body.id,
      kind: 'wrong_recipient',
      amount_minor: 8000,
      decision_outcome: 'allow',
      actor: 'Fin Ance',
    });
    expect(JSON.stringify(event!.payload)).not.toContain('jo@example.com');
    // Nor in the feed, which also leaves the amount out.
    const feed = await asAdmin('GET', '/v1/feed?category=loss');
    expect(feed.body.items[0]).toMatchObject({
      type: 'loss.recorded',
      severity: 'medium',
      summary: 'A loss was recorded for support-bot by Fin Ance',
    });
    expect(JSON.stringify(feed.body)).not.toContain('8000');
  });

  it('takes a loss from an action that never went through Riskbound, and says so', async () => {
    const res = await asAdmin('POST', '/v1/losses', {
      agent: 'support-bot',
      tool: 'refund',
      kind: 'unauthorised',
      amount_minor: 30_000,
      recovered_minor: 10_000,
      currency: 'usd',
      occurred_at: new Date(Date.now() - 86_400_000).toISOString(),
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      decisionId: null,
      decisionOutcome: null,
      netMinor: 20_000,
      currency: 'USD',
    });
  });

  it('refuses what does not add up', async () => {
    const base = {
      agent: 'support-bot',
      kind: 'other',
      amount_minor: 100,
      currency: 'USD',
    };
    const bad = async (body: unknown) =>
      (await asAdmin('POST', '/v1/losses', body)).status;
    expect(await bad({ ...base, agent: undefined })).toBe(400);
    expect(await bad({ ...base, recovered_minor: 200 })).toBe(400);
    expect(await bad({ ...base, kind: 'bad luck' })).toBe(400);
    expect(await bad({ ...base, amount_minor: -1 })).toBe(400);
    expect(await bad({ ...base, currency: undefined })).toBe(400);
    expect(await bad({ ...base, agent: 'nobody' })).toBe(404);
    expect(
      await bad({
        ...base,
        occurred_at: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    ).toBe(400);
    expect(
      await bad({ ...base, decision_id: '11111111-1111-4111-8111-111111111111' }),
    ).toBe(404);
    const d = await decide(500);
    expect(await bad({ ...base, decision_id: d.body.id, currency: 'EUR' })).toBe(400);
    expect(await bad({ ...base, decision_id: d.body.id, agent: 'billing-bot' })).toBe(
      400,
    );
    // Not for an agent key.
    expect(
      (await httpCall(h.baseUrl, 'POST', '/v1/losses', { key: h.agentKey, body: base }))
        .status,
    ).toBe(403);
  });
});

describe('a loss over time', () => {
  it('is updated as money comes back, then closed, and each change is on the record', async () => {
    const made = await asAdmin('POST', '/v1/losses', {
      agent: 'support-bot',
      kind: 'duplicate',
      amount_minor: 5000,
      currency: 'USD',
    });
    const id = made.body.id as string;
    const back = await asAdmin('POST', `/v1/losses/${id}`, {
      recovered_minor: 5000,
      status: 'closed',
      actor: 'Fin Ance',
    });
    expect(back.body).toMatchObject({
      recoveredMinor: 5000,
      netMinor: 0,
      status: 'closed',
    });
    const [event] = (await events('loss.updated')).slice(-1);
    expect(event!.payload).toMatchObject({
      loss_id: id,
      recovered_minor: 5000,
      status: 'closed',
      was: { recovered_minor: 0, status: 'open' },
    });
    // Closed is final until it is opened again.
    expect(
      (await asAdmin('POST', `/v1/losses/${id}`, { recovered_minor: 0 })).status,
    ).toBe(409);
    expect(
      (await asAdmin('POST', `/v1/losses/${id}`, { recovered_minor: 9000 })).status,
    ).toBe(409);
    const open = await asAdmin('POST', `/v1/losses/${id}`, {
      status: 'open',
      recovered_minor: 4000,
    });
    expect(open.body).toMatchObject({ status: 'open', netMinor: 1000 });
    expect(
      (await asAdmin('POST', `/v1/losses/${id}`, { recovered_minor: 9000 })).status,
    ).toBe(400);
    // A note alone changes the note and writes no event.
    const before = (await events('loss.updated')).length;
    const noted = await asAdmin('POST', `/v1/losses/${id}`, { note: 'Bank is looking' });
    expect(noted.body.note).toBe('Bank is looking');
    expect((await events('loss.updated')).length).toBe(before);
    expect((await asAdmin('POST', `/v1/losses/${id}`, {})).status).toBe(400);
  });

  it('adds up beside the money moved, for each agent and currency', async () => {
    const res = await asAdmin('GET', '/v1/losses/figures?window_days=30');
    expect(res.status).toBe(200);
    const [usd] = res.body.figures;
    expect(usd).toMatchObject({ agent: 'support-bot', currency: 'USD', notChecked: 2 });
    expect(usd.losses).toBe(3);
    expect(usd.grossMinor).toBe(8000 + 30_000 + 5000);
    expect(usd.netMinor).toBe(8000 + 20_000 + 1000);
    // Two refunds ran: 80.00 and 5.00.
    expect(usd.movedMinor).toBe(8500);
    expect(usd.ranActions).toBe(2);
    expect(usd.lossRateBps).toBeCloseTo((29_000 * 10_000) / 8500, 0);
    expect(usd.byKind[0]).toMatchObject({ kind: 'unauthorised', netMinor: 20_000 });

    const list = await asAdmin('GET', '/v1/losses?status=open');
    expect(list.body.losses.map((l: { kind: string }) => l.kind).sort()).toEqual([
      'duplicate',
      'unauthorised',
      'wrong_recipient',
    ]);
    // The whole record still checks out.
    expect((await asAdmin('GET', '/v1/events/verify')).body.ok).toBe(true);
  });
});

describe('the benchmark', () => {
  // An organisation with `total` decisions, of which `blocked` were blocked.
  async function organisation(
    name: string,
    total: number,
    blocked: number,
    optIn: boolean,
  ) {
    const [tenant] = await h.db
      .insert(tenants)
      .values({ name, benchmarkOptIn: optIn })
      .returning();
    await h.db.execute(sql`
      insert into decisions (tenant_id, agent_key, tool, params, outcome, status, reasons,
                             amount_minor, currency)
      select ${tenant!.id}, 'bot', 'refund', '{}'::jsonb,
        case when n <= ${blocked} then 'block' else 'allow' end,
        case when n <= ${blocked} then 'blocked' else 'executed' end,
        '[]'::jsonb, 1000, 'USD'
      from generate_series(1, ${total}) as n`);
    const key = await runWithTenant(tenant!.id, () =>
      h.app.get<ApiKeysService>(API_KEYS).create(tenant!.id, 'admin', 'admin'),
    );
    return { id: tenant!.id, key: key.key };
  }
  const read = (key: string) =>
    httpCall(h.baseUrl, 'GET', '/v1/benchmark?window_days=30', { key });

  it('is only for an organisation that is counted in it', async () => {
    const res = await asAdmin('GET', '/v1/benchmark');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('not_opted_in');
    expect((await asAdmin('GET', '/v1/benchmark/opt-in')).body).toEqual({ on: false });
    const on = await asAdmin('PUT', '/v1/benchmark/opt-in', {
      on: true,
      actor: 'Fin Ance',
    });
    expect(on.body).toEqual({ on: true });
    const [event] = (await events('tenant.benchmark_opt_in_changed')).slice(-1);
    expect(event!.payload).toEqual({ on: true, actor: 'Fin Ance' });
  });

  it('says nothing while fewer than five organisations are in it', async () => {
    const orgs = [];
    for (const [i, blocked] of [10, 20, 30].entries()) {
      orgs.push(await organisation(`Pooled ${i}`, 200, blocked, true));
    }
    // Too few decisions to count, and one that did not opt in.
    await organisation('Small', 50, 50, true);
    await organisation('Private', 200, 200, false);
    const res = await read(orgs[0]!.key);
    expect(res.status).toBe(200);
    expect(res.body.pooled).toEqual([]);
    expect(res.body.own).toMatchObject({
      decisions: 200,
      enough: true,
      blocked_share: 0.05,
    });
    expect(res.body.minOrganisations).toBe(5);
  });

  it('gives the middle and the quartiles once five are in it, and never one organisation', async () => {
    const fourth = await organisation('Pooled 3', 200, 40, true);
    await organisation('Pooled 4', 200, 50, true);
    const res = await read(fourth.key);
    const blocked = res.body.pooled.find(
      (m: { metric: string }) => m.metric === 'blocked_share',
    );
    // Five organisations: 5%, 10%, 15%, 20% and 25% blocked. The one that
    // did not opt in (100%) and the small one are not in it.
    expect(blocked).toMatchObject({ organisations: 5 });
    expect(blocked.median).toBeCloseTo(0.15, 5);
    expect(blocked.p25).toBeCloseTo(0.1, 5);
    expect(blocked.p75).toBeCloseTo(0.2, 5);
    expect(res.body.own.blocked_share).toBeCloseTo(0.2, 5);
    // Nothing in the answer names or counts one organisation.
    const text = JSON.stringify(res.body.pooled);
    expect(text).not.toContain('Pooled');
    expect(Object.keys(blocked).sort()).toEqual([
      'median',
      'metric',
      'organisations',
      'p25',
      'p75',
    ]);
    const metrics = res.body.pooled.map((m: { metric: string }) => m.metric).sort();
    expect(metrics).toContain('loss_rate_bps');
    expect(metrics).toContain('held_share');
  });

  it('is given to the operator to publish, with the same floor', async () => {
    const path = '/v1/operator/benchmark?window_days=30';
    expect((await httpCall(h.baseUrl, 'GET', path)).status).toBe(401);
    expect((await httpCall(h.baseUrl, 'GET', path, { key: h.adminKey })).status).toBe(
      401,
    );
    const res = await httpCall(h.baseUrl, 'GET', path, { key: OPERATOR_KEY });
    expect(res.status).toBe(200);
    const blocked = res.body.pooled.find(
      (m: { metric: string }) => m.metric === 'blocked_share',
    );
    expect(blocked.organisations).toBe(5);
    expect(JSON.stringify(res.body)).not.toContain('Pooled');
  });
});
