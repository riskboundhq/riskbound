import { riskScores, tenants } from '../src/db/schema';
import { errorClass } from '../src/modules/watch/failure-grouper';
import { band, scoreAgent, type ScoreInputs } from '../src/modules/watch/risk-score';
import { setup } from './helpers';

type T = Awaited<ReturnType<typeof setup>>;

// Twelve small refunds (ten executed, one failed, one not reported), two
// large ones sent to a person (one approved and run, one rejected), and one
// over the hard cap. Five of the fifteen come through the gateway, made with
// a gateway key bound to the agent.
async function history(t: T) {
  const gateway = await t.gatewayCaller();
  const ask = (amount: number, via?: 'sdk' | 'gateway') =>
    t.decisions.decide(
      t.tenantId,
      {
        agent: 'support-bot',
        tool: 'refund',
        params: { amount_minor: amount, currency: 'USD' },
        via,
      },
      via === 'gateway' ? gateway.principal : undefined,
    );
  for (let i = 0; i < 12; i++) {
    const d = await ask(100, i < 5 ? 'gateway' : 'sdk');
    if (i < 10) await t.decisions.reportResult(t.tenantId, d.id, { status: 'executed' });
    if (i === 10) {
      await t.decisions.reportResult(t.tenantId, d.id, {
        status: 'failed',
        detail: `PaymentError: card 4242 declined for order ${i}`,
      });
    }
    t.advance(5);
  }
  const approved = await ask(48_000, 'sdk');
  await t.approvals.resolve(t.tenantId, approved.approval!.id, {
    approve: true,
    resolvedBy: 'dana',
  });
  await t.decisions.reportResult(t.tenantId, approved.id, { status: 'executed' });
  const rejected = await ask(49_000, 'sdk');
  await t.approvals.resolve(t.tenantId, rejected.approval!.id, {
    approve: false,
    resolvedBy: 'dana',
  });
  await ask(60_000, 'sdk');
}

describe('watch: inventory', () => {
  it('lists a registered agent before it has asked for anything', async () => {
    const t = await setup();
    const [agent] = await t.watch.inventory(t.tenantId);
    expect(agent).toMatchObject({
      key: 'support-bot',
      registered: true,
      status: 'active',
      requests: 0,
      tools: [],
      firstSeenAt: null,
    });
  });

  it('counts tools, outcomes, results, approvals, amounts and channel', async () => {
    const t = await setup();
    await history(t);
    const [agent] = await t.watch.inventory(t.tenantId);
    expect(agent!.requests).toBe(15);
    expect(agent!.outcomes).toEqual({ allow: 12, ask_human: 2, dry_run: 0, block: 1 });
    expect(agent!.results).toEqual({ executed: 11, failed: 1 });
    expect(agent!.approvals).toEqual({
      approved: 1,
      rejected: 1,
      expired: 0,
      pending: 0,
    });
    expect(agent!.via).toEqual({ sdk: 10, gateway: 5, direct: 0 });
    expect(agent!.tools).toHaveLength(1);
    expect(agent!.tools[0]!.amounts).toEqual([
      { currency: 'USD', maxMinor: 60_000, totalMinor: 158_200, count: 15 },
    ]);
  });

  it('includes agents that were never registered', async () => {
    const t = await setup();
    await t.decisions.decide(t.tenantId, { agent: 'ghost', tool: 'refund', params: {} });
    const ghost = (await t.watch.inventory(t.tenantId)).find((a) => a.key === 'ghost');
    expect(ghost).toMatchObject({
      registered: false,
      status: 'unregistered',
      requests: 1,
    });
    expect(ghost!.outcomes.block).toBe(1);
  });

  it('counts an approval past its time as expired, even before anyone reads it', async () => {
    const t = await setup();
    await t.refund(48_000);
    t.advance(901);
    const [agent] = await t.watch.inventory(t.tenantId);
    expect(agent!.approvals.expired).toBe(1);
    expect(agent!.statuses).toEqual({ expired: 1 });
  });

  it('never shows another tenant', async () => {
    const t = await setup();
    await history(t);
    const [other] = await t.db.insert(tenants).values({ name: 'Other' }).returning();
    expect(await t.watch.inventory(other!.id)).toEqual([]);
    expect((await t.watch.failures(other!.id, { windowDays: 30 })).groups).toEqual([]);
  });
});

