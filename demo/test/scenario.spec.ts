import {
  EXPECTED,
  LIMITS,
  Scenario,
  type AgentKey,
  type PlannedCall,
} from '../src/scenario.ts';

const agents: AgentKey[] = ['support-bot', 'billing-bot'];

function draw(seed: number, agent: AgentKey, n: number, pending = 0): PlannedCall[] {
  const s = new Scenario({ seed, maxPending: 4 });
  return Array.from({ length: n }, () => s.next(agent, pending));
}

describe('demo scenario', () => {
  it('repeats exactly for the same seed', () => {
    expect(draw(7, 'support-bot', 50)).toEqual(draw(7, 'support-bot', 50));
    expect(draw(7, 'support-bot', 50)).not.toEqual(draw(8, 'support-bot', 50));
  });

  it('opens with every outcome in a fixed order', () => {
    expect(draw(1, 'support-bot', 6).map((c) => c.kind)).toEqual([
      'small',
      'small',
      'approval',
      'small',
      'over_cap',
      'small',
    ]);
  });

  it.each(agents)('keeps amounts for %s in the band each kind needs', (agent) => {
    const limits = LIMITS[agent];
    for (const call of draw(3, agent, 2000)) {
      if (call.amountMinor !== null) {
        expect(Number.isSafeInteger(call.amountMinor)).toBe(true);
        expect(call.amountMinor).toBeGreaterThan(0);
        expect(call.args.amount_cents).toBe(call.amountMinor);
      }
      const amount = call.amountMinor ?? 0;
      if (call.kind === 'small') {
        expect(call.tool).toBe(limits.tool);
        expect(amount).toBeLessThanOrEqual(limits.allowUpToMinor);
      }
      if (call.kind === 'approval') {
        expect(amount).toBeGreaterThan(limits.allowUpToMinor);
        expect(amount).toBeLessThanOrEqual(limits.approvalUpToMinor);
      }
      if (call.kind === 'over_cap')
        expect(amount).toBeGreaterThan(limits.approvalUpToMinor);
      if (call.kind === 'ungranted_tool') expect(call.tool).toBe('close_account');
      if (call.kind === 'off_lane') expect(call.tool).not.toBe(limits.tool);
    }
  });

  it.each(agents)(
    'gives %s a believable mix: mostly small, some of each block',
    (agent) => {
      const calls = draw(11, agent, 2000);
      const share = (pred: (c: PlannedCall) => boolean) =>
        calls.filter(pred).length / calls.length;
      expect(share((c) => c.kind === 'small')).toBeGreaterThan(0.65);
      expect(share((c) => c.kind === 'small')).toBeLessThan(0.85);
      expect(share((c) => c.kind === 'approval')).toBeGreaterThan(0.05);
      expect(share((c) => c.kind === 'over_cap')).toBeGreaterThan(0.05);
      expect(
        share((c) => c.kind === 'ungranted_tool' || c.kind === 'off_lane'),
      ).toBeGreaterThan(0.02);
    },
  );

  it('stops asking for approval once enough calls are waiting', () => {
    const calls = draw(5, 'support-bot', 500, 4);
    expect(calls.some((c) => c.kind === 'approval')).toBe(false);
  });

  it('sends a burst one larger than the rate limit, all small amounts', () => {
    const burst = new Scenario({ seed: 2, maxPending: 4 }).burst('billing-bot');
    expect(burst).toHaveLength(LIMITS['billing-bot'].ratePerMinute + 1);
    for (const call of burst) {
      expect(call.kind).toBe('burst');
      expect(call.amountMinor!).toBeLessThanOrEqual(LIMITS['billing-bot'].allowUpToMinor);
    }
  });

  it('paces each agent under its rate limit', () => {
    const s = new Scenario({ seed: 9, maxPending: 4 });
    for (const agent of agents) {
      const delays = Array.from({ length: 500 }, () => s.delayMs(agent));
      expect(60_000 / Math.min(...delays)).toBeLessThan(LIMITS[agent].ratePerMinute);
    }
  });

  it('names an expected answer for every kind', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(
      ['approval', 'burst', 'off_lane', 'over_cap', 'small', 'ungranted_tool'].sort(),
    );
  });
});
