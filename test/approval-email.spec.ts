import { eq } from 'drizzle-orm';
import { events } from '../src/db/schema';
import {
  AllApprovalNotifiers,
  APPROVAL_EMAILS_AN_HOUR,
  ApprovalEmailSettings,
  InBackground,
  OperatorMailApprovalNotifier,
} from '../src/modules/approvals/approval-email';
import type {
  ApprovalNotifier,
  ApprovalRequest,
} from '../src/modules/approvals/notifier';
import { DecisionsService } from '../src/modules/decisions/decisions.service';
import { InMemoryRateLimiter } from '../src/modules/limits/rate-limiter';
import { setup, type Setup } from './helpers';

// Email for an action that waits for a person (docs/adr/0035). On a hosted
// service each held action is handed to the operator's receiver, which
// sends the email. These tests stand in for the receiver.

function receiver() {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const state = { status: 200 };
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response('{}', { status: state.status });
  }) as unknown as typeof fetch;
  const bodies = () => calls.map((c) => JSON.parse(c.init.body as string));
  return { calls, bodies, state, fetch: fake };
}

const mailer = (t: Setup, r: ReturnType<typeof receiver>) =>
  new OperatorMailApprovalNotifier(
    t.appDb,
    {
      url: 'https://site.example.com/api/usage-alert',
      secret: 'o'.repeat(40),
      fetch: r.fetch,
    },
    new InMemoryRateLimiter(t.clock),
    t.clock,
  );

// The same pipeline as the helpers', telling `notifier` about held actions.
const pipeline = (t: Setup, notifier: ApprovalNotifier) =>
  new DecisionsService({
    db: t.appDb,
    policies: t.policies,
    limiter: new InMemoryRateLimiter(t.clock),
    notifier,
    clock: t.clock,
    approvalTtlSeconds: 900,
    eventLog: t.eventLog,
  });

const hold = (
  decisions: DecisionsService,
  t: Setup,
  extra: Record<string, unknown> = {},
) =>
  decisions.decide(t.tenantId, {
    agent: 'support-bot',
    tool: 'refund',
    params: { amount_minor: 48_000, currency: 'USD', ...extra },
  });

// The address the organisation's invite went to, and another organisation's.
const invited = (t: Setup, email = 'dana@customer.example') =>
  t.client.query(
    `insert into site.invites (token_hash, email, company, expires_at, accepted_at, tenant_id)
     values ($2, $3, 'Test', now() + interval '1 day', now(), $1),
            ($4, 'sam@other.example', 'Other', now() + interval '1 day', now(), gen_random_uuid())`,
    [t.tenantId, `h-${email}`, email, `o-${email}`],
  );

