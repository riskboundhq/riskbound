import { and, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import { DomainError, NotFoundError } from '../../common/errors';
import { rowsOf } from '../../db/rows';
import { billingAccounts, decisions, tenants } from '../../db/schema';
import type { Db } from '../../db/types';

export const USAGE = Symbol('USAGE');

export class QuotaExceededError extends DomainError {
  constructor(limit: number) {
    super(
      'quota_exceeded',
      `This organisation has used its ${limit.toLocaleString('en-GB')} checked actions for this month. Nothing was checked, so the action must not run. The count starts again on the first of next month (UTC).`,
      402,
    );
  }
}

// The money in the actions Riskbound checked, for one currency. Amounts are
// in minor units, as the callers sent them.
export interface CurrencyValue {
  // The ISO code the callers sent, in upper case. Empty when an action
  // carried an amount and named no currency.
  currency: string;
  // Actions that carried an amount.
  actions: number;
  // Everything that was checked, whatever the answer.
  checked_minor: number;
  // What was allowed outright.
  allowed_minor: number;
  // What was sent to a person first.
  held_minor: number;
  // What was blocked.
  blocked_minor: number;
}

export interface ValueView {
  days: number;
  since: string;
  // One entry for each currency, the largest first. Never added together:
  // a dollar and a yen are not the same thing.
  currencies: CurrencyValue[];
}

export interface UsageView {
  // The calendar month being counted, in UTC.
  period_start: string;
  period_end: string;
  // Requests for a decision this month, whatever the answer was.
  checked_actions: number;
  // The month's allowance, or null when there is no limit.
  included: number | null;
  remaining: number | null;
}

// How long a tenant's count is trusted before it is read again. Between
// reads the count goes up in memory with each request. Production is one
// instance (docs/adr/0008); with more, an allowance can be overshot by what
// the other instances took in this time.
const COUNT_TTL_MS = 30_000;

// The share of the allowance at which a tenant is warned, before the stop.
export const WARN_AT = 0.8;

export const setLimitSchema = z.object({
  // Null: the server's default. 0: no limit.
  action_limit: z.number().int().min(0).max(1_000_000_000).nullable(),
});
export type SetLimit = z.infer<typeof setLimitSchema>;

// A tenant, as the operator of a hosted service sees it.
export interface OperatorTenant {
  id: string;
  name: string;
  created_at: string;
  // The limit set on this tenant alone, or null for the default.
  action_limit: number | null;
  // What applies this month: the tenant's limit, else the default. Null
  // means no limit.
  included: number | null;
  checked_actions: number;
  // The address the tenant's invite went to, when it came from one.
  contact_email: string | null;
  // The last seven days (docs/adr/0026).
  last_active_at: string | null;
  recent_actions: number;
  recent_held: number;
  recent_blocked: number;
  agents: number;
}

// How far back "recent" looks, and how many days the daily totals cover.
export const RECENT_DAYS = 7;
export const DAILY_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DailyActivity {
  day: string;
  signups: number;
  tenants: number;
  checked_actions: number;
}

// Where usage alerts are sent, on a hosted service that wants them.
export interface UsageAlerts {
  url: string;
  // Sent as a bearer token, so the receiver knows the call is ours.
  secret: string;
  fetch: typeof fetch;
}

export function monthOf(at: Date): { start: Date; end: Date } {
  const start = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  const end = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
  return { start, end };
}

// Counts checked actions per tenant per month and, on a hosted service
// that sets an allowance, refuses requests past it (docs/adr/0024).
//
// A checked action is one request for a decision. Without
// CLOUD_FREE_ACTIONS there is no allowance and nothing is ever refused, so a
// self-hosted install only gains the count.
export class UsageService {
  private readonly counts = new Map<
    string,
    { month: number; count: number; readAt: number }
  >();

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    // The default monthly allowance. Undefined means no limit.
    private readonly defaultAllowance: number | undefined,
    private readonly alerts: UsageAlerts | null = null,
  ) {}

  // Alerts already raised by this process, so the database is asked once.
  private readonly raised = new Set<string>();

  // With paying false, the allowance itself: what is included before
  // anything is billed.
  private async limitFor(tenantId: string, paying = true): Promise<number | null> {
    const [tenant] = await this.db
      .select({ actionLimit: tenants.actionLimit, billing: billingAccounts.status })
      .from(tenants)
      .leftJoin(billingAccounts, eq(billingAccounts.tenantId, tenants.id))
      .where(eq(tenants.id, tenantId));
    // An organisation that pays is billed past the allowance, not refused
    // (docs/adr/0051). One whose payment failed is back on the allowance.
    if (paying && tenant?.billing === 'active') return null;
    // The tenant's own limit wins. 0 there means no limit.
    const limit = tenant?.actionLimit ?? this.defaultAllowance ?? null;
    return limit === null || limit === 0 ? null : limit;
  }

  private async count(tenantId: string, fresh = false): Promise<number> {
    const now = this.clock();
    const { start } = monthOf(now);
    const cached = this.counts.get(tenantId);
    if (
      !fresh &&
      cached &&
      cached.month === start.getTime() &&
      now.getTime() - cached.readAt < COUNT_TTL_MS
    ) {
      return cached.count;
    }
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(decisions)
      .where(and(eq(decisions.tenantId, tenantId), gte(decisions.createdAt, start)));
    const count = row?.n ?? 0;
    this.counts.set(tenantId, { month: start.getTime(), count, readAt: now.getTime() });
    return count;
  }

  // Called before a decision is made. Throws when the month's allowance is
  // used up; otherwise counts the request.
  async admit(tenantId: string): Promise<void> {
    const limit = await this.limitFor(tenantId);
    if (limit === null) return;
    const used = await this.count(tenantId);
    if (used >= limit) {
      await this.raise(tenantId, 100, used, limit);
      throw new QuotaExceededError(limit);
    }
    const cached = this.counts.get(tenantId);
    if (cached) cached.count += 1;
    if (used + 1 >= limit * WARN_AT) await this.raise(tenantId, 80, used + 1, limit);
  }

  // Tells the alert receiver, once a month for each level, that a tenant is
  // near or at its allowance (docs/adr/0025). Never fails the request: a
  // warning that cannot be sent must not stop a check.
  private async raise(tenantId: string, level: 80 | 100, used: number, limit: number) {
    if (!this.alerts) return;
    const { start, end } = monthOf(this.clock());
    const key = `${tenantId}:${start.getTime()}:${level}`;
    if (this.raised.has(key)) return;
    this.raised.add(key);
    try {
      const [row] = rowsOf<{
        claimed: boolean;
        name: string | null;
        contact_email: string | null;
      }>(
        await this.db.execute(
          sql`select * from riskbound_claim_usage_alert(${tenantId}::uuid, ${start.toISOString().slice(0, 10)}::date, ${level})`,
        ),
      );
      if (!row?.claimed) return;
      const alerts = this.alerts;
      // Not awaited: the agent's request does not wait for the receiver.
      void alerts
        .fetch(alerts.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${alerts.secret}`,
          },
          body: JSON.stringify({
            type: 'usage.alert',
            level,
            tenant_id: tenantId,
            name: row.name,
            contact_email: row.contact_email,
            checked_actions: used,
            included: limit,
            period_end: end.toISOString(),
          }),
          signal: AbortSignal.timeout(8000),
        })
        .catch((err: unknown) => {
          console.warn(
            'usage alert not delivered',
            err instanceof Error ? err.message : err,
          );
        });
    } catch (err) {
      this.raised.delete(key);
      console.warn('usage alert not raised', err instanceof Error ? err.message : err);
    }
  }

  // Tells the same receiver that something happened which the operator
  // wants to hear about, such as a tenant being made (docs/adr/0026). Like
  // an alert, it is not awaited and never fails the request.
  notify(event: Record<string, unknown> & { type: string }): void {
    const alerts = this.alerts;
    if (!alerts) return;
    void alerts
      .fetch(alerts.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${alerts.secret}`,
        },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(8000),
      })
      .catch((err: unknown) => {
        console.warn(
          `${event.type} not delivered`,
          err instanceof Error ? err.message : err,
        );
      });
  }

  // Every tenant with this month's usage, for the operator.
  async tenants(): Promise<OperatorTenant[]> {
    const { start } = monthOf(this.clock());
    const rows = rowsOf<{
      id: string;
      name: string;
      created_at: string | Date;
      action_limit: number | null;
      checked_actions: number;
      contact_email: string | null;
    }>(
      await this.db.execute(
        sql`select * from riskbound_operator_tenants(${start.toISOString()}::timestamptz)`,
      ),
    );
    const since = new Date(this.clock().getTime() - RECENT_DAYS * DAY_MS);
    const activity = new Map(
      rowsOf<{
        id: string;
        last_active_at: string | Date | null;
        recent_actions: number;
        recent_held: number;
        recent_blocked: number;
        agents: number;
      }>(
        await this.db.execute(
          sql`select * from riskbound_operator_tenant_activity(${since.toISOString()}::timestamptz)`,
        ),
      ).map((a) => [a.id, a]),
    );
    return rows.map((r) => {
      const limit = r.action_limit ?? this.defaultAllowance ?? null;
      const a = activity.get(r.id);
      return {
        id: r.id,
        name: r.name,
        created_at: new Date(r.created_at).toISOString(),
        action_limit: r.action_limit,
        included: limit === null || limit === 0 ? null : limit,
        checked_actions: r.checked_actions,
        contact_email: r.contact_email,
        last_active_at: a?.last_active_at
          ? new Date(a.last_active_at).toISOString()
          : null,
        recent_actions: a?.recent_actions ?? 0,
        recent_held: a?.recent_held ?? 0,
        recent_blocked: a?.recent_blocked ?? 0,
        agents: a?.agents ?? 0,
      };
    });
  }

  // Day-by-day totals across the whole service, oldest first, for the
  // operator.
  async daily(): Promise<DailyActivity[]> {
    const since = new Date(this.clock().getTime() - (DAILY_DAYS - 1) * DAY_MS);
    const rows = rowsOf<{
      day: string | Date;
      signups: number;
      tenants: number;
      checked_actions: number;
    }>(
      await this.db.execute(
        sql`select * from riskbound_operator_daily(${since.toISOString().slice(0, 10)}::date)`,
      ),
    );
    return rows.map((r) => ({
      day:
        typeof r.day === 'string' ? r.day.slice(0, 10) : r.day.toISOString().slice(0, 10),
      signups: r.signups,
      tenants: r.tenants,
      checked_actions: r.checked_actions,
    }));
  }

  // Sets one tenant's limit, for the operator. Takes effect on the next
  // request: the limit is read each time, only the count is cached.
  async setLimit(tenantId: string, input: SetLimit): Promise<void> {
    const [row] = rowsOf<{ ok: boolean }>(
      await this.db.execute(
        sql`select riskbound_set_action_limit(${tenantId}::uuid, ${input.action_limit}) as ok`,
      ),
    );
    if (!row?.ok) throw new NotFoundError('The organisation');
  }

  // The money in the actions checked over the last `days` days, by
  // currency and by what Riskbound answered. It counts what callers put in
  // `amount_minor`, so an action with no amount is not in it, and an amount
  // a caller got wrong is counted as sent.
  async value(tenantId: string, days: number): Promise<ValueView> {
    const since = new Date(this.clock().getTime() - days * 24 * 60 * 60 * 1000);
    const rows = await this.db
      .select({
        currency: sql<string>`coalesce(upper(${decisions.currency}), '')`,
        outcome: decisions.outcome,
        actions: sql<number>`count(*)::int`,
        total: sql<string>`coalesce(sum(${decisions.amountMinor}), 0)::text`,
      })
      .from(decisions)
      .where(
        and(
          eq(decisions.tenantId, tenantId),
          gte(decisions.createdAt, since),
          sql`${decisions.amountMinor} is not null`,
        ),
      )
      .groupBy(sql`1`, decisions.outcome);

    const byCurrency = new Map<string, CurrencyValue>();
    for (const row of rows) {
      const entry = byCurrency.get(row.currency) ?? {
        currency: row.currency,
        actions: 0,
        checked_minor: 0,
        allowed_minor: 0,
        held_minor: 0,
        blocked_minor: 0,
      };
      const total = Number(row.total);
      entry.actions += row.actions;
      entry.checked_minor += total;
      if (row.outcome === 'allow') entry.allowed_minor += total;
      else if (row.outcome === 'ask_human') entry.held_minor += total;
      else if (row.outcome === 'block') entry.blocked_minor += total;
      byCurrency.set(row.currency, entry);
    }
    return {
      days,
      since: since.toISOString(),
      currencies: [...byCurrency.values()].sort(
        (a, b) => b.checked_minor - a.checked_minor,
      ),
    };
  }

  async usage(tenantId: string): Promise<UsageView> {
    const { start, end } = monthOf(this.clock());
    const [used, included] = await Promise.all([
      this.count(tenantId, true),
      this.limitFor(tenantId, false),
    ]);
    return {
      period_start: start.toISOString(),
      period_end: end.toISOString(),
      checked_actions: used,
      included,
      remaining: included === null ? null : Math.max(0, included - used),
    };
  }
}
