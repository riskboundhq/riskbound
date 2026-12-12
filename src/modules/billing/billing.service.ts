import { and, eq, gt, lte, sql } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { ConflictError, NotFoundError } from '../../common/errors';
import { rowsOf } from '../../db/rows';
import { billingAccounts, decisions, tenants } from '../../db/schema';
import { runWithTenant } from '../../db/tenant-scope';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';
import { stripeCall, webhookSignatureChecks, type StripeFetch } from './stripe';

export const BILLING = Symbol('BILLING');

export const NOT_OPEN = 'Paying for more is not open on this Riskbound yet';

export interface StripeSettings {
  secretKey: string;
  webhookSecret: string;
  priceId: string;
  meterEvent: string;
}

type Status = 'none' | 'active' | 'past_due' | 'cancelled';

// What Stripe calls a subscription's state, as ours.
export function statusOf(stripe: unknown): Status {
  switch (stripe) {
    case 'active':
    case 'trialing':
      return 'active';
    case 'past_due':
    case 'unpaid':
      return 'past_due';
    case 'canceled':
    case 'incomplete_expired':
      return 'cancelled';
    default:
      // incomplete, paused or something new: not paying yet.
      return 'none';
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

// Billing (docs/adr/0051). On a hosted Riskbound an organisation adds a
// way to pay, and checks past the free allowance are billed instead of
// refused. Stripe holds the card, makes the invoice and takes the money.
// Riskbound tells it how many actions were checked.
//
// With no Stripe settings this does nothing: nobody can add a way to pay
// and the allowance refuses as before.
export class BillingService {
  // Replaced in tests.
  fetch: StripeFetch = (url, init) => fetch(url, init);

  constructor(
    private readonly deps: {
      db: Db;
      clock: Clock;
      eventLog: EventLog;
      stripe: StripeSettings | null;
      // Where the person comes back to after paying.
      dashboardUrl: string | undefined;
    },
  ) {}

  get open(): boolean {
    return this.deps.stripe !== null && this.deps.dashboardUrl !== undefined;
  }

  private settings(): StripeSettings & { dashboardUrl: string } {
    const { stripe, dashboardUrl } = this.deps;
    if (!stripe || !dashboardUrl) throw new ConflictError(NOT_OPEN);
    return { ...stripe, dashboardUrl: dashboardUrl.replace(/\/$/, '') };
  }

  private async account(db: Db, tenantId: string) {
    const [row] = await db
      .select()
      .from(billingAccounts)
      .where(eq(billingAccounts.tenantId, tenantId));
    return row ?? null;
  }

  async status(tenantId: string) {
    const row = await this.account(this.deps.db, tenantId);
    return {
      // Whether a way to pay can be added on this server at all.
      open: this.open,
      status: row?.status ?? ('none' as Status),
      // True while checks past the allowance are billed, not refused.
      paying: row?.status === 'active',
      currentPeriodEnd: row?.currentPeriodEnd?.toISOString() ?? null,
      canManage: this.open && Boolean(row?.providerCustomerId),
    };
  }

  // A link to Stripe's own page, where the person adds a way to pay.
  async checkout(tenantId: string, by: string): Promise<{ url: string }> {
    const s = this.settings();
    const { db, clock } = this.deps;
    let row = await this.account(db, tenantId);
    if (row?.status === 'active' || row?.status === 'past_due') {
      throw new ConflictError('This organisation already pays. Manage it instead');
    }
    let customer = row?.providerCustomerId ?? null;
    if (!customer) {
      const [tenant] = await db
        .select({ name: tenants.name })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      if (!tenant) throw new NotFoundError('organisation');
      // The organisation's name and our id for it. The person gives Stripe
      // their own email and card on Stripe's page.
      const made = await stripeCall(
        this.fetch,
        s.secretKey,
        '/v1/customers',
        { name: tenant.name, 'metadata[tenant_id]': tenantId },
        `rb-customer-${tenantId}`,
      );
      customer = str(made.id);
      if (!customer) throw new ConflictError('Stripe did not make a customer');
      const now = clock();
      await db
        .insert(billingAccounts)
        .values({ tenantId, providerCustomerId: customer, updatedAt: now })
        .onConflictDoUpdate({
          target: billingAccounts.tenantId,
          set: { providerCustomerId: customer, updatedAt: now },
        });
      row = await this.account(db, tenantId);
    }
    const session = await stripeCall(this.fetch, s.secretKey, '/v1/checkout/sessions', {
      mode: 'subscription',
      customer,
      client_reference_id: tenantId,
      // A metered price: no quantity. Stripe counts what is reported.
      'line_items[0][price]': s.priceId,
      'subscription_data[metadata][tenant_id]': tenantId,
      'subscription_data[metadata][started_by]': by.slice(0, 120),
      success_url: `${s.dashboardUrl}/billing?paid=1`,
      cancel_url: `${s.dashboardUrl}/billing`,
    });
    const url = str(session.url);
    if (!url) throw new ConflictError('Stripe did not give a link');
    return { url };
  }

  // A link to Stripe's own page for the card, the invoices and cancelling.
  async portal(tenantId: string): Promise<{ url: string }> {
    const s = this.settings();
    const row = await this.account(this.deps.db, tenantId);
    if (!row?.providerCustomerId) {
      throw new ConflictError('This organisation has not added a way to pay');
    }
    const session = await stripeCall(
      this.fetch,
      s.secretKey,
      '/v1/billing_portal/sessions',
      {
        customer: row.providerCustomerId,
        return_url: `${s.dashboardUrl}/billing`,
      },
    );
    const url = str(session.url);
    if (!url) throw new ConflictError('Stripe did not give a link');
    return { url };
  }

  // Stripe's notice that something changed. Trusted only if its signature
  // checks. Returns false when it does not, or when billing is off.
  async webhook(input: {
    rawBody: string | undefined;
    signature: string | undefined;
  }): Promise<boolean> {
    const { stripe, clock } = this.deps;
    if (!stripe) return false;
    if (
      !webhookSignatureChecks(
        stripe.webhookSecret,
        input.signature,
        input.rawBody,
        clock(),
      )
    ) {
      return false;
    }
    let event: { type?: unknown; data?: { object?: Record<string, unknown> } };
    try {
      event = JSON.parse(input.rawBody!) as typeof event;
    } catch {
      return false;
    }
    const object = event.data?.object;
    if (typeof event.type !== 'string' || !object) return true;

    if (
      event.type === 'customer.subscription.created' ||
      event.type === 'customer.subscription.updated' ||
      event.type === 'customer.subscription.deleted'
    ) {
      const customer = str(object.customer);
      if (!customer) return true;
      const periodEnd =
        typeof object.current_period_end === 'number'
          ? new Date(object.current_period_end * 1000)
          : null;
      await this.apply(customer, {
        status:
          event.type === 'customer.subscription.deleted'
            ? 'cancelled'
            : statusOf(object.status),
        subscription: str(object.id),
        periodEnd,
      });
    } else if (event.type === 'invoice.payment_failed') {
      const customer = str(object.customer);
      if (customer) await this.apply(customer, { status: 'past_due' });
    }
    // Anything else is not ours to act on. Stripe is told it arrived.
    return true;
  }

  // Sets where one of Stripe's customers stands. The customer must be one
  // this server made: the tenant is found from our own table, never from
  // what the notice says.
  private async apply(
    customer: string,
    change: { status: Status; subscription?: string | null; periodEnd?: Date | null },
  ): Promise<void> {
    const { db, clock, eventLog } = this.deps;
    const [found] = rowsOf<{ tenant: string | null }>(
      await db.execute(sql`select riskbound_billing_tenant(${customer}) as tenant`),
    );
    const tenantId = found?.tenant;
    if (!tenantId) return;
    const now = clock();
    await runWithTenant(tenantId, () =>
      db.transaction(async (tx) => {
        const before = await this.account(tx, tenantId);
        if (!before) return;
        // A failed payment on an organisation that has already left
        // changes nothing.
        if (change.status === 'past_due' && before.status !== 'active') {
          if (change.subscription === undefined) return;
        }
        const starts = change.status === 'active' && before.status !== 'active';
        await tx
          .update(billingAccounts)
          .set({
            status: change.status,
            ...(change.subscription !== undefined
              ? { providerSubscriptionId: change.subscription }
              : {}),
            ...(change.periodEnd !== undefined
              ? { currentPeriodEnd: change.periodEnd }
              : {}),
            // Usage is billed from the moment paying starts. What was
            // checked before was inside the free allowance.
            ...(starts ? { reportedThrough: now } : {}),
            updatedAt: now,
          })
          .where(eq(billingAccounts.tenantId, tenantId));
        if (before.status !== change.status) {
          await eventLog.append(tx, now, {
            tenantId,
            type: 'billing.changed',
            decisionId: null,
            payload: { from: before.status, to: change.status },
          });
        }
      }),
    );
  }

  // Tells Stripe how many actions each paying organisation had checked
  // since the last time. Run on a timer. One organisation failing does not
  // stop the others, and what was not reported is reported next time.
  async report(): Promise<{ reported: number; failed: number }> {
    const { stripe, db, clock } = this.deps;
    if (!stripe) return { reported: 0, failed: 0 };
    const due = rowsOf<{ tenant_id: string }>(
      await db.execute(sql`select tenant_id from riskbound_billing_due()`),
    );
    let reported = 0;
    let failed = 0;
    for (const { tenant_id: tenantId } of due) {
      try {
        await runWithTenant(tenantId, async () => {
          const row = await this.account(db, tenantId);
          if (!row?.providerCustomerId) return;
          const now = clock();
          const from = row.reportedThrough ?? now;
          const [counted] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(decisions)
            .where(
              and(
                eq(decisions.tenantId, tenantId),
                gt(decisions.createdAt, from),
                lte(decisions.createdAt, now),
              ),
            );
          const n = counted?.n ?? 0;
          if (n > 0) {
            // The identifier makes Stripe count this window once, so a
            // report sent twice is not billed twice.
            await stripeCall(this.fetch, stripe.secretKey, '/v1/billing/meter_events', {
              event_name: stripe.meterEvent,
              identifier: `${tenantId}-${from.getTime()}`,
              timestamp: Math.floor(now.getTime() / 1000),
              'payload[stripe_customer_id]': row.providerCustomerId,
              'payload[value]': n,
            });
            reported += 1;
          }
          await db
            .update(billingAccounts)
            .set({ reportedThrough: now, updatedAt: now })
            .where(eq(billingAccounts.tenantId, tenantId));
        });
      } catch (err) {
        failed += 1;
        console.warn(
          'usage not reported for billing',
          err instanceof Error ? err.message : err,
        );
      }
    }
    return { reported, failed };
  }
}
