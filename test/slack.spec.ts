import { and, eq } from 'drizzle-orm';
import { events } from '../src/db/schema';
import type { ApprovalRequest } from '../src/modules/approvals/notifier';
import {
  APPROVE_ACTION,
  DENY_ACTION,
  SlackInteractiveNotifier,
  approvalMessage,
} from '../src/modules/slack/slack-notifier';
import {
  slackSignature,
  verifySlackSignature,
} from '../src/modules/slack/slack-signature';
import { SlackService } from '../src/modules/slack/slack.service';
import { FakeSlackApi, RecordingNotifier, setup } from './helpers';

const SECRET = 'test-signing-secret';
const TEAM = 'T0TEAM';
const CHANNEL = 'C0APPROVALS';
const RESPONSE_URL = 'https://hooks.slack.com/actions/T0TEAM/1/abc';

async function slackSetup() {
  const t = await setup();
  const api = new FakeSlackApi();
  const slack = new SlackService({
    db: t.db,
    clock: t.clock,
    eventLog: t.eventLog,
    approvals: t.approvals,
    api,
    signingSecret: SECRET,
  });
  await slack.setSettings(t.tenantId, { teamId: TEAM, channelId: CHANNEL }, 'admin');
  await slack.setApprover(
    t.tenantId,
    { slackUserId: 'U0DANA', approver: 'dana@finance' },
    'admin',
  );

  // A press as Slack would send it, signed unless told otherwise.
  const press = async (
    approvalId: string,
    options: {
      action?: string;
      user?: string;
      team?: string;
      tenantId?: string;
      secret?: string;
      ageSeconds?: number;
    } = {},
  ) => {
    const payload = {
      type: 'block_actions',
      user: { id: options.user ?? 'U0DANA' },
      team: { id: options.team ?? TEAM },
      response_url: RESPONSE_URL,
      message: { text: 'Approval needed' },
      actions: [
        {
          action_id: options.action ?? APPROVE_ACTION,
          value: JSON.stringify({
            tenant_id: options.tenantId ?? t.tenantId,
            approval_id: approvalId,
          }),
        },
      ],
    };
    const rawBody = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
    const timestamp = String(
      Math.floor(t.clock().getTime() / 1000) - (options.ageSeconds ?? 0),
    );
    return slack.handleInteraction({
      rawBody,
      timestamp,
      signature: slackSignature(options.secret ?? SECRET, timestamp, rawBody),
    });
  };
  return { ...t, api, slack, press };
}

const resolvedEvent = async (
  t: Awaited<ReturnType<typeof slackSetup>>,
  decisionId: string,
) => {
  const [row] = await t.db
    .select()
    .from(events)
    .where(and(eq(events.decisionId, decisionId), eq(events.type, 'approval.resolved')));
  return row;
};

describe('Slack signature', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const ts = String(now.getTime() / 1000);

  it('accepts a correct signature and refuses a changed body', () => {
    const sig = slackSignature(SECRET, ts, 'a=1');
    expect(
      verifySlackSignature({
        secret: SECRET,
        timestamp: ts,
        signature: sig,
        rawBody: 'a=1',
        now,
      }),
    ).toBe(true);
    expect(
      verifySlackSignature({
        secret: SECRET,
        timestamp: ts,
        signature: sig,
        rawBody: 'a=2',
        now,
      }),
    ).toBe(false);
  });

  it('refuses an old request, a missing header and a wrong secret', () => {
    const old = String(now.getTime() / 1000 - 301);
    expect(
      verifySlackSignature({
        secret: SECRET,
        timestamp: old,
        signature: slackSignature(SECRET, old, 'x'),
        rawBody: 'x',
        now,
      }),
    ).toBe(false);
    expect(
      verifySlackSignature({
        secret: SECRET,
        timestamp: undefined,
        signature: 'v0=1',
        rawBody: 'x',
        now,
      }),
    ).toBe(false);
    expect(
      verifySlackSignature({
        secret: SECRET,
        timestamp: ts,
        signature: slackSignature('other', ts, 'x'),
        rawBody: 'x',
        now,
      }),
    ).toBe(false);
  });
});

