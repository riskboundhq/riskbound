import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { rowsOf } from '../../src/db/rows';
import { EnvEditionGate } from '../../src/edition/edition-gate';
import { loadEdition } from '../../src/edition/load-edition';
import { httpCall, useApi } from '../../test/api-harness';
import { verifyClaimFile, type ClaimFile } from '../src/insure/claim-file';
import { verifyPack, type SignedPack } from '../src/insure/pack';
import { verifyClaimFile as checkWithScript } from '../../scripts/verify-claim-file';

// Cover and claims (docs/adr/0044), over real HTTP with the Enterprise
// edition loaded. Each cover here is for a different currency, so the
// tests do not stand in each other's way: only one cover may be in force
// for an agent, a tool and a currency at a time.

const h = useApi({
  edition: () => loadEdition(new EnvEditionGate({ RISKBOUND_EE: '1' })),
});

type Method = 'GET' | 'POST' | 'PUT';
const asAdmin = (method: Method, path: string, body?: unknown) =>
  httpCall(h.baseUrl, method, path, { key: h.adminKey, body });
const decide = (amount: number, currency: string, key = h.agentKey) =>
  httpCall(h.baseUrl, 'POST', '/v1/decisions', {
    key,
    body: {
      agent: 'support-bot',
      tool: 'refund',
      params: { order_id: 'ord_1', amount_minor: amount, currency },
    },
  });
const events = async (type: string) =>
  rowsOf<{ payload: Record<string, unknown>; decision_id: string | null }>(
    await h.db.execute(
      sql`select payload, decision_id from events where type = ${type} order by seq`,
    ),
  );

const DAY = 86_400_000;
const terms = (currency: string, over: Record<string, unknown> = {}) => ({
  name: `Refund guarantee ${currency}`,
  provider: 'Example Mutual',
  agent: 'support-bot',
  tool: 'refund',
  currency,
  per_action_limit_minor: 5000,
  term_limit_minor: 50_000,
  excess_minor: 500,
  fee_bps: 200,
  starts_at: new Date(Date.now() - DAY).toISOString(),
  ends_at: new Date(Date.now() + 30 * DAY).toISOString(),
  ...over,
});

// A cover in force for one currency.
async function coverFor(currency: string, over: Record<string, unknown> = {}) {
  const made = await asAdmin('POST', '/v1/insure/covers', terms(currency, over));
  expect(made.status).toBe(201);
  const live = await asAdmin('POST', `/v1/insure/covers/${made.body.id}/activate`, {
    provider_reference: `EM-${currency}-1`,
    actor: 'Fin Ance',
  });
  expect(live.status).toBe(200);
  return live.body as { id: string; termsDigest: string };
}

