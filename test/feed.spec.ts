import { sql } from 'drizzle-orm';
import { rowsOf } from '../src/db/rows';
import { httpCall, REFUND, useApi } from './api-harness';

// A feed for security tools (docs/adr/0042): the record, in order, as flat
// items, with nothing an action carried.

const h = useApi({ edition: () => null });

type Item = {
  seq: number;
  type: string;
  category: string;
  severity: string;
  summary: string;
  actor: string | null;
  agent: string | null;
  tool: string | null;
  outcome: string | null;
  decisionId: string | null;
  detail: Record<string, unknown>;
};

const asAdmin = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) =>
  httpCall(h.baseUrl, method, path, { key: h.adminKey, body });
const feed = (query = '', key = h.adminKey) =>
  httpCall(h.baseUrl, 'GET', `/v1/feed${query}`, { key });
const decide = (amount: number, extra: Record<string, unknown> = {}) =>
  httpCall(h.baseUrl, 'POST', '/v1/decisions', {
    key: h.agentKey,
    body: {
      agent: 'support-bot',
      tool: 'refund',
      params: { ...REFUND(amount), ...extra },
    },
  });

let feedKey = '';

describe('a feed key', () => {
  it('is made by an admin, reads the feed, and can do nothing else', async () => {
    const made = await asAdmin('POST', '/v1/keys', { name: 'siem', role: 'feed' });
    expect(made.status).toBe(201);
    expect(made.body.key.startsWith('rb_feed_')).toBe(true);
    feedKey = made.body.key;

    expect((await feed('', feedKey)).status).toBe(200);
    // Not a decision, not a read of anything else, not a route with no
    // roles named, and not the admin routes.
    for (const [method, path, body] of [
      [
        'POST',
        '/v1/decisions',
        { agent: 'support-bot', tool: 'refund', params: REFUND(100) },
      ],
      ['GET', '/v1/auth/key', undefined],
      ['GET', '/v1/agents', undefined],
      ['GET', '/v1/events/export', undefined],
      ['POST', '/v1/keys', { name: 'more', role: 'admin' }],
      ['POST', '/v1/passports', { agent: 'support-bot', audience: 'https://x.example' }],
      [
        'POST',
        '/v1/results/check',
        { agent: 'support-bot', tool: 't', text: { a: 'b' } },
      ],
      ['PUT', '/v1/people/rule', { on: false }],
    ] as const) {
      const res = await httpCall(h.baseUrl, method, path, { key: feedKey, body });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    // An agent key cannot read the feed.
    expect((await feed('', h.agentKey)).status).toBe(403);
    expect((await httpCall(h.baseUrl, 'GET', '/v1/feed')).status).toBe(401);
  });
});

describe('the feed', () => {
  it('gives the record in order, and never what an action carried', async () => {
    const start = (await feed()).body.latest as number;
    const allowed = await decide(4000, { customer_email: 'jo@example.com', note: 'vip' });
    const blocked = await decide(90_000, { card: '4111 1111 1111 1111' });
    expect(allowed.body.outcome).toBe('allow');
    expect(blocked.body.outcome).toBe('block');

    const res = await feed(`?after=${start}`, feedKey);
    expect(res.status).toBe(200);
    const items = res.body.items as Item[];
    const made = items.filter((i) => i.type === 'decision.made');
    expect(made).toHaveLength(2);
    expect(made.map((i) => i.seq)).toEqual(
      [...made.map((i) => i.seq)].sort((a, b) => a - b),
    );
    expect(made[0]).toMatchObject({
      category: 'decision',
      severity: 'info',
      agent: 'support-bot',
      tool: 'refund',
      outcome: 'allow',
      decisionId: allowed.body.id,
    });
    expect(made[0]!.summary).toBe('allow: support-bot asked for refund (refund-small)');
    expect(made[1]).toMatchObject({ severity: 'medium', outcome: 'block' });
    expect(made[1]!.detail).toMatchObject({
      reasons: ['refund-hard-cap'],
      policy_version: 1,
      key_bound: false,
    });
    // What screening found is there as codes. The card is not.
    expect(made[1]!.detail.findings).toEqual([expect.stringMatching(/^pii_card@/)]);
    const all = JSON.stringify(res.body);
    // It names the field a finding was in, and never what the field held.
    expect(made[1]!.detail.findings).toEqual(['pii_card@params.cardx1']);
    for (const secret of ['4111', 'jo@example.com', 'vip', 'ord_1', '90000']) {
      expect(all, secret).not.toContain(secret);
    }
    expect(res.body.next).toBe(items[items.length - 1]!.seq);
    expect(res.body.latest).toBeGreaterThanOrEqual(res.body.next);
  });

  it('is read a page at a time from where the reader stopped, with no gap and no repeat', async () => {
    const all = (await feed('?limit=1000')).body.items as Item[];
    expect(all.length).toBeGreaterThanOrEqual(4);
    const seen: number[] = [];
    let after = 0;
    for (;;) {
      const page = await feed(`?after=${after}&limit=2`);
      seen.push(...(page.body.items as Item[]).map((i) => i.seq));
      after = page.body.next;
      if (!page.body.more) break;
    }
    expect(seen).toEqual(all.map((i) => i.seq));
    // Nothing new: the same place, and no items.
    const idle = await feed(`?after=${after}`);
    expect(idle.body).toMatchObject({ items: [], next: after, more: false });
    expect((await feed('?limit=5000')).status).toBe(400);
    expect((await feed('?after=-1')).status).toBe(400);
  });

  it('can be cut down to categories, and moves past what it left out', async () => {
    const before = (await feed()).body.latest as number;
    await asAdmin('POST', '/v1/keys', { name: 'extra', role: 'agent' });
    await decide(100);
    const access = await feed(`?after=${before}&category=access`);
    const items = access.body.items as Item[];
    expect(items.map((i) => i.type)).toEqual(['api_key.created']);
    expect(items[0]).toMatchObject({ category: 'access', severity: 'low' });
    expect(items[0]!.detail).toMatchObject({ name: 'extra', role: 'agent' });
    // The next read starts after the decision that was left out.
    expect(access.body.next).toBeGreaterThan(items[0]!.seq);
    expect((await feed(`?after=${access.body.next}`)).body.items).toEqual([]);
  });

  it('holds an alert when it opens and when it is resolved', async () => {
    const before = (await feed()).body.latest as number;
    // Enough blocked actions to raise one alert.
    for (let i = 0; i < 6; i += 1) await decide(90_000);
    let raised: Item | undefined;
    await vi.waitFor(async () => {
      const items = (await feed(`?after=${before}&category=alert`)).body.items as Item[];
      raised = items.find((i) => i.type === 'alert.raised');
      expect(raised).toBeDefined();
    });
    expect(raised).toMatchObject({ category: 'alert', agent: 'support-bot' });
    expect(raised!.summary).toMatch(/Blocked \d+ times/);
    const alertId = raised!.detail.alert_id as string;
    await asAdmin('POST', `/v1/alerts/${alertId}/resolve`, { actor: 'Sam Security' });
    const after = (await feed(`?after=${before}&category=alert`)).body.items as Item[];
    const resolved = after.find((i) => i.type === 'alert.resolved');
    expect(resolved).toMatchObject({ actor: 'Sam Security' });
    expect(resolved!.detail.alert_id).toBe(alertId);
    // Both are in the signed record, and it still checks out.
    expect((await asAdmin('GET', '/v1/events/verify')).body.ok).toBe(true);
    const [row] = rowsOf<{ n: number }>(
      await h.db.execute(
        sql`select count(*)::int as n from events where type like 'alert.%'`,
      ),
    );
    expect(row!.n).toBe(2);
  });

  it('marks the kill switch as loud', async () => {
    const before = (await feed()).body.latest as number;
    await asAdmin('POST', '/v1/kill-switch', {
      on: true,
      reason: 'drill',
      actor: 'Sam Security',
    });
    await asAdmin('POST', '/v1/kill-switch', { on: false, actor: 'Sam Security' });
    const items = (
      (await feed(`?after=${before}&category=config`)).body.items as Item[]
    ).filter((i) => i.type === 'tenant.kill_switch_changed');
    expect(items.map((i) => i.severity)).toEqual(['high', 'low']);
    expect(items[0]!.summary).toBe('The kill switch was turned on by Sam Security');
    expect(JSON.stringify(items)).not.toContain('drill');
  });
});
