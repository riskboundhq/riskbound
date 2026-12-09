import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { startOfUtcDay } from '../../common/clock';
import { agentMinutes, decisions, type DecisionStatus } from '../../db/schema';
import type { Db } from '../../db/types';

// Statuses that count against the daily cap. An action waiting for approval
// counts too, so a queue of pending requests cannot be used to get past it.
// The database holds the same list in riskbound_spend_counts (drizzle/0027).
export const COUNTED: DecisionStatus[] = [
  'allowed',
  'pending_approval',
  'approved',
  'executed',
];

// What the agent has spent since the start of the UTC day. Read from the
// running totals the database keeps for each minute (docs/adr/0032), so the
// cost does not grow with the number of decisions the agent has made.
export async function spentTodayMinor(
  db: Db,
  tenantId: string,
  agentId: string,
  now: Date,
): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${agentMinutes.spentMinor}), 0)` })
    .from(agentMinutes)
    .where(
      and(
        eq(agentMinutes.tenantId, tenantId),
        eq(agentMinutes.agentId, agentId),
        gte(agentMinutes.minute, startOfUtcDay(now)),
      ),
    );
  return Number(row?.total ?? 0);
}

// The same figure added up from the decisions themselves. Slow for a busy
// agent. Tests use it to check the running totals.
export async function spentTodayFromDecisions(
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
      ),
    );
  return Number(row?.total ?? 0);
}
