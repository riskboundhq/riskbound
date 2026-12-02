import { setup } from './helpers';

// Each test is one row of the expected-behaviour table in
// docs/use-case-refunds.md.
describe('decision pipeline: refunds by a support agent', () => {
  it('refund $40: allow', async () => {
    const t = await setup();
    const d = await t.refund(4_000);
    expect(d.outcome).toBe('allow');
    expect(d.status).toBe('allowed');
    expect(d.reasons).toEqual(['refund-small']);
    expect(d.policyVersion).toBe(1);
    expect(d.approval).toBeNull();
  });

  it('refund $480: ask a human, open an approval, tell someone', async () => {
    const t = await setup();
    const d = await t.refund(48_000);
    expect(d.outcome).toBe('ask_human');
    expect(d.status).toBe('pending_approval');
    expect(d.approval?.status).toBe('pending');
    expect(t.notifier.sent).toHaveLength(1);
    expect(t.notifier.sent[0]).toMatchObject({ agent: 'support-bot', tool: 'refund' });
  });

  it('refund $900: block, with the hard cap as the reason', async () => {
    const t = await setup();
    const d = await t.refund(90_000);
    expect(d.outcome).toBe('block');
    expect(d.reasons).toEqual(['refund-hard-cap']);
  });

  it('blocks once the daily spending cap would be passed', async () => {
    const t = await setup();
    // 20 refunds of $99 = $1,980 of the $2,000 cap.
    for (let i = 0; i < 20; i++) expect((await t.refund(9_900)).outcome).toBe('allow');
    const over = await t.refund(4_000);
    expect(over.outcome).toBe('block');
    expect(over.reasons).toEqual(['spend_cap']);
    // A refund that still fits is fine.
    expect((await t.refund(2_000)).outcome).toBe('allow');
  });

  it('counts refunds waiting for approval against the cap', async () => {
    const t = await setup();
    for (let i = 0; i < 4; i++)
      expect((await t.refund(48_000)).outcome).toBe('ask_human');
    // $1,920 is reserved by pending approvals, so $100 more does not fit.
    expect((await t.refund(10_000)).reasons).toEqual(['spend_cap']);
  });

  it('blocks the 31st action in a minute, and recovers in the next minute', async () => {
    const t = await setup();
    for (let i = 0; i < 30; i++) expect((await t.refund(100)).outcome).toBe('allow');
    const over = await t.refund(100);
    expect(over.outcome).toBe('block');
    expect(over.reasons).toEqual(['rate_limited']);
    t.advance(61);
    expect((await t.refund(100)).outcome).toBe('allow');
  });

  it('blocks a paused agent and allows it again once resumed', async () => {
    const t = await setup();
    await t.agents.setStatus(t.tenantId, 'support-bot', 'paused', 'on-call');
    expect((await t.refund(4_000)).reasons).toEqual(['agent_paused']);
    await t.agents.setStatus(t.tenantId, 'support-bot', 'active', 'on-call');
    expect((await t.refund(4_000)).outcome).toBe('allow');
  });

  it('never reactivates a killed agent', async () => {
    const t = await setup();
    await t.agents.setStatus(t.tenantId, 'support-bot', 'killed', 'on-call');
    expect((await t.refund(4_000)).reasons).toEqual(['agent_killed']);
    await expect(
      t.agents.setStatus(t.tenantId, 'support-bot', 'active', 'on-call'),
    ).rejects.toThrow(/cannot be reactivated/);
  });

  it('blocks everything while the tenant kill switch is on', async () => {
    const t = await setup();
    await t.agents.setKillSwitch(t.tenantId, true, 'on-call', 'incident');
    expect((await t.refund(4_000)).reasons).toEqual(['kill_switch']);
    await t.agents.setKillSwitch(t.tenantId, false, 'on-call');
    expect((await t.refund(4_000)).outcome).toBe('allow');
  });

  it('blocks an agent that is not registered', async () => {
    const t = await setup();
    const d = await t.decisions.decide(t.tenantId, {
      agent: 'ghost',
      tool: 'refund',
      params: { amount_minor: 100 },
    });
    expect(d.reasons).toEqual(['unknown_agent']);
  });

  it('blocks when no policy is active', async () => {
    const t = await setup({ withPolicy: false });
    expect((await t.refund(100)).reasons).toEqual(['no_active_policy']);
  });

  it('rejects an amount that is not a whole number of minor units', async () => {
    const t = await setup();
    await expect(t.refund(48.5)).rejects.toThrow(/minor units/);
  });

  it('returns the first answer when the same idempotency key is sent again', async () => {
    const t = await setup();
    const input = {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 4_000 },
      idempotencyKey: 'order-2291-refund',
    };
    const first = await t.decisions.decide(t.tenantId, input);
    const second = await t.decisions.decide(t.tenantId, input);
    expect(second.id).toBe(first.id);
  });

  it('still records the decision when the notifier fails', async () => {
    const t = await setup();
    t.notifier.failNext = true;
    const d = await t.refund(48_000);
    expect(d.status).toBe('pending_approval');
    expect(await t.approvals.listPending(t.tenantId)).toHaveLength(1);
  });

  it('accepts a result only for an action that was allowed or approved', async () => {
    const t = await setup();
    const allowed = await t.refund(4_000);
    const done = await t.decisions.reportResult(t.tenantId, allowed.id, {
      status: 'executed',
    });
    expect(done.status).toBe('executed');

    const blocked = await t.refund(90_000);
    await expect(
      t.decisions.reportResult(t.tenantId, blocked.id, { status: 'executed' }),
    ).rejects.toThrow(/cannot report a result/);
  });

  it('does not count a failed action against the daily cap', async () => {
    const t = await setup();
    const d = await t.refund(10_000);
    await t.decisions.reportResult(t.tenantId, d.id, {
      status: 'failed',
      detail: 'declined',
    });
    // The full $2,000 is still available: 20 more refunds of $100 fit.
    for (let i = 0; i < 20; i++) expect((await t.refund(10_000)).outcome).toBe('allow');
  });
});
