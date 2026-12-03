import { and, eq, gte, sql } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { DomainError } from '../../common/errors';
import { decisions, tenants } from '../../db/schema';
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
  ) {}

  private async limitFor(tenantId: string): Promise<number | null> {
    const [tenant] = await this.db
      .select({ actionLimit: tenants.actionLimit })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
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
    if (used >= limit) throw new QuotaExceededError(limit);
    const cached = this.counts.get(tenantId);
    if (cached) cached.count += 1;
  }

  async usage(tenantId: string): Promise<UsageView> {
    const { start, end } = monthOf(this.clock());
    const [used, included] = await Promise.all([
      this.count(tenantId, true),
      this.limitFor(tenantId),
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
