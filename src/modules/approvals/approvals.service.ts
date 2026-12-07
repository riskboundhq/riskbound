import { findingsOf } from '../screening/screening';
import { and, asc, eq, gt } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { ConflictError, NotFoundError } from '../../common/errors';
import { approvals, decisions } from '../../db/schema';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';
import type { Person } from '../auth/dashboard-sso';

export const APPROVALS = Symbol('APPROVALS');

export interface ResolveInput {
  approve: boolean;
  // Who decided, as recorded. For a person signed in with SSO, their name
  // and email from the identity provider (docs/adr/0016).
  resolvedBy: string;
  note?: string;
  // Where the answer came from. The API (and so the dashboard) by default.
  // A Slack answer also records the Slack user and workspace that pressed
  // the button (ADR 0011).
  channel?: 'api' | 'slack';
  slack?: { userId: string; teamId: string };
  // The person signed in with SSO who answered, when there is one.
  person?: Person;
}

export class ApprovalsService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly eventLog: EventLog,
  ) {}

  async listPending(tenantId: string) {
    const rows = await this.db
      .select({
        id: approvals.id,
        decisionId: approvals.decisionId,
        expiresAt: approvals.expiresAt,
        createdAt: approvals.createdAt,
        agent: decisions.agentKey,
        tool: decisions.tool,
        params: decisions.params,
        reasons: decisions.reasons,
        screening: decisions.screening,
      })
      .from(approvals)
      .innerJoin(decisions, eq(decisions.id, approvals.decisionId))
      .where(
        and(
          eq(approvals.tenantId, tenantId),
          eq(approvals.status, 'pending'),
          // Only requests a person can still answer. One whose time ran out
          // stays pending in the table until it is next read or resolved,
          // when it becomes a refusal (see resolve); it is not waiting for
          // anyone.
          gt(approvals.expiresAt, this.clock()),
        ),
      )
      .orderBy(asc(approvals.createdAt));
    // What screening found in the action, so the person deciding can see
    // why a rule sent it to them. Codes and places, never the text.
    return rows.map(({ screening, ...r }) => ({ ...r, findings: findingsOf(screening) }));
  }

  async resolve(tenantId: string, approvalId: string, input: ResolveInput) {
    const now = this.clock();
    // The outcome is returned, not thrown, so that marking an approval as
    // expired is committed before the caller hears about it.
    const outcome = await this.db.transaction(async (tx) => {
      const [approval] = await tx
        .select()
        .from(approvals)
        .where(and(eq(approvals.tenantId, tenantId), eq(approvals.id, approvalId)))
        .for('no key update');
      if (!approval) return { kind: 'missing' as const };
      if (approval.status !== 'pending') {
        return { kind: 'closed' as const, status: approval.status };
      }

      if (approval.expiresAt <= now) {
        await tx
          .update(approvals)
          .set({ status: 'expired', resolvedAt: now })
          .where(eq(approvals.id, approval.id));
        await tx
          .update(decisions)
          .set({ status: 'expired', updatedAt: now })
          .where(eq(decisions.id, approval.decisionId));
        await this.eventLog.append(tx, now, {
          tenantId,
          type: 'approval.expired',
          decisionId: approval.decisionId,
          payload: { approval_id: approval.id },
        });
        return { kind: 'expired' as const };
      }

      const status = input.approve ? ('approved' as const) : ('rejected' as const);
      await tx
        .update(approvals)
        .set({
          status,
          resolvedBy: input.resolvedBy,
          note: input.note ?? null,
          resolvedAt: now,
        })
        .where(eq(approvals.id, approval.id));
      await tx
        .update(decisions)
        .set({ status, updatedAt: now })
        .where(eq(decisions.id, approval.decisionId));
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'approval.resolved',
        decisionId: approval.decisionId,
        payload: {
          approval_id: approval.id,
          status,
          resolved_by: input.resolvedBy,
          note: input.note ?? null,
          channel: input.channel ?? 'api',
          ...(input.slack
            ? { slack_user_id: input.slack.userId, slack_team_id: input.slack.teamId }
            : {}),
          ...(input.person
            ? {
                person: {
                  issuer: input.person.issuer,
                  subject: input.person.subject,
                  email: input.person.email,
                  name: input.person.name,
                  session_id: input.person.sessionId,
                },
              }
            : {}),
        },
      });
      return { kind: 'resolved' as const, status, decisionId: approval.decisionId };
    });

    if (outcome.kind === 'missing') throw new NotFoundError('approval');
    if (outcome.kind === 'closed') {
      throw new ConflictError(`This approval is already ${outcome.status}`);
    }
    if (outcome.kind === 'expired') {
      throw new ConflictError('This approval has expired, so the action was refused');
    }
    return { id: approvalId, status: outcome.status, decisionId: outcome.decisionId };
  }
}
