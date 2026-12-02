import { tenants } from '../src/db/schema';
import { runWithTenant } from '../src/db/tenant-scope';
import { setup } from './helpers';

describe('API keys and tenant separation', () => {
  it('verifies a key it issued and nothing else', async () => {
    const t = await setup();
    const issued = await t.apiKeys.create(t.tenantId, 'ci', 'agent');
    expect(issued.key.startsWith('rb_agent_')).toBe(true);

    expect(await t.apiKeys.verify(issued.key)).toMatchObject({
      tenantId: t.tenantId,
      role: 'agent',
    });
    expect(await t.apiKeys.verify(issued.key + 'x')).toBeNull();
    expect(await t.apiKeys.verify('not-a-key')).toBeNull();
  });

  it('refuses a revoked key', async () => {
    const t = await setup();
    const issued = await t.apiKeys.create(t.tenantId, 'ci', 'admin');
    await t.apiKeys.revoke(t.tenantId, issued.id);
    expect(await t.apiKeys.verify(issued.key)).toBeNull();
  });

  it("keeps one tenant out of another tenant's decisions and approvals", async () => {
    const t = await setup();
    const [other] = await t.db.insert(tenants).values({ name: 'Other' }).returning();
    const d = await t.refund(48_000);

    // Each call runs as the other tenant, as a request with its key would.
    const asOther = <T>(fn: () => Promise<T>) => runWithTenant(other!.id, fn);
    await expect(asOther(() => t.decisions.get(other!.id, d.id))).rejects.toThrow(
      /not found/,
    );
    await expect(
      asOther(() =>
        t.approvals.resolve(other!.id, d.approval!.id, {
          approve: true,
          resolvedBy: 'x',
        }),
      ),
    ).rejects.toThrow(/not found/);
    expect(await asOther(() => t.approvals.listPending(other!.id))).toEqual([]);
    // The other tenant has no agents, so the same request is blocked there.
    const theirs = await asOther(() =>
      t.decisions.decide(other!.id, {
        agent: 'support-bot',
        tool: 'refund',
        params: { amount_minor: 100 },
      }),
    );
    expect(theirs.reasons).toEqual(['unknown_agent']);
  });
});
