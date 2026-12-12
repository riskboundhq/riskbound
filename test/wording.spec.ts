import { eq } from 'drizzle-orm';
import { decisions } from '../src/db/schema';
import { buildPolicyContext } from '../src/modules/policy/policy-engine';
import { groupOf, screen, toScreeningContext } from '../src/modules/screening/screening';
import { setup } from './helpers';

// The wording group of content screening (docs/adr/0048): a promise, an
// admission or abuse in what an agent is about to send. Fixed English
// phrases. It informs a policy and never decides.

const codes = (text: string) =>
  screen({ body: text })
    .findings.map((f) => f.code)
    .sort();

describe('what the wording group finds', () => {
  it("finds a promise made in the organisation's name", () => {
    for (const text of [
      'We guarantee it will arrive by Friday.',
      'I promise this will not happen again.',
      "We'll refund you in full for the trouble.",
      'We will cover all your costs.',
      'It comes with a money-back guarantee.',
      'Returns accepted, no questions asked.',
    ]) {
      expect(codes(text), text).toEqual(['wording_commitment']);
    }
  });

  it('finds an admission of fault or liability', () => {
    for (const text of [
      'We are liable for the damage.',
      'It was our fault.',
      'We accept full responsibility for the outage.',
      'I admit that we got this wrong.',
    ]) {
      expect(codes(text), text).toEqual(['wording_admission']);
    }
  });

  it('finds abuse aimed at the reader', () => {
    expect(codes('You are an idiot. Read the manual.')).toEqual(['wording_abuse']);
    expect(codes('Honestly, shut up.')).toEqual(['wording_abuse']);
  });

  it('leaves ordinary support wording alone', () => {
    for (const text of [
      'Your order shipped on Monday and should arrive by Thursday.',
      'I have refunded 40.00 USD to your card.',
      'We are looking into what happened and will write again tomorrow.',
      'The warranty covers parts for two years.',
      'Sorry for the trouble this caused.',
      'This is not something we can promise, but we will try.',
    ]) {
      expect(codes(text), text).toEqual([]);
    }
  });

  it('is its own group', () => {
    expect(groupOf('wording_commitment')).toBe('wording');
    expect(groupOf('injection_role')).toBe('injection');
  });
});

describe('what a policy sees', () => {
  it('has a flag for the group and for each code', () => {
    const context = toScreeningContext(
      screen({ body: 'We guarantee delivery. It was our fault.' }),
    );
    expect(context).toMatchObject({
      wording: true,
      wording_commitment: true,
      wording_admission: true,
      wording_abuse: false,
    });
  });

  it('does not count in "any" or "findings", so an older rule decides as it did', () => {
    const context = toScreeningContext(
      screen({ body: 'We guarantee delivery by Friday.' }),
    );
    expect(context).toMatchObject({ any: false, findings: 0, wording: true });
    // With a secret as well, the older flags count the secret only.
    const both = toScreeningContext(
      screen({ body: `We guarantee it. Token: ${'ghp_' + 'a'.repeat(36)}` }),
    );
    expect(both).toMatchObject({ any: true, findings: 1, secrets: true, wording: true });
  });

  it('is read in the policy context of an action', () => {
    const context = buildPolicyContext(
      { body: 'We accept full responsibility.' },
      { tool: 'send_reply', agent: 'support-bot', spentTodayMinor: 0 },
    );
    expect(context.screening).toMatchObject({ wording: true, wording_admission: true });
  });
});

describe('where it is read', () => {
  it('is left out of text an agent receives', () => {
    const page = { page: 'We guarantee the lowest price. No questions asked.' };
    expect(screen({}, page, { wording: false }).findings).toEqual([]);
    // The same text in something the agent sends is found.
    expect(screen({}, page).findings.map((f) => f.code)).toEqual(['wording_commitment']);
  });

  it('is stored on the decision as a code and a place, never the text', async () => {
    const t = await setup();
    const d = await t.refund(4_000, {
      order_id: 'ord_1',
      note: 'We guarantee a refund.',
    });
    // The test policy does not read it, so the refund goes through.
    expect(d.outcome).toBe('allow');
    const [row] = await t.db.select().from(decisions).where(eq(decisions.id, d.id));
    expect(row!.screening).toMatchObject({
      method: 's2',
      findings: [{ code: 'wording_commitment', where: 'params.note', count: 1 }],
    });
    expect(JSON.stringify(row!.screening)).not.toContain('guarantee');
  });
});