describe('watch: risk score', () => {
  it('says there is not enough data instead of guessing', async () => {
    const t = await setup();
    await t.refund(100);
    const score = await t.watch.score(t.tenantId, 'support-bot', 30);
    expect(score.overall).toBeNull();
    expect(score.band).toBeNull();
    expect(score.enough).toBe(false);
    expect(score.missing).toEqual(['autonomy', 'robustness', 'track_record']);
    const reach = score.parts.find((p) => p.name === 'reach')!;
    expect(reach.enough).toBe(true);
    expect(reach.score).not.toBeNull();
    const autonomy = score.parts.find((p) => p.name === 'autonomy')!;
    expect(autonomy.score).toBeNull();
    expect(autonomy.why.join(' ')).toMatch(/Needs at least 10/);
  });

  it('scores every part and explains each one', async () => {
    const t = await setup();
    await history(t);
    const score = await t.watch.score(t.tenantId, 'support-bot', 30);
    const parts = Object.fromEntries(score.parts.map((p) => [p.name, p.score]));
    expect(parts).toEqual({
      reach: 48,
      autonomy: 86,
      robustness: 7,
      controls: 23,
      track_record: 8,
    });
    expect(score.overall).toBe(38);
    expect(score.band).toBe('medium');
    for (const part of score.parts) {
      expect(part.why.length).toBeGreaterThan(0);
      expect(Object.keys(part.inputs).length).toBeGreaterThan(0);
    }
    const controls = score.parts.find((p) => p.name === 'controls')!;
    expect(controls.inputs).toMatchObject({
      covered_tools: ['refund'],
      uncovered_tools: [],
      via_gateway: 5,
      stop_control_uses: 0,
    });
  });

  it('gives credit once a stop control has been used', async () => {
    const t = await setup();
    await history(t);
    await t.agents.setStatus(t.tenantId, 'support-bot', 'paused', 'ops');
    await t.agents.setStatus(t.tenantId, 'support-bot', 'active', 'ops');
    const score = await t.watch.score(t.tenantId, 'support-bot', 30);
    const controls = score.parts.find((p) => p.name === 'controls')!;
    expect(controls.inputs.stop_control_uses).toBe(2);
    expect(controls.score).toBe(13);
  });

  it('only looks inside the window', async () => {
    const t = await setup();
    await history(t);
    t.advance(31 * 24 * 60 * 60);
    const score = await t.watch.score(t.tenantId, 'support-bot', 30);
    expect(score.inputs.decisions).toBe(0);
    expect(score.missing).toHaveLength(5);
  });

  it('refuses an agent it has never seen', async () => {
    const t = await setup();
    await expect(t.watch.score(t.tenantId, 'nobody', 30)).rejects.toThrow(/not found/);
  });

  it('saves scores with their inputs and lists them newest first', async () => {
    const t = await setup();
    await history(t);
    const saved = await t.watch.saveScores(t.tenantId, 30);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ agent: 'support-bot', overall: 38, band: 'medium' });
    t.advance(60);
    await t.watch.saveScores(t.tenantId, 30);
    const list = await t.watch.savedScores(t.tenantId, 'support-bot', 10);
    expect(list).toHaveLength(2);
    expect(list[0]!.savedAt > list[1]!.savedAt).toBe(true);
    expect(list[0]!.detail).toMatchObject({ method: 'v1', overall: 38 });
    const rows = await t.db.select().from(riskScores);
    expect(rows.every((r) => r.tenantId === t.tenantId)).toBe(true);
  });
});

