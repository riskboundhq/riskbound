import { eq } from 'drizzle-orm';
import { decisions, events } from '../src/db/schema';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { PolicyReplayService } from '../src/modules/policy/replay';
import { REFUND_POLICY, setup, type Setup } from './helpers';

// Policy replay (docs/adr/0031): what a policy would have decided for the
// actions that were really asked for. It reads and never writes.

// The live policy with the approval line moved down from $100 to $50.
const TIGHTER = REFUND_POLICY.replace(
  'context.amount_minor <= 10000',
  'context.amount_minor <= 5000',
);

// Made up for the tests. Not a real credential.
const GITHUB_TOKEN = 'ghp_' + 'a'.repeat(36);

describe('policy replay', () => {
  let t: Setup;
  beforeEach(async () => {
    t = await setup();
  });

  const replay = (source: string, extra: Record<string, unknown> = {}) =>
    t.replay.replay(t.tenantId, { source, days: 7, ...extra });

  it('the live policy, replayed, changes nothing', async () => {
    await t.refund(4000);
    await t.refund(8000);
    await t.refund(48_000);
    await t.refund(90_000);
    const r = await replay(REFUND_POLICY);
    expect(r).toMatchObject({
      candidate: { kind: 'draft' },
      found: 4,
      replayed: 4,
      beforePolicy: 0,
      notReached: 0,
      unchanged: 4,
      changed: 0,
      errors: 0,
      transitions: [],
      rules: [],
      examples: [],
      capped: false,
    });
    expect(r.window.days).toBe(7);
  });

  it('a tighter draft shows which decisions would have gone to a person', async () => {
    await t.refund(4000);
    const eighty = await t.refund(8000);
    await t.refund(48_000);
    await t.refund(90_000);

    const r = await replay(TIGHTER);
    expect(r).toMatchObject({ replayed: 4, unchanged: 3, changed: 1 });
    expect(r.transitions).toEqual([{ from: 'allow', to: 'ask_human', count: 1 }]);
    expect(r.rules).toEqual([{ rule: 'refund-needs-approval', count: 1 }]);
    expect(r.examples).toEqual([
      {
        decisionId: eighty.id,
        at: expect.any(String),
        agent: 'support-bot',
        tool: 'refund',
        amountMinor: 8000,
        currency: 'USD',
        was: { outcome: 'allow', reasons: ['refund-small'], policyVersion: 1 },
        now: { outcome: 'ask_human', reasons: ['refund-needs-approval'] },
      },
    ]);
  });

  it('writes nothing: no decision, no event, no change to a decision', async () => {
    await t.refund(8000);
    const before = {
      decisions: await t.db.select().from(decisions),
      events: await t.db.select().from(events),
    };
    await replay(TIGHTER);
    expect(await t.db.select().from(decisions)).toEqual(before.decisions);
    expect(await t.db.select().from(events)).toEqual(before.events);
    expect((await t.evidence.verify(t.tenantId)).ok).toBe(true);
  });

  it('replays a stored version by number, and refuses one that does not exist', async () => {
    await t.refund(8000);
    const stored = await t.policies.create(t.tenantId, TIGHTER);
    const r = await t.replay.replay(t.tenantId, { version: stored.version, days: 7 });
    expect(r.candidate).toEqual({ kind: 'version', version: stored.version });
    expect(r.changed).toBe(1);
    await expect(t.replay.replay(t.tenantId, { version: 99, days: 7 })).rejects.toThrow(
      /not found/,
    );
  });

  it('refuses a draft that does not parse, before reading anything', async () => {
    await expect(replay('permit (principal, action')).rejects.toThrow();
  });

  it('leaves out what a limit or the kill switch decided', async () => {
    await t.refund(4000);
    await t.agents.setKillSwitch(t.tenantId, true, 'Ana');
    await t.refund(4000);
    await t.agents.setKillSwitch(t.tenantId, false, 'Ana');
    await t.decisions.decide(t.tenantId, {
      agent: 'nobody-registered',
      tool: 'refund',
      params: { amount_minor: 100 },
    });

    // A draft that would allow everything still cannot speak for those two.
    const r = await replay('permit (principal, action, resource);');
    expect(r).toMatchObject({ found: 3, replayed: 1, beforePolicy: 2, changed: 0 });
    expect(r.notes[0]).toMatch(/Limits, the kill switch and paused agents/);
  });

  it('a tool no rule names is replayed, and a draft that names it changes it', async () => {
    await t.decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'lookup_order',
      params: { order_id: 'ord_1' },
    });
    const r = await replay(
      REFUND_POLICY +
        '\n@id("lookup")\npermit (principal, action == Action::"act", resource == Tool::"lookup_order");',
    );
    expect(r.transitions).toEqual([{ from: 'block', to: 'allow', count: 1 }]);
  });

  it('gives the draft what the agent had spent that day, at that moment', async () => {
    await t.refund(4000);
    t.advance(60);
    await t.refund(4000);
    t.advance(60);
    const third = await t.refund(4000);

    // Blocks once the agent has spent $80 that day. Only the third had.
    const r = await replay(
      REFUND_POLICY +
        '\n@id("day-cap")\nforbid (principal, action, resource == Tool::"refund") when { context.spent_today_minor >= 8000 };',
    );
    expect(r.changed).toBe(1);
    expect(r.examples[0]).toMatchObject({
      decisionId: third.id,
      now: { outcome: 'block', reasons: ['day-cap'] },
    });
    expect(r.notes.join(' ')).toMatch(/spent that day/);
  });

  it('gives the draft what screening found then, from the record', async () => {
    // The secret is in text sent to be screened, not in the params, so
    // only the record shows it.
    const leaky = await t.decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 4000, currency: 'USD' },
      screen: { output: `here is ${GITHUB_TOKEN}` },
    });
    await t.refund(4000);

    const r = await replay(
      REFUND_POLICY +
        '\n@id("no-secrets")\nforbid (principal, action, resource) when { context.screening.secrets };',
    );
    expect(r).toMatchObject({ replayed: 2, changed: 1 });
    expect(r.examples[0]).toMatchObject({
      decisionId: leaky.id,
      now: { outcome: 'block', reasons: ['no-secrets'] },
    });
    expect(JSON.stringify(r)).not.toContain(GITHUB_TOKEN);
  });

  it('gives the draft what the behaviour model said then, from the record', async () => {
    for (let i = 0; i < 25; i++) {
      t.advance(120);
      await t.refund(1000 + i);
    }
    t.advance(120);
    const odd = await t.refund(9900);
    const [row] = await t.db.select().from(decisions).where(eq(decisions.id, odd.id));
    const score = row!.behaviour!.score as number;
    expect(score).toBeGreaterThan(0);

    const r = await replay(
      REFUND_POLICY +
        `\n@id("unusual")\nforbid (principal, action == Action::"act", resource) when { context.behaviour.score >= ${score} };`,
    );
    expect(r.examples.map((e) => e.decisionId)).toContain(odd.id);
    expect(r.examples.find((e) => e.decisionId === odd.id)!.now).toEqual({
      outcome: 'ask_human',
      reasons: ['refund-needs-approval'],
    });
  });

  it('counts a draft that reads a param the action did not send as an error and a block', async () => {
    await t.refund(4000);
    const r = await replay(
      '@id("needs-region")\npermit (principal, action == Action::"act", resource == Tool::"refund") when { context.region == "EU" };',
    );
    expect(r).toMatchObject({ replayed: 1, changed: 1, errors: 1 });
    expect(r.examples[0]!.now).toEqual({ outcome: 'block', reasons: ['policy_error'] });
  });

  it('knows whether the caller could do a dry run, and says so when it cannot know', async () => {
    const withHandler = await t.decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 4000, currency: 'USD' },
      dryRunSupported: true,
    });
    const without = await t.refund(4000);
    const draft =
      '@id("dry")\npermit (principal, action == Action::"dry_run", resource == Tool::"refund");';

    const r = await replay(draft);
    const now = (id: string) => r.examples.find((e) => e.decisionId === id)!.now.outcome;
    expect(now(withHandler.id)).toBe('dry_run');
    expect(now(without.id)).toBe('block');
    expect(r.notes.join(' ')).not.toMatch(/before Riskbound recorded/);

    // A decision from before the column existed.
    await t.db
      .update(decisions)
      .set({ dryRunSupported: null })
      .where(eq(decisions.id, withHandler.id));
    const older = await replay(draft);
    expect(older.examples.find((e) => e.decisionId === withHandler.id)!.now.outcome).toBe(
      'block',
    );
    expect(older.notes.join(' ')).toMatch(/1 of these decisions were made before/);
  });

  it('filters by agent, tool and days', async () => {
    await t.agents.register(t.tenantId, { key: 'billing-bot', name: 'Billing bot' });
    await t.refund(8000);
    t.advance(3 * 86_400);
    await t.decisions.decide(t.tenantId, {
      agent: 'billing-bot',
      tool: 'refund',
      params: { amount_minor: 8000, currency: 'USD' },
    });
    expect((await replay(TIGHTER)).changed).toBe(2);
    expect((await replay(TIGHTER, { agent: 'billing-bot' })).changed).toBe(1);
    expect((await replay(TIGHTER, { tool: 'send_email' })).found).toBe(0);
    expect((await replay(TIGHTER, { days: 1 })).changed).toBe(1);
  });

  it('stops when it runs out of time, newest first, and says how many are left', async () => {
    for (let i = 0; i < 6; i++) {
      t.advance(60);
      await t.refund(8000);
    }
    const hurried = new PolicyReplayService(
      t.appDb,
      t.policies,
      new InMemoryRateLimiter(t.clock),
      t.clock,
      0,
    );
    const r = await hurried.replay(t.tenantId, { source: TIGHTER, days: 7 });
    expect(r.found).toBe(6);
    expect(r.replayed).toBeLessThan(6);
    expect(r.notReached).toBe(6 - r.replayed);
    expect(r.notes.join(' ')).toMatch(/ran out of time/);
  });

  it('reads only the newest decisions past its cap, and says so', async () => {
    for (let i = 0; i < 4; i++) {
      t.advance(60);
      await t.refund(i === 0 ? 8000 : 4000);
    }
    const small = new PolicyReplayService(
      t.appDb,
      t.policies,
      new InMemoryRateLimiter(t.clock),
      t.clock,
      4000,
      3,
    );
    const r = await small.replay(t.tenantId, { source: TIGHTER, days: 7 });
    // The oldest, the only one the draft would change, was not read.
    expect(r).toMatchObject({ found: 3, capped: true, replayed: 3, changed: 0 });
    expect(r.notes.join(' ')).toMatch(/Only the newest 3/);
  });

  it('refuses more than six replays a minute for one organisation', async () => {
    for (let i = 0; i < 6; i++) await replay(REFUND_POLICY);
    await expect(replay(REFUND_POLICY)).rejects.toMatchObject({ status: 429 });
    t.advance(61);
    await expect(replay(REFUND_POLICY)).resolves.toBeDefined();
  });

  it('refuses a second replay while one is running', async () => {
    await t.refund(4000);
    const first = replay(REFUND_POLICY);
    await expect(replay(REFUND_POLICY)).rejects.toMatchObject({ status: 409 });
    await first;
  });
});
