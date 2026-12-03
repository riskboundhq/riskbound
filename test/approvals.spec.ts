import { setup } from './helpers';

describe('approvals', () => {
  it('approving lets the action run', async () => {
    const t = await setup();
    const d = await t.refund(48_000);
    await t.approvals.resolve(t.tenantId, d.approval!.id, {
      approve: true,
      resolvedBy: 'dana@finance',
    });
    const after = await t.decisions.get(t.tenantId, d.id);
    expect(after.status).toBe('approved');
    expect(after.approval?.status).toBe('approved');

    const done = await t.decisions.reportResult(t.tenantId, d.id, { status: 'executed' });
    expect(done.status).toBe('executed');
  });

  it('rejecting stops it, and it cannot report a result', async () => {
    const t = await setup();
    const d = await t.refund(48_000);
    await t.approvals.resolve(t.tenantId, d.approval!.id, {
      approve: false,
      resolvedBy: 'dana@finance',
      note: 'customer already refunded',
    });
    expect((await t.decisions.get(t.tenantId, d.id)).status).toBe('rejected');
    await expect(
      t.decisions.reportResult(t.tenantId, d.id, { status: 'executed' }),
    ).rejects.toThrow(/cannot report a result/);
  });

  it('an approval nobody answers becomes a refusal', async () => {
    const t = await setup();
    const d = await t.refund(48_000);
    t.advance(901);
    const after = await t.decisions.get(t.tenantId, d.id);
    expect(after.status).toBe('expired');
    expect(after.approval?.status).toBe('expired');
  });

  it('approving too late is refused, and the expiry is recorded', async () => {
    const t = await setup();
    const d = await t.refund(48_000);
    t.advance(901);
    await expect(
      t.approvals.resolve(t.tenantId, d.approval!.id, {
        approve: true,
        resolvedBy: 'dana',
      }),
    ).rejects.toThrow(/expired/);
    expect((await t.decisions.get(t.tenantId, d.id)).status).toBe('expired');
  });

  it('an approval can be resolved only once', async () => {
    const t = await setup();
    const d = await t.refund(48_000);
    const id = d.approval!.id;
    await t.approvals.resolve(t.tenantId, id, { approve: true, resolvedBy: 'dana' });
    await expect(
      t.approvals.resolve(t.tenantId, id, { approve: false, resolvedBy: 'sam' }),
    ).rejects.toThrow(/already approved/);
  });

  it('lists what is waiting, oldest first', async () => {
    const t = await setup();
    await t.refund(20_000);
    t.advance(5);
    await t.refund(30_000);
    const pending = await t.approvals.listPending(t.tenantId);
    expect(pending.map((p) => p.params.amount_minor)).toEqual([20_000, 30_000]);
  });

  it('shows a request whose time ran out as expired in the decision log', async () => {
    const t = await setup();
    const d = await t.refund(20_000);
    t.advance(901);
    const [row] = await t.decisions.listRecent(t.tenantId, { limit: 5 });
    expect(row).toMatchObject({ id: d.id, status: 'expired' });
  });

  it('leaves out a request whose time ran out: no one can answer it', async () => {
    const t = await setup();
    await t.refund(20_000);
    t.advance(901); // past the 900 s approval window
    await t.refund(30_000);
    const pending = await t.approvals.listPending(t.tenantId);
    expect(pending.map((p) => p.params.amount_minor)).toEqual([30_000]);
  });
});