describe('watch: failure groups', () => {
  it('groups by rule, error class and tool', async () => {
    const t = await setup();
    await history(t);
    // Two more failures of the same kind, with different numbers, a minute
    // apart so "newest" has a single answer.
    for (const n of [7, 8]) {
      t.advance(60);
      const d = await t.refund(100);
      await t.decisions.reportResult(t.tenantId, d.id, {
        status: 'failed',
        detail: `PaymentError: card declined for order ${n}`,
      });
    }
    await t.refund(70_000);
    const report = await t.watch.failures(t.tenantId, { windowDays: 30 });
    expect(report.grouper).toBe('deterministic');
    expect(report.truncated).toBe(false);
    const byCause = Object.fromEntries(report.groups.map((g) => [g.cause, g.count]));
    expect(byCause).toEqual({
      'error:PaymentError': 3,
      'policy:refund-hard-cap': 2,
      'approval:rejected': 1,
    });
    // Biggest group first, with samples and the newest detail.
    expect(report.groups[0]!.cause).toBe('error:PaymentError');
    expect(report.groups[0]!.sampleDecisionIds).toHaveLength(3);
    expect(report.groups[0]!.sampleDetail).toMatch(/order 8/);
    expect(report.groups[0]!.agents).toEqual(['support-bot']);
  });

  it('counts lapsed approvals and stop-control blocks', async () => {
    const t = await setup();
    await t.refund(48_000);
    t.advance(901);
    await t.agents.setStatus(t.tenantId, 'support-bot', 'paused', 'ops');
    await t.refund(100);
    const report = await t.watch.failures(t.tenantId, { windowDays: 30 });
    const causes = report.groups.map((g) => g.cause).sort();
    expect(causes).toEqual(['approval:expired', 'control:agent_paused']);
  });

  it('filters by agent', async () => {
    const t = await setup();
    await history(t);
    await t.decisions.decide(t.tenantId, { agent: 'ghost', tool: 'refund', params: {} });
    const report = await t.watch.failures(t.tenantId, { windowDays: 30, agent: 'ghost' });
    expect(report.groups.map((g) => g.cause)).toEqual(['control:unknown_agent']);
  });
});

describe('watch: pure parts', () => {
  it('names errors so the same error lands in one group', () => {
    expect(errorClass('TypeError: x is undefined')).toBe('TypeError');
    expect(errorClass('ECONNRESET socket hang up')).toBe('ECONNRESET');
    expect(errorClass('Order 123 for "Ann" timed out after 30s')).toBe(
      errorClass('Order 9 for "Bo" timed out after 5s'),
    );
    expect(errorClass(null)).toBe('no detail');
  });

  it('bands scores', () => {
    expect(band(0)).toBe('low');
    expect(band(34)).toBe('medium');
    expect(band(67)).toBe('high');
  });

  it('counts a money-moving agent with no cap as full exposure', () => {
    const inputs: ScoreInputs = {
      agent: {
        key: 'a',
        registered: true,
        status: 'active',
        dailySpendCapMinor: null,
        ratePerMinute: null,
      },
      window: { start: '', end: '', days: 30 },
      decisions: 1,
      outcomes: { allow: 1, ask_human: 0, dry_run: 0, block: 0 },
      tools: ['pay'],
      amounts: { maxSingleMinor: 100, totalMinor: 100, currencies: ['USD'] },
      approvals: { approved: 0, rejected: 0, expired: 0, pending: 0 },
      results: { ran: 1, executed: 1, failed: 0 },
      blocks: { policy: 0, control: 0, error: 0 },
      via: { sdk: 1, gateway: 0, direct: 0 },
      policy: {
        activeVersion: null,
        coveredTools: [],
        uncoveredTools: ['pay'],
        anyToolRules: 0,
      },
      stopControlUses: 0,
    };
    const score = scoreAgent(inputs);
    const reach = score.parts.find((p) => p.name === 'reach')!;
    expect(reach.why.join(' ')).toMatch(/no daily cap: 50 of 50/);
    const controls = score.parts.find((p) => p.name === 'controls')!;
    expect(controls.score).toBe(100);
  });
});
