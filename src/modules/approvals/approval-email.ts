import { and, eq, gt, sql } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { InvalidInputError } from '../../common/errors';
import { approvals, approvalSettings } from '../../db/schema';
import { rowsOf } from '../../db/rows';
import type { Db } from '../../db/types';
import type { OperatorReceiver } from '../alerts/notifier';
import type { EventLog } from '../decisions/event-log';
import type { RateLimiter } from '../limits/rate-limiter';
import type { ApprovalNotifier, ApprovalRequest } from './notifier';

// Email for an action that waits for a person (docs/adr/0035). On a hosted
// service, each held action is handed to the operator's receiver with the
// addresses to tell, and the receiver sends the email. The API itself sends
// none, and a self-hosted server with no receiver behaves as before.

export const APPROVAL_EMAIL = Symbol('APPROVAL_EMAIL');

export const MAX_APPROVAL_ADDRESSES = 5;

// The most approval emails one organisation is sent in an hour. A held
// action is urgent, so the cap is by the hour and not the day. Past it, a
// person still finds every request on the Approvals page: each email says
// how many are waiting, so a burst is not hidden by the ones that were not
// sent.
export const APPROVAL_EMAILS_AN_HOUR = 20;

export interface ApprovalEmail {
  // Whether this server can send the email at all.
  available: boolean;
  enabled: boolean;
  // The addresses the organisation set. Empty means the default address.
  addresses: string[];
  // The address the organisation's invite was sent to, if there was one.
  defaultAddress: string | null;
}

async function contactOf(db: Db, tenantId: string) {
  const [contact] = rowsOf<{ name: string | null; contact_email: string | null }>(
    await db.execute(
      sql`select name, contact_email from riskbound_tenant_contact(${tenantId}::uuid)`,
    ),
  );
  return contact ?? { name: null, contact_email: null };
}

// Reads and sets who is emailed about a held action.
export class ApprovalEmailSettings {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly eventLog: EventLog,
    private readonly available: boolean,
  ) {}

  async get(tenantId: string): Promise<ApprovalEmail> {
    const [row] = await this.db
      .select({ enabled: approvalSettings.emailEnabled, to: approvalSettings.emailTo })
      .from(approvalSettings)
      .where(eq(approvalSettings.tenantId, tenantId));
    const contact = await contactOf(this.db, tenantId);
    return {
      available: this.available,
      enabled: row?.enabled ?? true,
      addresses: row?.to ?? [],
      defaultAddress: contact.contact_email,
    };
  }

  // Recorded in the evidence log: turning the email off is a change someone
  // may have to answer for when a held action ran out of time. The log
  // holds how many addresses there are and not the addresses, because it
  // cannot be changed afterwards and an address is a person's.
  async set(
    tenantId: string,
    next: { enabled: boolean; addresses: string[] },
    actor: string,
  ): Promise<ApprovalEmail> {
    const addresses = [...new Set(next.addresses.map((a) => a.trim().toLowerCase()))];
    if (addresses.length > MAX_APPROVAL_ADDRESSES) {
      throw new InvalidInputError(`At most ${MAX_APPROVAL_ADDRESSES} addresses`);
    }
    const now = this.clock();
    await this.db.transaction(async (tx) => {
      const [before] = await tx
        .select({ enabled: approvalSettings.emailEnabled, to: approvalSettings.emailTo })
        .from(approvalSettings)
        .where(eq(approvalSettings.tenantId, tenantId));
      await tx
        .insert(approvalSettings)
        .values({
          tenantId,
          emailEnabled: next.enabled,
          emailTo: addresses,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: approvalSettings.tenantId,
          set: { emailEnabled: next.enabled, emailTo: addresses, updatedAt: now },
        });
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'approvals.settings_changed',
        decisionId: null,
        payload: {
          actor,
          email: { enabled: next.enabled, addresses: addresses.length },
          previous_email: {
            enabled: before?.enabled ?? true,
            addresses: before?.to.length ?? 0,
          },
        },
      });
    });
    return this.get(tenantId);
  }
}

// Hands a held action to the operator's receiver, to be emailed to the
// organisation. The receiver is told the agent, the tool, the rule that
// asked for a person, the amount when the action has one, when the request
// runs out and how many are waiting. It is never given the action's other
// params: an order id, a name or a note stays out of an inbox. Nobody can
// approve from the email. It points to the Approvals page, where the person
// who answers is signed in and named in the record.
export class OperatorMailApprovalNotifier implements ApprovalNotifier {
  constructor(
    private readonly db: Db,
    private readonly receiver: OperatorReceiver,
    private readonly limiter: RateLimiter,
    private readonly clock: Clock,
  ) {}

  async notify(request: ApprovalRequest): Promise<void> {
    const [settings] = await this.db
      .select({ enabled: approvalSettings.emailEnabled, to: approvalSettings.emailTo })
      .from(approvalSettings)
      .where(eq(approvalSettings.tenantId, request.tenantId));
    if (settings && !settings.enabled) return;

    const contact = await contactOf(this.db, request.tenantId);
    const to = settings?.to.length
      ? settings.to
      : contact.contact_email
        ? [contact.contact_email]
        : [];
    if (to.length === 0) return;

    const within = await this.limiter.hit(
      `approval-mail:${request.tenantId}`,
      APPROVAL_EMAILS_AN_HOUR,
      3600,
    );
    if (!within) {
      console.warn(
        `approval email not sent: over ${APPROVAL_EMAILS_AN_HOUR} an hour for one tenant`,
      );
      return;
    }

    // Everything waiting for this organisation now, this request included.
    const [count] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(approvals)
      .where(
        and(
          eq(approvals.tenantId, request.tenantId),
          eq(approvals.status, 'pending'),
          gt(approvals.expiresAt, this.clock()),
        ),
      );

    const amount = request.params.amount_minor;
    const currency = request.params.currency;
    const res = await this.receiver.fetch(this.receiver.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.receiver.secret}`,
      },
      body: JSON.stringify({
        type: 'approval.requested',
        tenant_id: request.tenantId,
        name: contact.name,
        to,
        approval_id: request.approvalId,
        decision_id: request.decisionId,
        agent: request.agent,
        tool: request.tool,
        reasons: request.reasons,
        // Only the amount, which a person needs to judge the request.
        amount_minor:
          typeof amount === 'number' && Number.isSafeInteger(amount) ? amount : null,
        currency: typeof currency === 'string' ? currency.slice(0, 8) : null,
        expires_at: request.expiresAt.toISOString(),
        waiting: Math.max(1, count?.n ?? 1),
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Operator receiver returned ${res.status}`);
  }
}

// Starts a notifier and does not wait for it. The agent is waiting for its
// answer, and an email must never hold that up: the receiver may be slow,
// and a client gives up after a few seconds. A failure is logged.
export class InBackground implements ApprovalNotifier {
  constructor(
    private readonly inner: ApprovalNotifier,
    private readonly onError: (err: unknown) => void = (err) =>
      console.error('approval email failed', err),
  ) {}

  notify(request: ApprovalRequest): Promise<void> {
    void this.inner.notify(request).catch(this.onError);
    return Promise.resolve();
  }
}

// Tells every notifier. One that fails does not stop the others, and the
// caller hears of a failure only after all have been tried.
export class AllApprovalNotifiers implements ApprovalNotifier {
  constructor(private readonly notifiers: ApprovalNotifier[]) {}

  async notify(request: ApprovalRequest): Promise<void> {
    const results = await Promise.allSettled(
      this.notifiers.map((n) => n.notify(request)),
    );
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) throw (failed as PromiseRejectedResult).reason;
  }
}
