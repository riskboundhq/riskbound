import { asc, eq } from 'drizzle-orm';
import { events } from '../src/db/schema';
import { GENESIS_HASH } from '../src/modules/decisions/event-log';
import { setup } from './helpers';

describe('evidence log', () => {
  it('records every step as a chained event', async () => {
    const t = await setup();
    const d = await t.refund(48_000);
    await t.approvals.resolve(t.tenantId, d.approval!.id, {
      approve: true,
      resolvedBy: 'dana',
    });
    await t.decisions.reportResult(t.tenantId, d.id, { status: 'executed' });
    await t.agents.setKillSwitch(t.tenantId, true, 'on-call', 'drill');

    const rows = await t.db
      .select()
      .from(events)
      .where(eq(events.tenantId, t.tenantId))
      .orderBy(asc(events.seq));

    expect(rows.map((r) => r.type)).toEqual([
      'policy.activated',
      'decision.made',
      'approval.resolved',
      'decision.result',
      'tenant.kill_switch_changed',
    ]);
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(rows[0]!.prevHash).toBe(GENESIS_HASH);
    rows.slice(1).forEach((row, i) => expect(row.prevHash).toBe(rows[i]!.hash));

    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: true,
      checked: 5,
      brokenAtSeq: null,
    });
  });

  it('detects an event that was edited afterwards', async () => {
    const t = await setup();
    await t.refund(4_000);
    await t.refund(90_000);

    // Rewrite history: turn the blocked refund into an allowed one.
    await t.db
      .update(events)
      .set({ payload: { outcome: 'allow', tampered: true } })
      .where(eq(events.seq, 3));

    expect(await t.evidence.verify(t.tenantId)).toMatchObject({
      ok: false,
      brokenAtSeq: 3,
      problem: 'chain',
    });
  });

  it('detects an event that was removed', async () => {
    const t = await setup();
    await t.refund(4_000);
    await t.refund(5_000);
    await t.db.delete(events).where(eq(events.seq, 2));
    expect((await t.evidence.verify(t.tenantId)).ok).toBe(false);
  });
});
