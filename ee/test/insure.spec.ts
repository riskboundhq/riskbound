import { generateKeyPairSync } from 'node:crypto';
import { tenants } from '../../src/db/schema';
import { LocalEd25519Signer } from '../../src/modules/evidence/signer';
import { PLACEHOLDER_BASE_RATES } from '../src/insure/base-rates';
import { FactorPriceModel, RANGE, watchMultiplier } from '../src/insure/factor-model';
import { InsureService } from '../src/insure/insure.service';
import { levers, niceDown, niceUp } from '../src/insure/levers';
import { packDigest, signPack, verifyPack } from '../src/insure/pack';
import {
  perActionAtMost,
  perActionWithoutPerson,
  toolLimits,
} from '../src/insure/policy-limits';
import { LossesService } from '../../src/modules/losses/losses.service';
import { FULL_WEIGHT_LOSSES } from '../src/insure/factor-model';
import { NO_LOSSES, type PriceInput, type PricingAgent } from '../src/insure/price-model';
import { newSigningKey, REFUND_POLICY, setup } from '../../test/helpers';

type T = Awaited<ReturnType<typeof setup>>;

const model = new FactorPriceModel(PLACEHOLDER_BASE_RATES);

function insure(t: T, signer = t.signer) {
  return new InsureService({
    db: t.db,
    watch: t.watch,
    policies: t.policies,
    evidence: t.evidence,
    model,
    rates: PLACEHOLDER_BASE_RATES,
    signer,
    clock: t.clock,
    losses: new LossesService({ db: t.appDb, clock: t.clock, eventLog: t.eventLog }),
  });
}

const parts = (scores: Record<string, number | null>) =>
  ['reach', 'autonomy', 'robustness', 'controls', 'track_record'].map((name) => ({
    name,
    score: scores[name] ?? null,
    enough: scores[name] !== null && scores[name] !== undefined,
  }));

// One refund agent with a full year of history and every control.
function agent(over: Partial<PricingAgent> = {}): PricingAgent {
  return {
    key: 'support-bot',
    historyDays: 365,
    requests: 1000,
    tools: [
      {
        tool: 'refund',
        actionType: 'refund',
        ranActions: 1000,
        ranAmountMinor: 10_000_000,
        maxRanMinor: 50_000,
        movesMoney: true,
        limits: toolLimits({ p: '' }, 'refund'),
      },
    ],
    dailySpendCapMinor: 200_000,
    ratePerMinute: 30,
    gatewayShare: 0.5,
    stopControlUses: 0,
    losses: NO_LOSSES,
    watch: {
      method: 'v1',
      overall: 40,
      enough: true,
      parts: parts({
        reach: 60,
        autonomy: 50,
        robustness: 0,
        controls: 20,
        track_record: 100,
      }),
    },
    ...over,
  };
}

function input(over: Partial<PriceInput> = {}): PriceInput {
  return {
    currency: 'USD',
    windowDays: 365,
    agents: [
      agent({
        tools: [
          {
            ...agent().tools[0]!,
            limits: {
              tool: 'refund',
              autoAllow: { allowed: true, upToMinor: 10_000 },
              approval: { allowed: true, upToMinor: 50_000 },
              hardCapMinor: 50_000,
              rules: ['refund-hard-cap', 'refund-needs-approval', 'refund-small'],
            },
          },
        ],
      }),
    ],
    evidence: {
      ok: true,
      problem: null,
      fullySigned: true,
      signedEvents: 2000,
      unsignedEvents: 0,
      sealing: { enabled: true, findings: 0, sealedThroughSeq: 1990, unsealedEvents: 10 },
    },
    excludedCurrencies: [],
    ...over,
  };
}