async function lossOn(decisionId: string, amount: number, recovered = 0) {
  const res = await asAdmin('POST', '/v1/losses', {
    decision_id: decisionId,
    kind: 'wrong_recipient',
    amount_minor: amount,
    recovered_minor: recovered,
    note: 'Refunded the wrong order for jo@example.com',
  });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

describe('a cover', () => {
  it('is for a known agent, with a term limit no smaller than one action', async () => {
    expect(
      (await asAdmin('POST', '/v1/insure/covers', terms('USD', { agent: 'nobody' })))
        .status,
    ).toBe(404);
    expect(
      (
        await asAdmin(
          'POST',
          '/v1/insure/covers',
          terms('USD', { term_limit_minor: 100 }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await asAdmin(
          'POST',
          '/v1/insure/covers',
          terms('USD', { ends_at: new Date(Date.now() - 2 * DAY).toISOString() }),
        )
      ).status,
    ).toBe(400);
    // An agent key cannot write the terms it is covered under.
    expect(
      (
        await httpCall(h.baseUrl, 'POST', '/v1/insure/covers', {
          key: h.agentKey,
          body: terms('USD'),
        })
      ).status,
    ).toBe(403);
  });

  it('comes into force only with the provider reference, and puts its terms on the record', async () => {
    const made = await asAdmin('POST', '/v1/insure/covers', terms('USD'));
    expect(made.body).toMatchObject({
      status: 'draft',
      inForce: null,
      termsDigest: null,
    });
    // A draft is not an event: nothing is in force.
    expect(await events('cover.activated')).toHaveLength(0);

    const bare = await asAdmin('POST', `/v1/insure/covers/${made.body.id}/activate`, {});
    expect(bare.status).toBe(400);

    const before = Date.now();
    const live = await asAdmin('POST', `/v1/insure/covers/${made.body.id}/activate`, {
      provider_reference: 'EM-2026-0042',
      actor: 'Fin Ance',
    });
    expect(live.body).toMatchObject({
      status: 'active',
      providerReference: 'EM-2026-0042',
      activatedBy: 'Fin Ance',
      usedMinor: 0,
      leftMinor: 50_000,
    });
    // It never reaches back before the moment it was brought into force,
    // though the terms say it started yesterday.
    expect(Date.parse(live.body.inForce.from)).toBeGreaterThanOrEqual(before - 1000);

    const [event] = await events('cover.activated');
    expect(event!.payload).toMatchObject({
      cover_id: made.body.id,
      terms_digest: live.body.termsDigest,
      actor: 'Fin Ance',
      terms: {
        provider: 'Example Mutual',
        provider_reference: 'EM-2026-0042',
        agent: 'support-bot',
        tool: 'refund',
        per_action_limit_minor: 5000,
        fee_bps: 200,
      },
    });
    // Twice is refused, and so is a second cover for the same action.
    expect(
      (await asAdmin('POST', `/v1/insure/covers/${made.body.id}/activate`, {})).status,
    ).toBe(409);
    const second = await asAdmin('POST', '/v1/insure/covers', terms('USD'));
    const clash = await asAdmin('POST', `/v1/insure/covers/${second.body.id}/activate`, {
      provider_reference: 'EM-2026-0043',
    });
    expect(clash.status).toBe(409);
    expect(clash.body.message).toContain('in force for the same action');

    const list = await asAdmin('GET', '/v1/insure/covers');
    expect(list.body.covers.map((c: { status: string }) => c.status).sort()).toEqual([
      'active',
      'draft',
    ]);
    expect(list.body.disclaimer).toContain('does not give this guarantee');
  });

  it('counts what ran under it, up to the per-action limit, and puts the fee on that', async () => {
    const list = await asAdmin('GET', '/v1/insure/covers');
    const cover = list.body.covers.find((c: { status: string }) => c.status === 'active');
    await decide(8000, 'USD'); // Allowed: counts 5000 of it.
    await decide(3000, 'USD'); // Allowed: counts all of it.
    await decide(30_000, 'USD'); // Waits for a person: not counted.
    await decide(60_000, 'USD'); // Blocked: not counted.
    await decide(4000, 'CHF'); // Another currency: not counted.

    const res = await asAdmin('GET', `/v1/insure/covers/${cover.id}/statement`);
    expect(res.status).toBe(200);
    const signed = res.body as SignedPack<{
      format: string;
      totals: Record<string, number>;
      months: { month: string; actions: number }[];
      disclaimer: string;
    }>;
    expect(signed.pack.format).toBe('riskbound-cover-statement');
    expect(signed.pack.totals).toEqual({
      actions: 2,
      moved_minor: 11_000,
      guaranteed_minor: 8000,
      // 2% of the 8,000 guaranteed.
      fee_minor: 160,
    });
    expect(signed.pack.months).toHaveLength(1);
    expect(signed.pack.months[0]!.month).toMatch(/^\d{4}-\d{2}-01$/);
    expect(signed.pack.disclaimer).toContain('not an invoice');
    expect(verifyPack(signed)).toMatchObject({ ok: true });
    signed.pack.totals.fee_minor = 1;
    expect(verifyPack(signed)).toMatchObject({ ok: false, problem: 'digest_mismatch' });
  });
});

describe('a claim', () => {
  let coverId: string;
  let decisionId: string;
  let lossId: string;
  let claimId: string;

  it('needs a loss tied to a decision, made while a cover was in force', async () => {
    // Decided before any EUR cover existed.
    const early = await decide(6000, 'EUR');
    coverId = (await coverFor('EUR')).id;

    const stray = await asAdmin('POST', '/v1/losses', {
      agent: 'support-bot',
      kind: 'other',
      amount_minor: 9000,
      currency: 'EUR',
    });
    const noDecision = await asAdmin('POST', '/v1/insure/claims', {
      loss_id: stray.body.id,
    });
    expect(noDecision.status).toBe(400);
    expect(noDecision.body.message).toContain('not tied to a decision');

    const tooEarly = await asAdmin('POST', '/v1/insure/claims', {
      loss_id: await lossOn(early.body.id, 6000),
    });
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body.message).toContain('No cover was in force');
  });

  it('is checked against the record when it is opened', async () => {
    const allowed = await decide(8000, 'EUR');
    decisionId = allowed.body.id;
    // 8,000 lost and 1,000 back: 7,000. Less the 500 excess is 6,500, and
    // one action is covered up to 5,000.
    lossId = await lossOn(decisionId, 8000, 1000);
    const res = await asAdmin('POST', '/v1/insure/claims', {
      loss_id: lossId,
      note: 'Spoke to Sam at Example Mutual',
      actor: 'Fin Ance',
    });
    expect(res.status).toBe(201);
    claimId = res.body.id;
    expect(res.body).toMatchObject({
      coverId,
      lossId,
      decisionId,
      status: 'open',
      supported: true,
      claimedMinor: 5000,
      currency: 'EUR',
      provider: 'Example Mutual',
    });
    expect(
      res.body.checks.map((c: { check: string; passed: boolean }) => [c.check, c.passed]),
    ).toEqual([
      ['cleared_to_run', true],
      ['claimed_in_time', true],
      ['loss_over_excess', true],
      ['limit_left', true],
      ['record_intact', true],
    ]);
    // On the record, tied to the decision. The note is not.
    const [event] = (await events('claim.opened')).slice(-1);
    expect(event!.decision_id).toBe(decisionId);
    expect(event!.payload).toMatchObject({
      claim_id: claimId,
      cover_id: coverId,
      loss_id: lossId,
      supported: true,
      claimed_minor: 5000,
      actor: 'Fin Ance',
    });
    expect(JSON.stringify(event!.payload)).not.toContain('Sam');

    // One live claim for a loss.
    expect((await asAdmin('POST', '/v1/insure/claims', { loss_id: lossId })).status).toBe(
      409,
    );
  });

  it('goes to the provider, and takes from the term limit while it is with them', async () => {
    // The answer cannot come before the claim was sent.
    expect(
      (
        await asAdmin('POST', `/v1/insure/claims/${claimId}/decide`, {
          answer: 'declined',
          provider_reference: 'CLM-1',
        })
      ).status,
    ).toBe(409);
    const sent = await asAdmin('POST', `/v1/insure/claims/${claimId}/submit`, {
      actor: 'Fin Ance',
    });
    expect(sent.body).toMatchObject({ status: 'submitted', claimedMinor: 5000 });
    const cover = await asAdmin('GET', `/v1/insure/covers/${coverId}`);
    expect(cover.body).toMatchObject({ usedMinor: 5000, leftMinor: 45_000 });
    expect((await events('claim.submitted')).slice(-1)[0]!.payload).toMatchObject({
      claim_id: claimId,
      claimed_minor: 5000,
      actor: 'Fin Ance',
    });
  });

  it("records the provider's answer and the payment, each once", async () => {
    const tooMuch = await asAdmin('POST', `/v1/insure/claims/${claimId}/decide`, {
      answer: 'accepted',
      agreed_minor: 5001,
      provider_reference: 'CLM-77',
    });
    expect(tooMuch.status).toBe(400);
    const noFigure = await asAdmin('POST', `/v1/insure/claims/${claimId}/decide`, {
      answer: 'accepted',
      provider_reference: 'CLM-77',
    });
    expect(noFigure.status).toBe(400);

    const yes = await asAdmin('POST', `/v1/insure/claims/${claimId}/decide`, {
      answer: 'accepted',
      agreed_minor: 4000,
      provider_reference: 'CLM-77',
      actor: 'Fin Ance',
    });
    expect(yes.body).toMatchObject({
      status: 'accepted',
      agreedMinor: 4000,
      providerReference: 'CLM-77',
    });
    expect((await events('claim.decided')).slice(-1)[0]!.payload).toMatchObject({
      claim_id: claimId,
      answer: 'accepted',
      agreed_minor: 4000,
      claimed_minor: 5000,
      provider_reference: 'CLM-77',
      actor: 'Fin Ance',
    });
    // What was agreed, not what was asked, now counts against the limit.
    expect((await asAdmin('GET', `/v1/insure/covers/${coverId}`)).body.usedMinor).toBe(
      4000,
    );

    expect(
      (await asAdmin('POST', `/v1/insure/claims/${claimId}/paid`, { paid_minor: 4001 }))
        .status,
    ).toBe(400);
    const paid = await asAdmin('POST', `/v1/insure/claims/${claimId}/paid`, {});
    expect(paid.body).toMatchObject({ status: 'paid', paidMinor: 4000 });
    expect((await asAdmin('POST', `/v1/insure/claims/${claimId}/paid`, {})).status).toBe(
      409,
    );
    expect(
      (await asAdmin('POST', `/v1/insure/claims/${claimId}/withdraw`, {})).status,
    ).toBe(409);

    // A payment under a guarantee is not money the failure gave back.
    const losses = await asAdmin('GET', '/v1/losses');
    const loss = losses.body.losses.find((l: { id: string }) => l.id === lossId);
    expect(loss).toMatchObject({ recoveredMinor: 1000, netMinor: 7000 });
  });

  it('has a signed file a provider can check without Riskbound', async () => {
    const res = await asAdmin('GET', `/v1/insure/claims/${claimId}/file`);
    expect(res.status).toBe(200);
    const signed = res.body as SignedPack<ClaimFile>;
    const file = signed.pack;
    expect(file).toMatchObject({
      format: 'riskbound-claim-file',
      supported: true,
      claim: {
        id: claimId,
        status: 'paid',
        claimed_minor: 5000,
        agreed_minor: 4000,
        paid_minor: 4000,
        provider_reference: 'CLM-77',
      },
      cover: { id: coverId, terms: { provider: 'Example Mutual', excess_minor: 500 } },
      loss: { id: lossId, amount_minor: 8000, recovered_minor: 1000, net_minor: 7000 },
      action: {
        decision_id: decisionId,
        agent: 'support-bot',
        tool: 'refund',
        amount_minor: 8000,
        outcome: 'allow',
        agent_proven: false,
      },
      record: { ok: true, fully_signed: true },
    });
    expect(file.loss.source).toContain('not audited');
    expect(file.disclaimer).toContain('does not decide a claim');
    // The whole story of the action, as signed.
    expect(file.events.map((e) => e.type)).toEqual([
      'decision.made',
      'loss.recorded',
      'claim.opened',
      'claim.submitted',
      'claim.decided',
      'claim.paid',
    ]);
    expect(file.events.every((e) => e.decision_id === decisionId)).toBe(true);
    expect(file.keys).toHaveLength(1);
    // Neither note is in it.
    expect(JSON.stringify(signed)).not.toContain('jo@example.com');
    expect(JSON.stringify(signed)).not.toContain('Sam');

    expect(verifyClaimFile(signed)).toMatchObject({
      ok: true,
      events: { checked: 6, unsigned: 0, bad: [] },
    });
    // With the key fetched another way.
    const keys = await asAdmin('GET', '/v1/events/keys');
    expect(verifyClaimFile(signed, keys.body.keys[0].publicKeyPem).ok).toBe(true);

    // A changed figure, and a changed event, both show.
    const figure = structuredClone(signed);
    figure.pack.claim.agreed_minor = 5000;
    expect(verifyClaimFile(figure)).toMatchObject({
      ok: false,
      problem: 'digest_mismatch',
    });
    const event = structuredClone(signed);
    event.pack.events[0]!.payload.outcome = 'block';
    const checked = verifyClaimFile(event);
    expect(checked.ok).toBe(false);
    expect(checked.events.bad).toEqual([event.pack.events[0]!.seq]);
  });

  it('checks with the one-file script, alone and against the evidence export', async () => {
    const text = JSON.stringify(
      (await asAdmin('GET', `/v1/insure/claims/${claimId}/file`)).body,
    );
    const keys = await asAdmin('GET', '/v1/events/keys');
    const key = createPublicKey(keys.body.keys[0].publicKeyPem);
    expect(checkWithScript(text, [key])).toMatchObject({
      ok: true,
      claimId,
      status: 'paid',
      claimedMinor: 5000,
      supported: true,
      failedChecks: [],
      recordOk: true,
      events: 6,
      evidenceChecked: false,
    });
    // Tied to the export: every event in the file is in the log.
    const exported = await fetch(`${h.baseUrl}/v1/events/export`, {
      headers: { authorization: `Bearer ${h.adminKey}` },
    });
    const evidence = await exported.text();
    expect(checkWithScript(text, [key], { evidence })).toMatchObject({
      ok: true,
      evidenceChecked: true,
    });
    const cut = evidence
      .split('\n')
      .filter((l) => !l.includes('"claim.paid"'))
      .join('\n');
    expect(checkWithScript(text, [key], { evidence: cut })).toMatchObject({
      ok: false,
      problem: 'event_not_in_export',
    });

    // The key inside the file is not trusted: another key fails.
    const other = generateKeyPairSync('ed25519').publicKey;
    expect(checkWithScript(text, [other])).toMatchObject({
      ok: false,
      problem: 'bad_signature',
    });
    // An event changed, with the file signed again by nobody.
    const changed = JSON.parse(text) as SignedPack<ClaimFile>;
    changed.pack.events[1]!.payload.amount_minor = 1;
    expect(checkWithScript(JSON.stringify(changed), [key])).toMatchObject({
      ok: false,
      problem: 'digest_mismatch',
    });
  });

  it('is in the feed with no amount', async () => {
    const feed = await asAdmin('GET', '/v1/feed?category=cover&limit=100');
    const types = feed.body.items.map((i: { type: string }) => i.type);
    expect(types).toEqual(
      expect.arrayContaining(['cover.activated', 'claim.opened', 'claim.paid']),
    );
    const decided = feed.body.items.find(
      (i: { type: string }) => i.type === 'claim.decided',
    );
    expect(decided).toMatchObject({
      category: 'cover',
      summary: "The provider's answer to a claim was recorded as accepted by Fin Ance",
      detail: { claim_id: claimId, answer: 'accepted' },
    });
    expect(JSON.stringify(feed.body)).not.toContain('4000');
    expect(JSON.stringify(feed.body)).not.toContain('CLM-77');
  });
});

describe('a claim the record does not support', () => {
  it('says why, claims nothing and is not sent', async () => {
    await coverFor('GBP');
    const blocked = await decide(60_000, 'GBP');
    expect(blocked.body.outcome).toBe('block');
    const res = await asAdmin('POST', '/v1/insure/claims', {
      loss_id: await lossOn(blocked.body.id, 60_000),
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ supported: false, claimedMinor: 0 });
    const failed = res.body.checks.filter((c: { passed: boolean }) => !c.passed);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ check: 'cleared_to_run' });
    expect(failed[0].detail).toContain('not cleared to run');

    const sent = await asAdmin('POST', `/v1/insure/claims/${res.body.id}/submit`, {});
    expect(sent.status).toBe(409);
    expect(sent.body.message).toContain('does not support this claim');
    expect((await asAdmin('GET', `/v1/insure/claims/${res.body.id}`)).body.status).toBe(
      'open',
    );
  });

  it('fails on a loss that does not clear the excess, until the loss is put right', async () => {
    const allowed = await decide(900, 'GBP');
    const lossId = await lossOn(allowed.body.id, 900, 500);
    const res = await asAdmin('POST', '/v1/insure/claims', { loss_id: lossId });
    expect(res.body.supported).toBe(false);
    expect(
      res.body.checks.find((c: { check: string }) => c.check === 'loss_over_excess')
        .passed,
    ).toBe(false);
    // Less came back than first thought. The checks run again on sending.
    await asAdmin('POST', `/v1/losses/${lossId}`, { recovered_minor: 0 });
    const sent = await asAdmin('POST', `/v1/insure/claims/${res.body.id}/submit`, {});
    expect(sent.body).toMatchObject({
      status: 'submitted',
      supported: true,
      claimedMinor: 400,
    });
    // Withdrawn, the loss can be claimed for again.
    const back = await asAdmin('POST', `/v1/insure/claims/${res.body.id}/withdraw`, {});
    expect(back.body.status).toBe('withdrawn');
    expect((await events('claim.withdrawn')).slice(-1)[0]!.payload).toMatchObject({
      was: 'submitted',
    });
    expect((await asAdmin('POST', '/v1/insure/claims', { loss_id: lossId })).status).toBe(
      201,
    );
  });
});

