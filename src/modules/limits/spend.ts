import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { startOfUtcDay } from '../../common/clock';
import { decisions, type DecisionStatus } from '../../db/schema';
import type { Db } from '../../db/types';

// Statuses that count against the daily cap. An action waiting for approval
// counts too, so a queue of pending requests cannot be used to get past it.
const COUNTED: DecisionStatus[] = ['allowed', 'pending_approval', 'approved', 'executed'];

export async function spentTodayMinor(
  db: Db,
  tenantId: string,
  agentId: string,
  now: Date,
): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${decisions.amountMinor}), 0)` })
    .from(decisions)
    .where(
      and(
        eq(decisions.tenantId, tenantId),
        eq(decisions.agentId, agentId),
        gte(decisions.createdAt, startOfUtcDay(now)),
        inArray(decisions.status, COUNTED),
        // Lets the database use the index of decisions that carry an amount.
        isNotNull(decisions.amountMinor),
      ),
    );
  return Number(row?.total ?? 0);
}
