import {
  assess,
  buildProfile,
  toPolicyContext,
  unavailable,
  type PastAction,
} from '../src/modules/behaviour/profile';
import { suggest } from '../src/modules/behaviour/suggestions';

// The behaviour model (docs/adr/0021): what it learns from an agent's
// history, and what it says about a new action.

const day = (d: number, hour: number) => new Date(Date.UTC(2026, 10, d, hour, 0, 0));

// A support agent: refunds in USD, 2,000 to 20,000 cents, during working
// hours, plus the occasional email.
function history(n = 120): PastAction[] {
  const out: PastAction[] = [];
  for (let i = 0; i < n; i++) {
    const at = day(1 + (i % 25), 9 + (i % 8));
    if (i % 10 === 0) {
      out.push({
        tool: 'send_email',
        params: { to: `c${i}@example.com`, template: 'apology' },
        amountMinor: null,
        at,
      });
    } else {
      const amount = 2_000 + (i % 10) * 2_000;
      out.push({
        tool: 'refund',
        params: { order_id: `ord_${i}`, amount_minor: amount, currency: 'USD' },
        amountMinor: amount,
        at,
      });
    }
  }
  return out;
}

const usual = { lastHourCount: 2, at: day(26, 11) };
const refund = (amount: number, extra: Record<string, unknown> = {}) => ({
  ...usual,
  tool: 'refund',
  params: { order_id: 'ord_x', amount_minor: amount, currency: 'USD', ...extra },
  amountMinor: amount,
});

describe('learning a profile', () => {
  const p = buildProfile(history());

  it('counts tools and their share', () => {
    expect(p.learnedFrom).toBe(120);
    expect(p.tools.refund!.count).toBe(108);
    expect(p.tools.send_email!.share).toBeCloseTo(0.1);
  });

  it('keeps amount figures that really occurred', () => {
    // Refunds run 4,000 to 20,000 in steps of 2,000.
    expect(p.tools.refund!.amount).toEqual({
      n: 108,
      median: 12_000,
      p95: 20_000,
      max: 20_000,
    });
  });

  it('treats repeating short text as a category, and ids as not', () => {
    expect(p.tools.refund!.categories).toEqual({ currency: ['USD'] });
    // Twelve emails are too few to call "template" a category yet.
    expect(p.tools.send_email!.categories).toEqual({});
  });

  it('records the hours the agent acts in', () => {
    expect(p.hours.slice(9, 17).every((n) => n > 0)).toBe(true);
    expect(p.hours[3]).toBe(0);
  });
});

describe('assessing an action', () => {
  const p = buildProfile(history());

  it('says nothing before it has learned enough', () => {
    const a = assess(buildProfile(history(10)), refund(999_999));
    expect(a).toMatchObject({ learned: false, available: true, score: 0, signals: [] });
  });

  it('scores an ordinary action as low', () => {
    const a = assess(p, refund(8_000));
    expect(a).toMatchObject({ learned: true, score: 0, band: 'low', signals: [] });
  });

  it('flags a tool the agent has never used', () => {
    const a = assess(p, {
      ...usual,
      tool: 'grant_access',
      params: { role: 'admin' },
      amountMinor: null,
    });
    expect(a.signals.map((s) => s.code)).toEqual(['novel_tool']);
    expect(a.band).toBe('high');
  });

  it('flags an amount far above the usual, and only the strongest amount signal', () => {
    const a = assess(p, refund(2_000_000));
    expect(a.signals.map((s) => s.code)).toEqual(['amount_far_above_usual']);
    expect(a.signals[0]!.detail).toContain('100x');
  });

  it('flags a new field and a new value for a category', () => {
    const a = assess(p, refund(8_000, { currency: 'JPY', iban: 'X' }));
    expect(a.signals.map((s) => s.code).sort()).toEqual(['new_field', 'new_value']);
  });

  it('never flags a new order id as a new value', () => {
    const a = assess(p, refund(8_000, { order_id: 'ord_never_seen' }));
    expect(a.signals).toEqual([]);
  });

  it('flags an hour the agent rarely acts in', () => {
    const a = assess(p, { ...refund(8_000), at: day(26, 3) });
    expect(a.signals.map((s) => s.code)).toEqual(['unusual_hour']);
  });

  it('flags a burst', () => {
    const a = assess(p, { ...refund(8_000), lastHourCount: 400 });
    expect(a.signals.map((s) => s.code)).toEqual(['burst']);
  });

  it('caps the score at 100', () => {
    const a = assess(p, {
      tool: 'wire_transfer',
      params: { amount_minor: 1 },
      amountMinor: 1,
      at: day(26, 3),
      lastHourCount: 400,
    });
    expect(a.score).toBe(100);
    const b = assess(p, {
      ...refund(9_000_000, { currency: 'JPY', iban: 'X' }),
      at: day(26, 3),
      lastHourCount: 400,
    });
    expect(b.score).toBe(100);
  });
});