describe('the conditions of a cover', () => {
  it('holds a claim to an agent whose name was proven by its key', async () => {
    const cover = await coverFor('JPY', { requires_proven_agent: true });
    const bound = await asAdmin('POST', '/v1/keys', {
      name: 'support, bound',
      role: 'agent',
      agents: ['support-bot'],
    });
    const stated = await decide(4000, 'JPY');
    const proven = await decide(4500, 'JPY', bound.body.key);
    expect(proven.body.outcome).toBe('allow');

    const weak = await asAdmin('POST', '/v1/insure/claims', {
      loss_id: await lossOn(stated.body.id, 4000),
    });
    expect(weak.body.supported).toBe(false);
    expect(
      weak.body.checks.find((c: { check: string }) => c.check === 'agent_proven'),
    ).toMatchObject({ passed: false });
    const strong = await asAdmin('POST', '/v1/insure/claims', {
      loss_id: await lossOn(proven.body.id, 4500),
    });
    expect(strong.body).toMatchObject({ supported: true, claimedMinor: 4000 });

    // The statement counts only what the conditions cover.
    const statement = await asAdmin('GET', `/v1/insure/covers/${cover.id}/statement`);
    expect(statement.body.pack.totals).toMatchObject({ actions: 1, moved_minor: 4500 });
    expect(statement.body.pack.counted).toContain('proven by its key');
  });

  it('stops paying at the term limit', async () => {
    await coverFor('SEK', {
      per_action_limit_minor: 3000,
      term_limit_minor: 3000,
      excess_minor: 0,
    });
    const one = await decide(3000, 'SEK');
    const two = await decide(3000, 'SEK');
    const first = await asAdmin('POST', '/v1/insure/claims', {
      loss_id: await lossOn(one.body.id, 3000),
    });
    const second = await asAdmin('POST', '/v1/insure/claims', {
      loss_id: await lossOn(two.body.id, 3000),
    });
    // Both are supported while neither has been sent.
    expect(second.body).toMatchObject({ supported: true, claimedMinor: 3000 });
    expect(
      (await asAdmin('POST', `/v1/insure/claims/${first.body.id}/submit`, {})).body
        .status,
    ).toBe('submitted');
    const late = await asAdmin('POST', `/v1/insure/claims/${second.body.id}/submit`, {});
    expect(late.status).toBe(409);
    expect(late.body.message).toContain('term limit is used up');
    // Declined, the first gives the limit back.
    await asAdmin('POST', `/v1/insure/claims/${first.body.id}/decide`, {
      answer: 'declined',
      provider_reference: 'CLM-9',
    });
    expect(
      (await asAdmin('POST', `/v1/insure/claims/${second.body.id}/submit`, {})).body,
    ).toMatchObject({ status: 'submitted', claimedMinor: 3000 });
  });

  it('ends from now, and still takes claims for what ran while it was in force', async () => {
    const cover = await coverFor('NOK');
    const during = await decide(2000, 'NOK');
    const ended = await asAdmin('POST', `/v1/insure/covers/${cover.id}/end`, {
      actor: 'Fin Ance',
    });
    expect(ended.body).toMatchObject({ status: 'ended', endedBy: 'Fin Ance' });
    expect((await events('cover.ended')).slice(-1)[0]!.payload).toMatchObject({
      cover_id: cover.id,
      terms_digest: cover.termsDigest,
    });
    expect((await asAdmin('POST', `/v1/insure/covers/${cover.id}/end`, {})).status).toBe(
      409,
    );
    const after = await decide(2000, 'NOK');

    expect(
      (
        await asAdmin('POST', '/v1/insure/claims', {
          loss_id: await lossOn(during.body.id, 2000),
        })
      ).body,
    ).toMatchObject({ supported: true, claimedMinor: 1500 });
    expect(
      (
        await asAdmin('POST', '/v1/insure/claims', {
          loss_id: await lossOn(after.body.id, 2000),
        })
      ).status,
    ).toBe(409);
    // Another cover can follow it.
    await coverFor('NOK');
  });
});