describe('Slack approval buttons', () => {
  it('an approver presses Approve: the action may run, and Slack is in the record', async () => {
    const t = await slackSetup();
    const d = await t.refund(48_000);
    const outcome = await t.press(d.approval!.id);
    expect(outcome).toEqual({
      kind: 'resolved',
      status: 'approved',
      approver: 'dana@finance',
    });
    expect((await t.decisions.get(t.tenantId, d.id)).status).toBe('approved');

    const event = await resolvedEvent(t, d.id);
    expect(event!.payload).toMatchObject({
      status: 'approved',
      resolved_by: 'dana@finance',
      channel: 'slack',
      slack_user_id: 'U0DANA',
      slack_team_id: TEAM,
    });
    expect(t.api.responses.at(-1)).toEqual({
      url: RESPONSE_URL,
      response: {
        text: 'Approval needed\n*Approved* by dana@finance in Slack.',
        replaceOriginal: true,
      },
    });
    expect((await t.evidence.verify(t.tenantId)).ok).toBe(true);
  });

  it('Deny refuses the action', async () => {
    const t = await slackSetup();
    const d = await t.refund(48_000);
    expect(await t.press(d.approval!.id, { action: DENY_ACTION })).toMatchObject({
      kind: 'resolved',
      status: 'rejected',
    });
    expect((await t.decisions.get(t.tenantId, d.id)).status).toBe('rejected');
  });

  it('a Slack user who is not an approver changes nothing', async () => {
    const t = await slackSetup();
    const d = await t.refund(48_000);
    expect(await t.press(d.approval!.id, { user: 'U0MALLORY' })).toEqual({
      kind: 'refused',
      reason: 'not_an_approver',
    });
    expect((await t.decisions.get(t.tenantId, d.id)).status).toBe('pending_approval');
    expect(t.api.responses.at(-1)!.response.replaceOriginal).toBe(false);
  });

  it('a press from another workspace changes nothing', async () => {
    const t = await slackSetup();
    const d = await t.refund(48_000);
    expect(await t.press(d.approval!.id, { team: 'T0OTHER' })).toEqual({
      kind: 'refused',
      reason: 'wrong_workspace',
    });
    expect((await t.decisions.get(t.tenantId, d.id)).status).toBe('pending_approval');
  });

  it('refuses a bad signature and a replayed old request', async () => {
    const t = await slackSetup();
    const d = await t.refund(48_000);
    await expect(t.press(d.approval!.id, { secret: 'wrong' })).rejects.toThrow(
      /signature/,
    );
    await expect(t.press(d.approval!.id, { ageSeconds: 600 })).rejects.toThrow(
      /signature/,
    );
    expect((await t.decisions.get(t.tenantId, d.id)).status).toBe('pending_approval');
  });

  it('a press after the dashboard answered changes nothing and says so', async () => {
    const t = await slackSetup();
    const d = await t.refund(48_000);
    await t.approvals.resolve(t.tenantId, d.approval!.id, {
      approve: false,
      resolvedBy: 'lee@ops',
    });
    const outcome = await t.press(d.approval!.id);
    expect(outcome).toMatchObject({ kind: 'closed' });
    expect((await t.decisions.get(t.tenantId, d.id)).status).toBe('rejected');
    const event = await resolvedEvent(t, d.id);
    expect(event!.payload).toMatchObject({ resolved_by: 'lee@ops', channel: 'api' });
  });

  it('a press after the approval expired is refused', async () => {
    const t = await slackSetup();
    const d = await t.refund(48_000);
    t.advance(901);
    expect(await t.press(d.approval!.id)).toMatchObject({ kind: 'closed' });
    expect((await t.decisions.get(t.tenantId, d.id)).status).toBe('expired');
  });

  it('cannot reach another tenant by naming it in the button', async () => {
    const t = await slackSetup();
    const d = await t.refund(48_000);
    // A tenant id that has no Slack settings, so the workspace check fails.
    expect(
      await t.press(d.approval!.id, { tenantId: '3f0c2f0a-5d0e-4a8e-9b1a-0d7c2b1f4e11' }),
    ).toEqual({ kind: 'refused', reason: 'wrong_workspace' });
  });

  it('ignores other kinds of Slack event', async () => {
    const t = await slackSetup();
    const d = await t.refund(48_000);
    expect(await t.press(d.approval!.id, { action: 'something_else' })).toEqual({
      kind: 'ignored',
    });
  });

  it('is off when not configured', async () => {
    const t = await setup();
    const slack = new SlackService({
      db: t.db,
      clock: t.clock,
      eventLog: t.eventLog,
      approvals: t.approvals,
      api: null,
      signingSecret: null,
    });
    expect(slack.enabled).toBe(false);
    await expect(
      slack.handleInteraction({ rawBody: '', timestamp: '1', signature: 'v0=1' }),
    ).rejects.toThrow(/not found/);
  });
});