describe('the policy context', () => {
  it('always has the same keys, learned or not', () => {
    const p = buildProfile(history());
    const keys = (c: object) => Object.keys(c).sort();
    const learned = toPolicyContext(assess(p, refund(2_000_000)));
    expect(keys(learned)).toEqual(keys(toPolicyContext(unavailable())));
    expect(learned).toMatchObject({
      learned: true,
      available: true,
      band: 'high',
      amount_far_above_usual: true,
      novel_tool: false,
    });
  });

  it('adds nothing when the brain is unavailable', () => {
    expect(toPolicyContext(unavailable())).toMatchObject({
      available: false,
      learned: false,
      score: 0,
    });
  });
});

describe('suggestions from people', () => {
  const requests = (
    n: number,
    answer: 'approved' | 'rejected',
    amount = (i: number) => 10_000 + i * 100,
  ) =>
    Array.from({ length: n }, (_, i) => ({
      agent: 'support-bot',
      tool: 'refund',
      amountMinor: amount(i),
      answer,
    }));

  it('suggests allowing what a person always approves, up to the largest approved amount', () => {
    const [s] = suggest(requests(25, 'approved'));
    expect(s).toMatchObject({
      kind: 'allow_without_asking',
      amountMinor: 12_400,
      evidence: { approved: 25, rejected: 0 },
    });
    expect(s!.cedar).toContain(
      'permit (principal == Agent::"support-bot", action == Action::"act", resource == Tool::"refund")',
    );
    expect(s!.cedar).toContain('context.amount_minor <= 12400');
  });

  it('suggests nothing while the answers are mixed or few', () => {
    expect(suggest([...requests(25, 'approved'), ...requests(1, 'rejected')])).toEqual(
      [],
    );
    expect(suggest(requests(19, 'approved'))).toEqual([]);
  });

  it('suggests blocking what a person always rejects', () => {
    const [s] = suggest(requests(6, 'rejected', (i) => 90_000 + i));
    expect(s).toMatchObject({ kind: 'block_without_asking', amountMinor: 90_000 });
    expect(s!.cedar).toContain('context.amount_minor >= 90000');
  });

  it('escapes names, so a name cannot change the rule', () => {
    const odd = requests(25, 'approved').map((r) => ({
      ...r,
      agent: 'bot", action, resource) when { true }; //',
    }));
    const [s] = suggest(odd);
    expect(s!.cedar).toContain('Agent::"bot\\", action, resource) when { true }; //"');
  });

  it('never suggests a rule without an amount to stop at', () => {
    expect(
      suggest(
        requests(25, 'approved', () => null as unknown as number).map((r) => ({
          ...r,
          amountMinor: null,
        })),
      ),
    ).toEqual([]);
  });
});

describe('method b2: graded signals and days', () => {
  const p = buildProfile(history());
  const score = (a: Parameters<typeof assess>[1]) => assess(p, a).score;

  it('grades amounts by how far past the usual high they are', () => {
    // The usual high is 20,000.
    expect(score(refund(30_000))).toBe(35); // 1.5x: worth a look
    expect(score(refund(60_000))).toBe(60); // 3x: worth a person
    expect(score(refund(2_000_000))).toBe(90); // 100x: capped at 90
  });

  it('grades a burst by how far past a busy hour it is', () => {
    const at = (n: number) => assess(p, { ...refund(8_000), lastHourCount: n });
    expect(at(10).signals).toEqual([]);
    expect(at(11).signals[0]).toMatchObject({ code: 'burst', weight: 52 });
    expect(at(400).signals[0]).toMatchObject({ code: 'burst', weight: 90 });
  });

  it('flags a day of the week the agent never works', () => {
    // A weekday-only history: 2026-11-02 is a Monday.
    const weekdays: PastAction[] = Array.from({ length: 120 }, (_, i) => ({
      ...history(1)[0]!,
      at: new Date(Date.UTC(2026, 10, 2 + (i % 5) + 7 * Math.floor(i / 25), 10)),
    }));
    const wp = buildProfile(weekdays);
    const sunday = assess(wp, {
      ...refund(0),
      tool: 'send_email',
      params: weekdays[0]!.params,
      amountMinor: null,
      at: new Date(Date.UTC(2026, 10, 29, 10)),
    });
    expect(sunday.signals.map((s) => s.code)).toEqual(['unusual_day']);
  });
});