describe('insure: policy limits from Cedar text', () => {
  it('reads the refund policy', () => {
    const policy = Object.fromEntries(
      REFUND_POLICY.split(/(?=@id)/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => [/@id\("([^"]+)"\)/.exec(p)![1]!, p]),
    );
    const l = toolLimits(policy, 'refund');
    expect(l).toEqual({
      tool: 'refund',
      autoAllow: { allowed: true, upToMinor: 10_000 },
      approval: { allowed: true, upToMinor: 50_000 },
      hardCapMinor: 50_000,
      rules: ['refund-hard-cap', 'refund-needs-approval', 'refund-small'],
    });
    expect(perActionWithoutPerson(l)).toBe(10_000);
    expect(perActionAtMost(l)).toBe(50_000);
    // Another tool is not named, so nothing runs.
    const other = toolLimits(policy, 'email');
    expect(perActionWithoutPerson(other)).toBe(0);
  });

  it('counts a rule only for the agent it names', () => {
    const policy = {
      mine: 'permit (principal == Agent::"a", action == Action::"act", resource == Tool::"refund") when { context.amount_minor <= 100 };',
      theirs:
        'permit (principal == Agent::"b", action == Action::"act", resource == Tool::"refund");',
    };
    expect(toolLimits(policy, 'refund', 'a').autoAllow).toEqual({
      allowed: true,
      upToMinor: 100,
    });
    expect(toolLimits(policy, 'refund', 'b').autoAllow).toEqual({
      allowed: true,
      upToMinor: null,
    });
    expect(toolLimits(policy, 'refund', 'c').autoAllow.allowed).toBe(false);
  });

  it('assumes the riskier reading when a rule is unclear', () => {
    const l = toolLimits(
      {
        any: 'permit (principal, action == Action::"act", resource == Tool::"pay");',
        or: 'permit (principal, action == Action::"act_with_approval", resource == Tool::"pay") when { context.amount_minor <= 100 || context.vip };',
        narrow:
          'forbid (principal, action, resource == Tool::"pay") when { context.amount_minor > 500 && context.currency == "EUR" };',
      },
      'pay',
    );
    expect(l.autoAllow).toEqual({ allowed: true, upToMinor: null });
    expect(l.approval).toEqual({ allowed: true, upToMinor: null });
    // A forbid with extra conditions is not a hard cap.
    expect(l.hardCapMinor).toBeNull();
    expect(perActionWithoutPerson(l)).toBeNull();
  });
});

describe('insure: factor math', () => {
  it('builds the figure from a base rate and named multipliers', () => {
    const p = model.price(input());
    const f = (id: string) => p.factors.find((x) => x.id === id)!;
    // 100,000.00 a year at 50 bp is 500.00.
    expect(f('base_rate')).toMatchObject({ effectMinor: 50_000, multiplier: null });
    expect(f('base_rate').input).toMatchObject({
      action_type: 'refund',
      loss_rate_bps: 50,
      yearly_amount_minor: 10_000_000,
    });
    expect(f('approval')).toMatchObject({ multiplier: 0.8, effectMinor: -10_000 });
    expect(f('hard_cap')).toMatchObject({ multiplier: 0.9, effectMinor: -4_000 });
    expect(f('watch_reach')).toMatchObject({ multiplier: 1, effectMinor: 0 });
    expect(f('watch_autonomy')).toMatchObject({ multiplier: 1, effectMinor: 0 });
    expect(f('watch_robustness')).toMatchObject({ multiplier: 0.8, effectMinor: -7_200 });
    expect(f('watch_controls')).toMatchObject({ multiplier: 1, effectMinor: 0 });
    expect(f('watch_track_record')).toMatchObject({
      multiplier: 1.2,
      effectMinor: 5_760,
    });
    expect(f('daily_cap')).toMatchObject({ multiplier: 0.85, effectMinor: -5_184 });
    expect(f('rate_limit')).toMatchObject({ multiplier: 0.95, effectMinor: -1_469 });
    expect(f('gateway')).toMatchObject({ multiplier: 0.925, effectMinor: -2_093 });
    expect(f('stop_controls')).toMatchObject({ multiplier: 1, effectMinor: 0 });
    expect(f('evidence_chain')).toMatchObject({ multiplier: 1, effectMinor: 0 });
    expect(f('evidence_signed')).toMatchObject({ multiplier: 0.95, effectMinor: -1_291 });
    expect(f('evidence_sealed')).toMatchObject({ multiplier: 0.95, effectMinor: -1_226 });

    expect(p.indicativeAnnualMinor).toBe(23_297);
    // The factors add up to the figure, to the cent.
    expect(p.factors.reduce((s, x) => s + x.effectMinor, 0)).toBe(23_297);
    expect(p.range).toEqual({ lowMinor: 17_473, highMinor: 34_946 });
    expect(p.enoughHistory).toBe(true);
    expect(p.confidence).toBe('normal');
    for (const x of p.factors) {
      expect(x.why.length).toBeGreaterThan(0);
      expect(Object.keys(x.input).length).toBeGreaterThan(0);
    }
  });

  it('maps a Watch part score to a multiplier', () => {
    expect(watchMultiplier(0)).toBe(0.8);
    expect(watchMultiplier(50)).toBe(1);
    expect(watchMultiplier(100)).toBe(1.2);
    expect(watchMultiplier(25)).toBe(0.9);
  });

  it('scales a short window to a year', () => {
    const a = agent({ historyDays: 73 });
    const p = model.price(input({ agents: [{ ...a, tools: [{ ...a.tools[0]! }] }] }));
    // 73 days is a fifth of a year: 100,000.00 becomes 500,000.00.
    expect(p.factors[0]!.input).toMatchObject({ yearly_amount_minor: 50_000_000 });
    expect(p.factors[0]!.effectMinor).toBe(250_000);
  });

  it('charges for missing controls and for evidence that does not verify', () => {
    const bare = input({
      agents: [
        agent({
          dailySpendCapMinor: null,
          ratePerMinute: null,
          gatewayShare: 0,
          tools: [{ ...agent().tools[0]!, limits: toolLimits({}, 'refund') }],
        }),
      ],
      evidence: { ...input().evidence, ok: false, problem: 'chain' },
    });
    // toolLimits({}) finds no permit, so every action needs a person. Make
    // it any amount with no person instead.
    bare.agents[0]!.tools[0]!.limits.autoAllow = { allowed: true, upToMinor: null };
    const p = model.price(bare);
    const f = (id: string) => p.factors.find((x) => x.id === id)!;
    expect(f('approval').multiplier).toBe(1);
    expect(f('hard_cap').multiplier).toBe(1);
    expect(f('daily_cap').multiplier).toBe(1.15);
    expect(f('rate_limit').multiplier).toBe(1.05);
    expect(f('gateway').multiplier).toBe(1);
    expect(f('evidence_chain').multiplier).toBe(1.25);
    expect(f('evidence_signed').multiplier).toBe(1);
    expect(f('evidence_sealed').multiplier).toBe(1);
    // Evidence that does not verify means a wide range, however long the history.
    expect(p.enoughHistory).toBe(false);
    expect(p.notes.join(' ')).toMatch(/does not verify/);
    expect(p.indicativeAnnualMinor).toBeGreaterThan(
      model.price(input({ agents: [agent()] })).indicativeAnnualMinor,
    );
  });

  it('leaves other currencies out and says so', () => {
    const p = model.price(
      input({
        excludedCurrencies: [{ currency: 'EUR', amountMinor: 12_345, actions: 3 }],
      }),
    );
    expect(p.notes.join(' ')).toMatch(/EUR 123.45 over 3 actions is left out/);
  });

  it('marks base rates as placeholders and invents no losses', () => {
    const p = model.price(input());
    expect(p.method).toBe('factor-v2');
    expect(p.baseRates).toMatchObject({ source: 'placeholder', placeholder: true });
    expect(p.notes.join(' ')).toMatch(/placeholders/);
    expect(p.notes.join(' ')).toMatch(/none is assumed or invented/);
    expect(p.notes.join(' ')).toMatch(/never lower it/);
    expect(p.notes[0]).toMatch(/Not a quote/);
    // No loss on record: no credit and no charge.
    const none = p.factors.find((x) => x.id === 'loss_experience')!;
    expect(none).toMatchObject({ multiplier: 1, effectMinor: 0 });
    expect(none.why).toMatch(/No credit/);
  });

  describe('recorded losses', () => {
    const withLosses = (count: number, netMinor: number) =>
      model.price(
        input({
          agents: [
            agent({
              losses: {
                count,
                notChecked: 1,
                grossMinor: netMinor + 500,
                recoveredMinor: 500,
                netMinor,
              },
            }),
          ],
        }),
      );
    // What the agent's figure is before recorded losses and the evidence.
    const before = (p: ReturnType<typeof model.price>) => {
      let total = 0;
      for (const f of p.factors) {
        if (f.id === 'loss_experience') break;
        total += f.effectMinor;
      }
      return total;
    };

    it('raise the figure by their weight when they run higher than the model', () => {
      // 3 losses, 1,000.00 net in a full year, against a figure of about 258.
      const p = withLosses(3, 100_000);
      const f = p.factors.find((x) => x.id === 'loss_experience')!;
      const weight = Math.round(Math.sqrt(3 / FULL_WEIGHT_LOSSES) * 10_000) / 10_000;
      const was = before(p);
      const blended = Math.round(weight * 100_000 + (1 - weight) * was);
      expect(f.input).toMatchObject({
        losses: 3,
        not_checked: 1,
        net_minor: 100_000,
        observed_annual_minor: 100_000,
        weight,
      });
      expect(f.effectMinor).toBe(blended - was);
      expect(f.effectMinor).toBeGreaterThan(0);
      expect(f.why).toMatch(/3 recorded losses/);
      // The factors still add up to the figure, to the cent.
      expect(p.factors.reduce((s, x) => s + x.effectMinor, 0)).toBe(
        p.indicativeAnnualMinor,
      );
      expect(p.indicativeAnnualMinor).toBeGreaterThan(
        model.price(input({ agents: [agent()] })).indicativeAnnualMinor,
      );
    });

    it('get full weight at thirty, and then the losses are the figure', () => {
      const p = withLosses(FULL_WEIGHT_LOSSES, 400_000);
      const f = p.factors.find((x) => x.id === 'loss_experience')!;
      expect(f.input).toMatchObject({ weight: 1 });
      expect(before(p) + f.effectMinor).toBe(400_000);
    });

    it('never lower the figure', () => {
      const without = model.price(input({ agents: [agent()] })).indicativeAnnualMinor;
      const p = withLosses(30, 1_000);
      const f = p.factors.find((x) => x.id === 'loss_experience')!;
      expect(f).toMatchObject({ multiplier: 1, effectMinor: 0 });
      expect(f.why).toMatch(/never lower it/);
      expect(p.indicativeAnnualMinor).toBe(without);
    });

    it('are scaled to a year from a short window', () => {
      const p = model.price(
        input({
          agents: [
            agent({
              historyDays: 73,
              losses: { ...NO_LOSSES, count: 2, grossMinor: 10_000, netMinor: 10_000 },
            }),
          ],
        }),
      );
      const f = p.factors.find((x) => x.id === 'loss_experience')!;
      expect(f.input).toMatchObject({ observed_annual_minor: 50_000 });
    });
  });
});

describe('insure: sparse data', () => {
  it('says there is not enough history and widens the range', async () => {
    const t = await setup();
    await t.refund(5_000);
    const { price } = await insure(t).price(t.tenantId, 90);
    expect(price.enoughHistory).toBe(false);
    expect(price.confidence).toBe('low');
    expect(price.range.lowMinor).toBe(
      Math.round(price.indicativeAnnualMinor * RANGE.sparse.low),
    );
    expect(price.range.highMinor).toBe(
      Math.round(price.indicativeAnnualMinor * RANGE.sparse.high),
    );
    const bot = price.agents.find((a) => a.agent === 'support-bot')!;
    expect(bot.enoughHistory).toBe(false);
    expect(bot.gaps).toEqual(
      expect.arrayContaining([
        '1 day of history; needs 30.',
        '1 request; needs 100.',
        'Watch autonomy has not enough data.',
      ]),
    );
    // A part without enough data gives no credit and no charge.
    const autonomy = price.factors.find((f) => f.id === 'watch_autonomy')!;
    expect(autonomy.multiplier).toBe(1);
    expect(autonomy.why).toMatch(/Not enough data/);
    expect(price.notes.join(' ')).toMatch(/Not enough history/);
  });

  it('prices nothing when nothing ran, and says that is not no risk', async () => {
    const t = await setup();
    const { price } = await insure(t).price(t.tenantId, 90);
    expect(price.indicativeAnnualMinor).toBe(0);
    expect(price.range).toEqual({ lowMinor: 0, highMinor: 0 });
    expect(price.enoughHistory).toBe(false);
    expect(price.notes.join(' ')).toMatch(/not the same as no risk/);
  });
});

describe('insure: exposure from the log', () => {
  it('shows tools, money, volumes, incidents and the score', async () => {
    const t = await setup();
    for (let i = 0; i < 3; i++) {
      const d = await t.refund(4_000);
      await t.decisions.reportResult(t.tenantId, d.id, { status: 'executed' });
    }
    const failed = await t.refund(2_000);
    await t.decisions.reportResult(t.tenantId, failed.id, {
      status: 'failed',
      detail: 'boom',
    });
    const asked = await t.refund(30_000);
    await t.approvals.resolve(t.tenantId, asked.approval!.id, {
      approve: false,
      resolvedBy: 'dana',
    });
    await t.refund(90_000); // over the hard cap
    await t.agents.setStatus(t.tenantId, 'support-bot', 'paused', 'test');

    const exposure = await insure(t).exposure(t.tenantId, 90);
    const bot = exposure.agents.find((a) => a.key === 'support-bot')!;
    expect(exposure.currency).toBe('USD');
    expect(bot.money).toEqual({
      dailySpendCapMinor: 200_000,
      yearlyCeilingMinor: 73_000_000,
      perActionWithoutPersonMinor: 10_000,
      perActionAtMostMinor: 50_000,
    });
    const refund = bot.tools[0]!;
    expect(refund).toMatchObject({
      tool: 'refund',
      actionType: 'refund',
      movesMoney: true,
    });
    expect(refund.ranActions).toBe(4);
    expect(refund.moved).toEqual([
      { currency: 'USD', totalMinor: 14_000, maxMinor: 4_000, actions: 4 },
    ]);
    expect(refund.asked[0]).toMatchObject({ totalMinor: 134_000, maxMinor: 90_000 });
    expect(bot.volumes.outcomes).toEqual({
      allow: 4,
      ask_human: 1,
      dry_run: 0,
      block: 1,
    });
    expect(bot.incidents).toEqual({
      blocked: { policy: 1, control: 0, error: 0 },
      failed: 1,
      rejected: 1,
      expired: 0,
      stopControlUses: 1,
    });
    expect(bot.watch.parts).toHaveLength(5);
  });

  it('never shows another tenant', async () => {
    const t = await setup();
    await t.refund(5_000);
    const [other] = await t.db.insert(tenants).values({ name: 'Other' }).returning();
    expect((await insure(t).exposure(other!.id, 90)).agents).toEqual([]);
    const { price } = await insure(t).price(other!.id, 90);
    expect(price.indicativeAnnualMinor).toBe(0);
  });
});

describe('insure: what would lower it', () => {
  it('suggests approval over an amount and prices the saving', () => {
    const a = agent();
    a.tools[0]!.limits = {
      tool: 'refund',
      autoAllow: { allowed: true, upToMinor: null },
      approval: { allowed: false, upToMinor: null },
      hardCapMinor: null,
      rules: ['refund-any'],
    };
    a.tools[0]!.maxRanMinor = 120_000;
    const inp = input({ agents: [a] });
    const out = levers(model, inp);
    const approval = out.find((l) => l.id === 'approval:support-bot:refund')!;
    expect(approval.action).toBe(
      'Require approval over USD 500.00 on refund for support-bot',
    );
    const now = model.price(inp).indicativeAnnualMinor;
    expect(approval.newAnnualMinor).toBe(Math.round(now * 0.8));
    expect(approval.savingMinor).toBe(now - approval.newAnnualMinor);
    expect(out.map((l) => l.id)).toEqual(
      expect.arrayContaining([
        'hard_cap:support-bot:refund',
        'gateway:support-bot',
        'stop_controls:support-bot',
      ]),
    );
    // Largest saving first, and only changes that save something.
    for (let i = 1; i < out.length; i++) {
      expect(out[i - 1]!.savingMinor).toBeGreaterThanOrEqual(out[i]!.savingMinor);
    }
    expect(out.every((l) => l.savingMinor > 0)).toBe(true);
  });

  it('rounds suggested amounts to plain numbers', () => {
    expect(niceUp(123)).toBe(200);
    expect(niceUp(480_000)).toBe(500_000);
    expect(niceDown(37_000)).toBe(20_000);
  });
});

describe('insure: the signed pack', () => {
  it('signs the pack so an insurer can check it', async () => {
    const t = await setup();
    await t.refund(5_000);
    const signed = await insure(t).pack(t.tenantId, 90);
    expect(signed.pack).toMatchObject({
      format: 'riskbound-insurer-pack',
      version: '2',
      tenant_id: t.tenantId,
      currency: 'USD',
    });
    expect(signed.pack.disclaimer).toMatch(/not insurance or financial advice/);
    expect(signed.pack.evidence).toMatchObject({ ok: true, fully_signed: true });
    expect(signed.pack.track_record.loss_data).toMatch(/not audited/);
    expect(signed.pack.track_record.losses).toEqual([]);
    expect(signed.pack.price.factors.length).toBeGreaterThan(0);

    const key = await t.signer!.publicKey();
    expect(signed.signature).toMatchObject({ key_id: key.keyId, algorithm: 'ed25519' });
    // Checked with the key the server registered, not the copy in the pack.
    const [registered] = await t.signingKeys.find([key.keyId]);
    expect(verifyPack(signed, registered!.publicKeyPem)).toEqual({
      ok: true,
      problem: null,
      digest: packDigest(signed.pack),
    });
  });

  it('carries what the organisation recorded as lost, and prices it', async () => {
    const t = await setup();
    const d = await t.refund(5_000);
    const losses = new LossesService({
      db: t.appDb,
      clock: t.clock,
      eventLog: t.eventLog,
    });
    await losses.record(
      t.tenantId,
      {
        decision_id: d.id,
        kind: 'wrong_amount',
        amount_minor: 5_000,
        recovered_minor: 1_000,
      },
      'Fin Ance',
    );
    const signed = await insure(t).pack(t.tenantId, 90);
    expect(signed.pack.track_record.losses).toEqual([
      expect.objectContaining({
        agent: 'support-bot',
        currency: 'USD',
        losses: 1,
        not_checked: 0,
        gross_minor: 5_000,
        recovered_minor: 1_000,
        net_minor: 4_000,
        moved_minor: 5_000,
        by_kind: [{ kind: 'wrong_amount', losses: 1, net_minor: 4_000 }],
      }),
    ]);
    const factor = signed.pack.price.factors.find((f) => f.id === 'loss_experience')!;
    expect(factor.input).toMatchObject({ losses: 1, net_minor: 4_000 });
    expect(factor.effectMinor).toBeGreaterThan(0);
    // No note and no person's words in the pack.
    expect(JSON.stringify(signed.pack)).not.toContain('Fin Ance');
  });

  it('catches a changed pack, a forged digest and the wrong key', async () => {
    const t = await setup();
    await t.refund(5_000);
    const signed = await insure(t).pack(t.tenantId, 90);

    const changed = structuredClone(signed);
    changed.pack.price.indicativeAnnualMinor = 1;
    expect(verifyPack(changed).problem).toBe('digest_mismatch');

    changed.signature!.digest_sha256 = packDigest(changed.pack);
    expect(verifyPack(changed).problem).toBe('bad_signature');

    const { publicKey } = generateKeyPairSync('ed25519');
    const other = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(verifyPack(signed, other).problem).toBe('bad_signature');
    expect(verifyPack(signed, 'not a key').problem).toBe('bad_key');
  });

  it('says so when the server signs nothing', async () => {
    const t = await setup({ signer: null });
    const signed = await insure(t, null).pack(t.tenantId, 90);
    expect(signed.signature).toBeNull();
    expect(verifyPack(signed).problem).toBe('unsigned');
  });

  it('signs any JSON the same way whatever the key order', async () => {
    const signer = new LocalEd25519Signer(newSigningKey());
    const a = await signPack({ b: 1, a: { d: 2, c: 3 } }, signer);
    expect(
      verifyPack({ pack: { a: { c: 3, d: 2 }, b: 1 }, signature: a.signature }).ok,
    ).toBe(true);
  });
});
