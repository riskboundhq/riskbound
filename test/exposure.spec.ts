import { eq } from 'drizzle-orm';
import { decisions, events } from '../src/db/schema';
import {
  EXPOSURE_KINDS,
  exposureKindsOf,
  exposureOf,
  toExposureContext,
} from '../src/modules/exposure/exposure';
import { buildPolicyContext } from '../src/modules/policy/policy-engine';
import { setup, type Setup } from './helpers';

// What a decision exposes (docs/adr/0047): a customer, the public, money or
// data. It is stated by the caller or read from the tool's name, a policy
// reads it, and it is recorded.

describe('what a tool name says', () => {
  it('reads the kinds from whole words in the name', () => {
    expect(exposureOf('send_email')).toEqual({ kinds: ['customer'], source: 'guessed' });
    expect(exposureOf('postTweet').kinds).toEqual(['public']);
    expect(exposureOf('refund').kinds).toEqual(['money']);
    expect(exposureOf('crm.export-contacts').kinds).toEqual(['data']);
    expect(exposureOf('email_refund_receipt').kinds).toEqual(['customer', 'money']);
  });

  it('does not find a word inside another word', () => {
    // "payload" holds "pay", "compost" holds "post", "female" holds "email".
    expect(exposureOf('build_payload')).toEqual({ kinds: [], source: 'none' });
    expect(exposureOf('compost_report').kinds).toEqual([]);
    expect(exposureOf('female_cohort_stats').kinds).toEqual([]);
  });

  it('says so when it recognises nothing, which is not "exposes nothing"', () => {
    const context = toExposureContext(exposureOf('lookup_order'));
    expect(context).toMatchObject({ known: false, any: false, source: 'none' });
  });
});

describe('what the caller states', () => {
  it('wins over the name, and an empty list means nothing', () => {
    expect(exposureOf('refund', ['public'])).toEqual({
      kinds: ['public'],
      source: 'stated',
    });
    expect(exposureOf('send_email', [])).toEqual({ kinds: [], source: 'stated' });
    expect(toExposureContext(exposureOf('send_email', []))).toMatchObject({
      known: true,
      any: false,
    });
  });

  it('is kept in the fixed order, without repeats', () => {
    expect(exposureOf('x', ['data', 'customer', 'data']).kinds).toEqual([
      'customer',
      'data',
    ]);
  });
});

describe('what a policy sees', () => {
  it('has a flag for each kind, and "outward" for what a person outside reads', () => {
    const context = toExposureContext(exposureOf('reply_to_review'));
    for (const kind of EXPOSURE_KINDS) expect(typeof context[kind]).toBe('boolean');
    expect(context).toMatchObject({
      customer: true,
      public: true,
      outward: true,
      money: false,
    });
    expect(toExposureContext(exposureOf('refund'))).toMatchObject({
      outward: false,
      money: true,
    });
  });

  it('cannot be overwritten by a param called exposure', () => {
    const context = buildPolicyContext(
      { exposure: { public: false, any: false } },
      { tool: 'publish_post', agent: 'support-bot', spentTodayMinor: 0 },
    );
    expect(context.exposure).toMatchObject({ public: true, any: true });
  });
});

// A policy where anything a person outside will read waits for approval,
// and anything else an agent is allowed to do goes through.
const POLICY = `
@id("outward-needs-a-person")
permit (principal, action == Action::"act_with_approval", resource)
when { context.exposure.outward };

@id("the-rest-goes")
permit (principal, action == Action::"act", resource)
when { !context.exposure.outward };
`;

async function withPolicy(): Promise<Setup> {
  const t = await setup({ withPolicy: false });
  const policy = await t.policies.create(t.tenantId, POLICY);
  await t.policies.activate(t.tenantId, policy.version, 'test');
  return t;
}

const decide = (
  t: Setup,
  tool: string,
  exposure?: ('customer' | 'public' | 'money' | 'data')[],
) =>
  t.decisions.decide(t.tenantId, {
    agent: 'support-bot',
    tool,
    params: { note: 'hello' },
    exposure,
  });

describe('exposure in the pipeline', () => {
  it('sends a customer-facing action to a person, and lets an inward one through', async () => {
    const t = await withPolicy();
    const outward = await decide(t, 'send_email');
    expect(outward.outcome).toBe('ask_human');
    expect(outward.reasons).toEqual(['outward-needs-a-person']);
    const inward = await decide(t, 'lookup_order');
    expect(inward.outcome).toBe('allow');
  });

  it('goes by what the caller states when the name says nothing', async () => {
    const t = await withPolicy();
    const d = await decide(t, 'run_step_7', ['public']);
    expect(d.outcome).toBe('ask_human');
  });

  it('is stored on the decision and signed into its event', async () => {
    const t = await withPolicy();
    const d = await decide(t, 'send_email');
    const [row] = await t.db.select().from(decisions).where(eq(decisions.id, d.id));
    expect(row!.exposure).toEqual({ kinds: ['customer'], source: 'guessed' });
    const made = (
      await t.db.select().from(events).where(eq(events.decisionId, d.id))
    ).find((e) => e.type === 'decision.made');
    expect((made!.payload as { exposure: unknown }).exposure).toEqual({
      kinds: ['customer'],
      source: 'guessed',
    });
  });

  it('changes nothing for a policy that does not read it', async () => {
    const t = await setup();
    const d = await t.refund(4_000, { order_id: 'ord_1' });
    expect(d.outcome).toBe('allow');
  });

  it('filters the log by a kind', async () => {
    const t = await withPolicy();
    await decide(t, 'send_email');
    await decide(t, 'lookup_order');
    await decide(t, 'publish_post');
    const customer = await t.decisions.listRecent(t.tenantId, {
      limit: 10,
      exposure: 'customer',
    });
    expect(customer.map((d) => d.tool)).toEqual(['send_email']);
    const all = await t.decisions.listRecent(t.tenantId, { limit: 10 });
    expect(all.find((d) => d.tool === 'publish_post')!.exposure).toEqual(['public']);
    expect(all.find((d) => d.tool === 'lookup_order')!.exposure).toEqual([]);
  });

  it('reads an older decision, with nothing stored, as exposing nothing known', () => {
    expect(exposureKindsOf(null)).toEqual([]);
    expect(exposureKindsOf({ kinds: ['money', 'nonsense'] })).toEqual(['money']);
  });
});
