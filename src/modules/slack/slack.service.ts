import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import {
  DomainError,
  InvalidInputError,
  NotFoundError,
  UnauthenticatedError,
} from '../../common/errors';
import { slackApprovers, slackSettings } from '../../db/schema';
import { runWithTenant } from '../../db/tenant-scope';
import type { Db } from '../../db/types';
import type { ApprovalsService } from '../approvals/approvals.service';
import type { EventLog } from '../decisions/event-log';
import type { SlackApi } from './slack-api';
import { APPROVE_ACTION, DENY_ACTION } from './slack-notifier';
import { verifySlackSignature } from './slack-signature';

export const SLACK = Symbol('SLACK');

export interface SlackDeps {
  db: Db;
  clock: Clock;
  eventLog: EventLog;
  approvals: ApprovalsService;
  // Both null when Slack is not configured.
  api: SlackApi | null;
  signingSecret: string | null;
}

// What happened to one button press. Returned for tests and logs; Slack
// itself only needs a 200.
export type PressOutcome =
  | { kind: 'ignored' }
  | { kind: 'refused'; reason: 'wrong_workspace' | 'not_an_approver' }
  | { kind: 'resolved'; status: 'approved' | 'rejected'; approver: string }
  | { kind: 'closed'; message: string };

const buttonValue = z.object({
  tenant_id: z.string().uuid(),
  approval_id: z.string().uuid(),
});

const pressSchema = z.object({
  type: z.string(),
  user: z.object({ id: z.string().min(1) }).optional(),
  team: z
    .object({ id: z.string().min(1) })
    .nullable()
    .optional(),
  response_url: z.string().optional(),
  actions: z
    .array(z.object({ action_id: z.string(), value: z.string().optional() }))
    .optional(),
  message: z.object({ text: z.string().optional() }).optional(),
});

// Slack approval buttons: who may press them, where requests go, and what
// a press does. A press resolves the approval through ApprovalsService, the
// same path as the dashboard, so the event log records it the same way plus
// the Slack user. See docs/adr/0011.
export class SlackService {
  constructor(private readonly deps: SlackDeps) {}

  get enabled(): boolean {
    return this.deps.api !== null && this.deps.signingSecret !== null;
  }