describe('an action that waits for a person is emailed', () => {
  it('hands the request to the receiver with who to tell, and nothing private', async () => {
    const t = await setup();
    const r = receiver();
    const decisions = pipeline(t, mailer(t, r));

    // No address on record: nothing is sent anywhere, and the action is held.
    const first = await hold(decisions, t);
    expect(first.outcome).toBe('ask_human');
    expect(r.calls).toEqual([]);

    await invited(t);
    const second = await hold(decisions, t, {
      order_id: 'ord_2291',
      customer_note: 'please call Dana on 555-0100',
    });
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.url).toBe('https://site.example.com/api/usage-alert');
    expect(r.calls[0]!.init.redirect).toBe('error');
    expect((r.calls[0]!.init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${'o'.repeat(40)}`,
    );
    expect(r.bodies()[0]).toEqual({
      type: 'approval.requested',
      tenant_id: t.tenantId,
      name: 'Test',
      to: ['dana@customer.example'],
      approval_id: second.approval!.id,
      decision_id: second.id,
      agent: 'support-bot',
      tool: 'refund',
      reasons: ['refund-needs-approval'],
      amount_minor: 48_000,
      currency: 'USD',
      expires_at: second.approval!.expiresAt,
      // The first request is still waiting too.
      waiting: 2,
    });
    // The amount is there for the person to judge. Nothing else from the
    // action is: an order id or a note stays out of an inbox.
    const sent = r.calls[0]!.init.body as string;
    expect(sent).not.toContain('ord_2291');
    expect(sent).not.toContain('555-0100');
  });

  it('goes to the addresses the organisation set, or nowhere when it is turned off', async () => {
    const t = await setup();
    const r = receiver();
    const decisions = pipeline(t, mailer(t, r));
    const settings = new ApprovalEmailSettings(t.appDb, t.clock, t.eventLog, true);
    await invited(t);

    expect(await settings.get(t.tenantId)).toEqual({
      available: true,
      enabled: true,
      addresses: [],
      defaultAddress: 'dana@customer.example',
    });

    const saved = await settings.set(
      t.tenantId,
      {
        enabled: true,
        addresses: [
          ' Finance@Customer.example ',
          'finance@customer.example',
          'oncall@customer.example',
        ],
      },
      'dana',
    );
    // Tidied, and the same address twice is one address.
    expect(saved.addresses).toEqual([
      'finance@customer.example',
      'oncall@customer.example',
    ]);
    await hold(decisions, t);
    expect(r.bodies()[0].to).toEqual([
      'finance@customer.example',
      'oncall@customer.example',
    ]);

    await settings.set(
      t.tenantId,
      { enabled: false, addresses: saved.addresses },
      'dana',
    );
    const held = await hold(decisions, t);
    // Still held, and still on the Approvals page: only the email stops.
    expect(held.outcome).toBe('ask_human');
    expect(r.calls).toHaveLength(1);
    expect(await t.approvals.listPending(t.tenantId)).toHaveLength(2);

    await expect(
      settings.set(
        t.tenantId,
        {
          enabled: true,
          addresses: ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `${n}@x.example`),
        },
        'dana',
      ),
    ).rejects.toThrow(/At most 5/);
  });

  it('records a change of the setting, with how many addresses and not the addresses', async () => {
    const t = await setup();
    const settings = new ApprovalEmailSettings(t.appDb, t.clock, t.eventLog, true);
    await settings.set(
      t.tenantId,
      { enabled: false, addresses: ['finance@customer.example'] },
      'dana',
    );

    const [event] = await t.db
      .select()
      .from(events)
      .where(eq(events.type, 'approvals.settings_changed'));
    expect(event!.payload).toEqual({
      actor: 'dana',
      email: { enabled: false, addresses: 1 },
      previous_email: { enabled: true, addresses: 0 },
    });
    expect(JSON.stringify(event!.payload)).not.toContain('finance@');
    expect((await t.evidence.verify(t.tenantId)).ok).toBe(true);
  });

  it('stops at twenty emails an hour for one organisation, and starts again the next hour', async () => {
    const t = await setup();
    await t.agents.register(t.tenantId, { key: 'busy-bot', name: 'Busy bot' });
    const r = receiver();
    const decisions = pipeline(t, mailer(t, r));
    await invited(t);
    const ask = () =>
      decisions.decide(t.tenantId, {
        agent: 'busy-bot',
        tool: 'refund',
        params: { amount_minor: 48_000, currency: 'USD' },
      });

    for (let i = 0; i < APPROVAL_EMAILS_AN_HOUR + 5; i += 1) await ask();
    expect(r.calls).toHaveLength(APPROVAL_EMAILS_AN_HOUR);
    // Every request is held all the same.
    expect(await t.approvals.listPending(t.tenantId)).toHaveLength(
      APPROVAL_EMAILS_AN_HOUR + 5,
    );

    t.advance(3601);
    await ask();
    expect(r.calls).toHaveLength(APPROVAL_EMAILS_AN_HOUR + 1);
    // The earlier requests ran out after fifteen minutes: one is waiting.
    expect(r.bodies().at(-1).waiting).toBe(1);
  });

  it('never changes or fails a decision when the receiver is down', async () => {
    const t = await setup();
    const r = receiver();
    r.state.status = 503;
    const decisions = pipeline(t, mailer(t, r));
    await invited(t);

    const held = await hold(decisions, t);
    expect(held).toMatchObject({ outcome: 'ask_human', status: 'pending_approval' });
    expect(r.calls).toHaveLength(1);
    expect(await t.approvals.listPending(t.tenantId)).toHaveLength(1);
  });

  it('is sent only for an action that waits, never for one that is allowed or blocked', async () => {
    const t = await setup();
    const r = receiver();
    const decisions = pipeline(t, mailer(t, r));
    await invited(t);
    await decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 4_000, currency: 'USD' },
    });
    await decisions.decide(t.tenantId, {
      agent: 'support-bot',
      tool: 'refund',
      params: { amount_minor: 90_000, currency: 'USD' },
    });
    expect(r.calls).toEqual([]);
  });
});

describe('telling more than one place', () => {
  const request: ApprovalRequest = {
    tenantId: '00000000-0000-4000-8000-000000000001',
    approvalId: '00000000-0000-4000-8000-000000000002',
    decisionId: '00000000-0000-4000-8000-000000000003',
    agent: 'support-bot',
    tool: 'refund',
    params: {},
    reasons: ['refund-needs-approval'],
    expiresAt: new Date('2026-12-01T10:15:00.000Z'),
  };

  it('does not make the agent wait for the email', async () => {
    let finish!: () => void;
    const errors: unknown[] = [];
    const slow: ApprovalNotifier = {
      notify: () => new Promise<void>((resolve) => (finish = resolve)),
    };
    const failing: ApprovalNotifier = {
      notify: async () => {
        throw new Error('mail is down');
      },
    };
    // Returns at once, while the email is still on its way.
    await new InBackground(slow).notify(request);
    finish();
    // A failure is noted and goes no further.
    await new InBackground(failing, (err) => errors.push(err)).notify(request);
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toHaveLength(1);
  });

  it('tells every notifier, and one that fails does not stop the others', async () => {
    const told: string[] = [];
    const all = new AllApprovalNotifiers([
      { notify: async () => void told.push('slack') },
      {
        notify: async () => {
          throw new Error('mail is down');
        },
      },
      { notify: async () => void told.push('log') },
    ]);
    await expect(all.notify(request)).rejects.toThrow('mail is down');
    expect(told).toEqual(['slack', 'log']);
  });
});