describe('Slack settings and approvers', () => {
  it('records every change as an event, and removing an unknown approver is a 404', async () => {
    const t = await slackSetup();
    await t.slack.setApprover(
      t.tenantId,
      { slackUserId: 'U0DANA', approver: 'Dana R' },
      'admin',
    );
    await t.slack.removeApprover(t.tenantId, 'U0DANA', 'admin');
    await expect(t.slack.removeApprover(t.tenantId, 'U0DANA', 'admin')).rejects.toThrow(
      /not found/,
    );
    const status = await t.slack.status(t.tenantId);
    expect(status).toMatchObject({
      enabled: true,
      settings: { teamId: TEAM, channelId: CHANNEL },
      approvers: [],
    });
    const changes = await t.db
      .select()
      .from(events)
      .where(
        and(eq(events.tenantId, t.tenantId), eq(events.type, 'slack.approver_changed')),
      );
    expect(changes.map((e) => e.payload.change)).toEqual(['set', 'set', 'removed']);
    expect((await t.evidence.verify(t.tenantId)).ok).toBe(true);
  });
});

describe('Slack notifier', () => {
  const request = (tenantId: string): ApprovalRequest => ({
    tenantId,
    approvalId: '3f0c2f0a-5d0e-4a8e-9b1a-0d7c2b1f4e11',
    decisionId: 'd',
    agent: 'support-bot',
    tool: 'refund',
    params: { amount_minor: 48_000, note: '<!channel> & <http://evil|click>' },
    reasons: ['refund-needs-approval'],
    expiresAt: new Date('2026-12-01T10:15:00Z'),
  });

  it('posts buttons to the tenant channel', async () => {
    const t = await slackSetup();
    const fallback = new RecordingNotifier();
    const notifier = new SlackInteractiveNotifier(t.db, t.api, fallback);
    await notifier.notify(request(t.tenantId));
    expect(fallback.sent).toHaveLength(0);
    const [message] = t.api.posted;
    expect(message!.channel).toBe(CHANNEL);
    const actions = message!.blocks.find(
      (b) => (b as { type: string }).type === 'actions',
    ) as { elements: Array<{ action_id: string; value: string }> };
    expect(actions.elements.map((e) => e.action_id)).toEqual([
      APPROVE_ACTION,
      DENY_ACTION,
    ]);
    expect(JSON.parse(actions.elements[0]!.value)).toEqual({
      tenant_id: t.tenantId,
      approval_id: '3f0c2f0a-5d0e-4a8e-9b1a-0d7c2b1f4e11',
    });
  });

  it('escapes agent text so it cannot ping a channel or make a link', () => {
    const text = JSON.stringify(approvalMessage(request('x'), CHANNEL).blocks[0]);
    expect(text).not.toContain('<!channel>');
    expect(text).toContain('&lt;!channel&gt; &amp; &lt;http://evil|click&gt;');
  });

  it('falls back when the tenant has not linked Slack', async () => {
    const t = await setup();
    const api = new FakeSlackApi();
    const fallback = new RecordingNotifier();
    await new SlackInteractiveNotifier(t.db, api, fallback).notify(request(t.tenantId));
    expect(api.posted).toHaveLength(0);
    expect(fallback.sent).toHaveLength(1);
  });

  it('is told about real ask_human decisions, with the tenant', async () => {
    const t = await setup();
    await t.refund(48_000);
    expect(t.notifier.sent[0]!.tenantId).toBe(t.tenantId);
  });
});