  async status(tenantId: string) {
    const [settings] = await this.deps.db
      .select()
      .from(slackSettings)
      .where(eq(slackSettings.tenantId, tenantId));
    const approvers = await this.deps.db
      .select({
        slackUserId: slackApprovers.slackUserId,
        approver: slackApprovers.approver,
        createdAt: slackApprovers.createdAt,
      })
      .from(slackApprovers)
      .where(eq(slackApprovers.tenantId, tenantId))
      .orderBy(asc(slackApprovers.approver));
    return {
      enabled: this.enabled,
      settings: settings
        ? {
            teamId: settings.teamId,
            channelId: settings.channelId,
            updatedAt: settings.updatedAt.toISOString(),
          }
        : null,
      approvers: approvers.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() })),
    };
  }

  async setSettings(
    tenantId: string,
    input: { teamId: string; channelId: string },
    actor: string,
  ) {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      await tx
        .insert(slackSettings)
        .values({ tenantId, ...input, updatedAt: now })
        .onConflictDoUpdate({
          target: slackSettings.tenantId,
          set: { ...input, updatedAt: now },
        });
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'slack.settings_changed',
        decisionId: null,
        payload: { team_id: input.teamId, channel_id: input.channelId, actor },
      });
    });
    return this.status(tenantId);
  }

  // Adds a Slack user as an approver, or renames one.
  async setApprover(
    tenantId: string,
    input: { slackUserId: string; approver: string },
    actor: string,
  ) {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      await tx
        .insert(slackApprovers)
        .values({ tenantId, ...input, createdAt: now })
        .onConflictDoUpdate({
          target: [slackApprovers.tenantId, slackApprovers.slackUserId],
          set: { approver: input.approver },
        });
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'slack.approver_changed',
        decisionId: null,
        payload: {
          slack_user_id: input.slackUserId,
          approver: input.approver,
          change: 'set',
          actor,
        },
      });
    });
    return this.status(tenantId);
  }

  async removeApprover(tenantId: string, slackUserId: string, actor: string) {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const removed = await tx
        .delete(slackApprovers)
        .where(
          and(
            eq(slackApprovers.tenantId, tenantId),
            eq(slackApprovers.slackUserId, slackUserId),
          ),
        )
        .returning({ approver: slackApprovers.approver });
      if (removed.length === 0) throw new NotFoundError(`Slack approver ${slackUserId}`);
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'slack.approver_changed',
        decisionId: null,
        payload: {
          slack_user_id: slackUserId,
          approver: removed[0]!.approver,
          change: 'removed',
          actor,
        },
      });
    });
    return this.status(tenantId);
  }

  // One button press from Slack. The signature is checked before anything
  // in the body is read. Anything that does not add up changes nothing.
  async handleInteraction(req: {
    rawBody: string | undefined;
    timestamp: string | undefined;
    signature: string | undefined;
  }): Promise<PressOutcome> {
    const { api, signingSecret } = this.deps;
    if (!api || !signingSecret) throw new NotFoundError('Slack integration');
    if (req.rawBody === undefined) {
      throw new InvalidInputError('The request body could not be read');
    }
    const valid = verifySlackSignature({
      secret: signingSecret,
      timestamp: req.timestamp,
      signature: req.signature,
      rawBody: req.rawBody,
      now: this.deps.clock(),
    });
    if (!valid) throw new UnauthenticatedError('The Slack signature does not match');

    let press: z.infer<typeof pressSchema>;
    try {
      const raw = new URLSearchParams(req.rawBody).get('payload');
      press = pressSchema.parse(JSON.parse(raw ?? ''));
    } catch {
      throw new InvalidInputError('The Slack payload is not valid');
    }

    const action = press.actions?.[0];
    if (
      press.type !== 'block_actions' ||
      !action ||
      (action.action_id !== APPROVE_ACTION && action.action_id !== DENY_ACTION)
    ) {
      return { kind: 'ignored' };
    }
    const parsed = buttonValue.safeParse(safeJson(action.value));
    if (!parsed.success || !press.user || !press.team) {
      throw new InvalidInputError('The Slack button is not valid');
    }
    const { tenant_id: tenantId, approval_id: approvalId } = parsed.data;
    // A press carries no API key. The tenant named in the button scopes the
    // queries (docs/adr/0015), and the workspace check below refuses a press
    // from anywhere but that tenant's own Slack workspace.
    const target = {
      approve: action.action_id === APPROVE_ACTION,
      tenantId,
      approvalId,
      userId: press.user.id,
      teamId: press.team.id,
    };
    return runWithTenant(tenantId, () => this.resolvePress(api, press, target));
  }

  private async resolvePress(
    api: SlackApi,
    press: z.infer<typeof pressSchema>,
    p: {
      approve: boolean;
      tenantId: string;
      approvalId: string;
      userId: string;
      teamId: string;
    },
  ): Promise<PressOutcome> {
    const { approve, tenantId, approvalId, userId, teamId } = p;
    const reply = (text: string, replaceOriginal: boolean) =>
      press.response_url
        ? api
            .respond(press.response_url, { text, replaceOriginal })
            .catch((err) => console.error('Slack response failed', err))
        : Promise.resolve();

    const [settings] = await this.deps.db
      .select()
      .from(slackSettings)
      .where(eq(slackSettings.tenantId, tenantId));
    if (!settings || settings.teamId !== teamId) {
      console.warn(
        `Slack press refused: workspace ${teamId} is not linked to the tenant`,
      );
      await reply(
        'This Slack workspace is not linked to Riskbound. Nothing was changed.',
        false,
      );
      return { kind: 'refused', reason: 'wrong_workspace' };
    }

    const [approver] = await this.deps.db
      .select()
      .from(slackApprovers)
      .where(
        and(
          eq(slackApprovers.tenantId, tenantId),
          eq(slackApprovers.slackUserId, userId),
        ),
      );
    if (!approver) {
      await reply('You are not an approver in Riskbound. Nothing was changed.', false);
      return { kind: 'refused', reason: 'not_an_approver' };
    }

    const original = press.message?.text ? `${press.message.text}\n` : '';
    try {
      const result = await this.deps.approvals.resolve(tenantId, approvalId, {
        approve,
        resolvedBy: approver.approver,
        channel: 'slack',
        slack: { userId, teamId },
      });
      const verb = result.status === 'approved' ? 'Approved' : 'Denied';
      await reply(`${original}*${verb}* by ${approver.approver} in Slack.`, true);
      return { kind: 'resolved', status: result.status, approver: approver.approver };
    } catch (err) {
      // Already answered, expired, or not found: say so and change nothing.
      if (err instanceof DomainError && err.status < 500) {
        await reply(`${original}${err.message}. Nothing was changed.`, true);
        return { kind: 'closed', message: err.message };
      }
      throw err;
    }
  }
}

function safeJson(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return null;
  }
}
