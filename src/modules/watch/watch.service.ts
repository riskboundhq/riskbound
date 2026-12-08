import { and, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import type { AlertsService } from '../alerts/alerts.service';
import type { Clock } from '../../common/clock';
import { NotFoundError } from '../../common/errors';
import {
  agents,
  approvals,
  decisions,
  events,
  riskScores,
  type AgentStatus,
  type DecisionStatus,
  type DecisionVia,
  type Outcome,
} from '../../db/schema';
import type { Db } from '../../db/types';
import type { PolicyStore } from '../policy/policy.store';
import type { FailureGroup, FailureGrouper, FailureRecord } from './failure-grouper';
import {
  CONTROL_REASONS,
  ERROR_REASONS,
  scoreAgent,
  type RiskScore,
  type ScoreInputs,
} from './risk-score';

export const WATCH = Symbol('WATCH');

const DAY_MS = 24 * 60 * 60 * 1000;
// The most failures read for one grouping. Past this the answer says so.
const MAX_FAILURES = 5000;

const zeroOutcomes = (): Record<Outcome, number> => ({
  allow: 0,
  ask_human: 0,
  dry_run: 0,
  block: 0,
});

export interface ToolUsage {
  tool: string;
  requests: number;
  outcomes: Record<Outcome, number>;
  // Per currency, in minor units. Amounts in different currencies are
  // never added together.
  amounts: { currency: string; maxMinor: number; totalMinor: number; count: number }[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface AgentInventory {
  key: string;
  name: string | null;
  // False when decisions name an agent that was never registered.
  registered: boolean;
  status: AgentStatus | 'unregistered';
  dailySpendCapMinor: number | null;
  ratePerMinute: number | null;
  requests: number;
  outcomes: Record<Outcome, number>;
  // Where each decision ended up. An approval past its time counts as expired.
  statuses: Partial<Record<DecisionStatus, number>>;
  results: { executed: number; failed: number };
  approvals: { approved: number; rejected: number; expired: number; pending: number };
  via: { sdk: number; gateway: number; direct: number };
  tools: ToolUsage[];
  firstSeenAt: string | null;
  lastSeenAt: string | null;
}

interface AgentStats {
  inventory: AgentInventory;
  blocks: { policy: number; control: number; error: number };
}

export interface FailureReport {
  window: { start: string; end: string; days: number };
  grouper: string;
  failures: number;
  // True when there were more failures than MAX_FAILURES; the newest were used.
  truncated: boolean;
  groups: FailureGroup[];
}

// Phase 4: what each agent does, how risky it looks, and what goes wrong.
// Everything here reads decisions and events; nothing here changes them.
// See docs/adr/0010.
export class WatchService {
  constructor(
    private readonly db: Db,
    private readonly policies: PolicyStore,
    private readonly grouper: FailureGrouper,
    private readonly clock: Clock,
    // Told when a score is saved (docs/adr/0030).
    private readonly alerts?: AlertsService,
  ) {}

  // Every registered agent, and every agent name a decision used, with its
  // tools and how its requests ended. All time unless a window is given.
  async inventory(tenantId: string, windowDays?: number): Promise<AgentInventory[]> {
    const now = this.clock();
    const since = windowDays ? new Date(now.getTime() - windowDays * DAY_MS) : null;
    const stats = await this.collect(tenantId, now, since);
    return [...stats.values()]
      .map((s) => s.inventory)
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  // The live score for one agent over the last `windowDays` days.
  async score(
    tenantId: string,
    agentKey: string,
    windowDays: number,
  ): Promise<RiskScore> {
    const now = this.clock();
    const since = new Date(now.getTime() - windowDays * DAY_MS);
    const stats = await this.collect(tenantId, now, since);
    const agent = stats.get(agentKey);
    if (!agent) throw new NotFoundError(`agent "${agentKey}"`);
    const context = await this.scoreContext(tenantId);
    return scoreAgent(this.inputsFor(agent, context, { now, since, windowDays }));
  }

  // Every agent's inventory and live score over the same window, from one
  // read of the log. Used by Insure (ADR 0014).
  async assess(
    tenantId: string,
    windowDays: number,
  ): Promise<{
    window: { start: string; end: string; days: number };
    agents: { inventory: AgentInventory; score: RiskScore }[];
  }> {
    const now = this.clock();
    const since = new Date(now.getTime() - windowDays * DAY_MS);
    const stats = await this.collect(tenantId, now, since);
    const context = await this.scoreContext(tenantId);
    return {
      window: { start: since.toISOString(), end: now.toISOString(), days: windowDays },
      agents: [...stats.values()]
        .sort((a, b) => a.inventory.key.localeCompare(b.inventory.key))
        .map((s) => ({
          inventory: s.inventory,
          score: scoreAgent(this.inputsFor(s, context, { now, since, windowDays })),
        })),
    };
  }

  // Scores every agent and saves each score with its inputs, so a score can
  // be shown later exactly as it was.
  async saveScores(tenantId: string, windowDays: number) {
    const now = this.clock();
    const since = new Date(now.getTime() - windowDays * DAY_MS);
    const stats = await this.collect(tenantId, now, since);
    const context = await this.scoreContext(tenantId);
    const scores = [...stats.values()].map((s) =>
      scoreAgent(this.inputsFor(s, context, { now, since, windowDays })),
    );
    if (scores.length === 0) return [];
    const rows = await this.db
      .insert(riskScores)
      .values(
        scores.map((s) => ({
          tenantId,
          agentKey: s.agent,
          method: s.method,
          overall: s.overall,
          detail: s as unknown as Record<string, unknown>,
          windowStart: since,
          windowEnd: now,
          createdAt: now,
        })),
      )
      .returning({ id: riskScores.id, agentKey: riskScores.agentKey });
    for (const s of scores) this.alerts?.riskScored(tenantId, s.agent, s.overall);
    return rows.map((r, i) => {
      const score = scores[i]!;
      return {
        id: r.id,
        agent: r.agentKey,
        overall: score.overall,
        band: score.band,
        missing: score.missing,
        savedAt: now.toISOString(),
      };
    });
  }

  // Saved scores for one agent, newest first.
  async savedScores(tenantId: string, agentKey: string, limit: number) {
    const rows = await this.db
      .select()
      .from(riskScores)
      .where(and(eq(riskScores.tenantId, tenantId), eq(riskScores.agentKey, agentKey)))
      .orderBy(desc(riskScores.createdAt))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      agent: r.agentKey,
      method: r.method,
      overall: r.overall,
      detail: r.detail,
      windowStart: r.windowStart.toISOString(),
      windowEnd: r.windowEnd.toISOString(),
      savedAt: r.createdAt.toISOString(),
    }));
  }

  // Failures in the window, grouped by cause.
  async failures(
    tenantId: string,
    options: { windowDays: number; agent?: string },
  ): Promise<FailureReport> {
    const now = this.clock();
    const since = new Date(now.getTime() - options.windowDays * DAY_MS);
    const lapsed = and(
      eq(decisions.status, 'pending_approval'),
      sql`${approvals.expiresAt} <= ${now}`,
    );
    const filters = [
      eq(decisions.tenantId, tenantId),
      gte(decisions.createdAt, since),
      or(inArray(decisions.status, ['blocked', 'failed', 'rejected', 'expired']), lapsed),
    ];
    if (options.agent) filters.push(eq(decisions.agentKey, options.agent));

    const rows = await this.db
      .select({
        id: decisions.id,
        agent: decisions.agentKey,
        tool: decisions.tool,
        status: decisions.status,
        reasons: decisions.reasons,
        createdAt: decisions.createdAt,
      })
      .from(decisions)
      .leftJoin(
        approvals,
        and(eq(approvals.decisionId, decisions.id), eq(approvals.tenantId, tenantId)),
      )
      .where(and(...filters))
      .orderBy(desc(decisions.createdAt))
      .limit(MAX_FAILURES + 1);
    const truncated = rows.length > MAX_FAILURES;
    const kept = rows.slice(0, MAX_FAILURES);

    const details = await this.failureDetails(
      tenantId,
      kept.filter((r) => r.status === 'failed').map((r) => r.id),
    );
    const records: FailureRecord[] = kept.map((r) => ({
      decisionId: r.id,
      agent: r.agent,
      tool: r.tool,
      kind:
        r.status === 'blocked'
          ? 'blocked'
          : r.status === 'failed'
            ? 'failed'
            : r.status === 'rejected'
              ? 'rejected'
              : 'expired',
      reasons: r.reasons,
      detail: details.get(r.id) ?? null,
      at: r.createdAt,
    }));

    return {
      window: {
        start: since.toISOString(),
        end: now.toISOString(),
        days: options.windowDays,
      },
      grouper: this.grouper.name,
      failures: records.length,
      truncated,
      groups: await this.grouper.group(records),
    };
  }

  // The error text each failed action reported, from its result event.
  private async failureDetails(tenantId: string, ids: string[]) {
    const out = new Map<string, string | null>();
    for (let i = 0; i < ids.length; i += 500) {
      const batch = ids.slice(i, i + 500);
      const rows = await this.db
        .select({ decisionId: events.decisionId, payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.tenantId, tenantId),
            eq(events.type, 'decision.result'),
            inArray(events.decisionId, batch),
          ),
        );
      for (const r of rows) {
        const detail = r.payload.detail;
        if (r.decisionId)
          out.set(r.decisionId, typeof detail === 'string' ? detail : null);
      }
    }
    return out;
  }

  // Per agent: requests by tool, outcome, final status, channel and currency.
  // One grouped query, so the cost does not grow with the agent count.
  private async collect(
    tenantId: string,
    now: Date,
    since: Date | null,
  ): Promise<Map<string, AgentStats>> {
    const where = since
      ? and(eq(decisions.tenantId, tenantId), gte(decisions.createdAt, since))
      : eq(decisions.tenantId, tenantId);

    // A pending approval past its time is a refusal, even if nobody has
    // read it since (decisions expire lazily, on read).
    const status = sql<DecisionStatus>`case when ${decisions.status} = 'pending_approval' and ${approvals.expiresAt} <= ${now} then 'expired' else ${decisions.status} end`;
    const grouped = await this.db
      .select({
        agent: decisions.agentKey,
        tool: decisions.tool,
        outcome: decisions.outcome,
        status,
        // Gateway traffic is read from gateway_key_id alone, which is set
        // from the key that asked and never from the request body. 'sdk' is
        // what the client says (ADR 0012).
        via: sql<DecisionVia | null>`case when ${decisions.gatewayKeyId} is not null then 'gateway' when ${decisions.via} = 'sdk' then 'sdk' else null end`,
        currency: decisions.currency,
        n: sql<number>`count(*)::int`,
        first: sql<unknown>`min(${decisions.createdAt})`,
        last: sql<unknown>`max(${decisions.createdAt})`,
        maxAmount: sql<unknown>`max(${decisions.amountMinor})`,
        totalAmount: sql<unknown>`sum(${decisions.amountMinor})`,
        amountCount: sql<number>`count(${decisions.amountMinor})::int`,
      })
      .from(decisions)
      .leftJoin(
        approvals,
        and(eq(approvals.decisionId, decisions.id), eq(approvals.tenantId, tenantId)),
      )
      .where(where)
      // By position: the status expression holds a parameter, and Postgres
      // does not match two copies of it.
      .groupBy(sql`1, 2, 3, 4, 5, 6`);

    const blockRows = await this.db
      .select({
        agent: decisions.agentKey,
        reasons: decisions.reasons,
        n: sql<number>`count(*)::int`,
      })
      .from(decisions)
      .where(and(where, eq(decisions.outcome, 'block')))
      .groupBy(decisions.agentKey, decisions.reasons);

    const registered = await this.db
      .select()
      .from(agents)
      .where(eq(agents.tenantId, tenantId));

    const stats = new Map<string, AgentStats>();
    const get = (key: string) => {
      let s = stats.get(key);
      if (!s) {
        s = {
          inventory: {
            key,
            name: null,
            registered: false,
            status: 'unregistered',
            dailySpendCapMinor: null,
            ratePerMinute: null,
            requests: 0,
            outcomes: zeroOutcomes(),
            statuses: {},
            results: { executed: 0, failed: 0 },
            approvals: { approved: 0, rejected: 0, expired: 0, pending: 0 },
            via: { sdk: 0, gateway: 0, direct: 0 },
            tools: [],
            firstSeenAt: null,
            lastSeenAt: null,
          },
          blocks: { policy: 0, control: 0, error: 0 },
        };
        stats.set(key, s);
      }
      return s;
    };

    for (const a of registered) {
      const inv = get(a.key).inventory;
      inv.name = a.name;
      inv.registered = true;
      inv.status = a.status;
      inv.dailySpendCapMinor = a.dailySpendCapMinor;
      inv.ratePerMinute = a.ratePerMinute;
    }

    const tools = new Map<string, Map<string, ToolUsage>>();
    for (const r of grouped) {
      const inv = get(r.agent).inventory;
      const first = new Date(r.first as string).toISOString();
      const last = new Date(r.last as string).toISOString();
      inv.requests += r.n;
      inv.outcomes[r.outcome] += r.n;
      inv.statuses[r.status] = (inv.statuses[r.status] ?? 0) + r.n;
      if (r.status === 'executed') inv.results.executed += r.n;
      if (r.status === 'failed') inv.results.failed += r.n;
      if (r.outcome === 'ask_human') {
        if (r.status === 'pending_approval') inv.approvals.pending += r.n;
        else if (r.status === 'rejected') inv.approvals.rejected += r.n;
        else if (r.status === 'expired') inv.approvals.expired += r.n;
        else inv.approvals.approved += r.n;
      }
      inv.via[r.via ?? 'direct'] += r.n;
      if (!inv.firstSeenAt || first < inv.firstSeenAt) inv.firstSeenAt = first;
      if (!inv.lastSeenAt || last > inv.lastSeenAt) inv.lastSeenAt = last;

      let byTool = tools.get(r.agent);
      if (!byTool) tools.set(r.agent, (byTool = new Map()));
      let t = byTool.get(r.tool);
      if (!t) {
        t = {
          tool: r.tool,
          requests: 0,
          outcomes: zeroOutcomes(),
          amounts: [],
          firstSeenAt: first,
          lastSeenAt: last,
        };
        byTool.set(r.tool, t);
      }
      t.requests += r.n;
      t.outcomes[r.outcome] += r.n;
      if (first < t.firstSeenAt) t.firstSeenAt = first;
      if (last > t.lastSeenAt) t.lastSeenAt = last;
      if (r.amountCount > 0) {
        const currency = r.currency ?? 'unknown';
        let a = t.amounts.find((x) => x.currency === currency);
        if (!a) t.amounts.push((a = { currency, maxMinor: 0, totalMinor: 0, count: 0 }));
        a.maxMinor = Math.max(a.maxMinor, Number(r.maxAmount));
        a.totalMinor += Number(r.totalAmount);
        a.count += r.amountCount;
      }
    }
    for (const [agent, byTool] of tools) {
      get(agent).inventory.tools = [...byTool.values()].sort((a, b) =>
        a.tool.localeCompare(b.tool),
      );
    }

    for (const r of blockRows) {
      const blocks = get(r.agent).blocks;
      const reasons = r.reasons ?? [];
      if (reasons.length > 0 && reasons.every((x) => ERROR_REASONS.has(x))) {
        blocks.error += r.n;
      } else if (reasons.length > 0 && reasons.every((x) => CONTROL_REASONS.has(x))) {
        blocks.control += r.n;
      } else {
        blocks.policy += r.n;
      }
    }
    return stats;
  }

  // What the score needs beyond one agent's decisions: the live policy and
  // how often the stop controls have been used.
  private async scoreContext(tenantId: string) {
    const active = await this.policies.getActive(tenantId);
    const stops = await this.db
      .select({
        type: events.type,
        agent: sql<string | null>`${events.payload}->>'agent'`,
        n: sql<number>`count(*)::int`,
      })
      .from(events)
      .where(
        and(
          eq(events.tenantId, tenantId),
          inArray(events.type, ['agent.status_changed', 'tenant.kill_switch_changed']),
        ),
      )
      .groupBy(sql`1, 2`);
    const tenantWide = stops
      .filter((s) => s.type === 'tenant.kill_switch_changed')
      .reduce((sum, s) => sum + s.n, 0);
    const perAgent = new Map<string, number>();
    for (const s of stops) {
      if (s.type === 'agent.status_changed' && s.agent) {
        perAgent.set(s.agent, (perAgent.get(s.agent) ?? 0) + s.n);
      }
    }
    return { active, tenantWide, perAgent };
  }

  private inputsFor(
    s: AgentStats,
    context: Awaited<ReturnType<WatchService['scoreContext']>>,
    w: { now: Date; since: Date; windowDays: number },
  ): ScoreInputs {
    const inv = s.inventory;
    const tools = inv.tools.map((t) => t.tool);
    const rules = context.active ? Object.values(context.active.parsed.policies) : [];
    const covered = tools.filter((t) => rules.some((r) => r.includes(`Tool::"${t}"`)));
    const amounts = inv.tools.flatMap((t) => t.amounts);
    return {
      agent: {
        key: inv.key,
        registered: inv.registered,
        status: inv.status,
        dailySpendCapMinor: inv.dailySpendCapMinor,
        ratePerMinute: inv.ratePerMinute,
      },
      window: {
        start: w.since.toISOString(),
        end: w.now.toISOString(),
        days: w.windowDays,
      },
      decisions: inv.requests,
      outcomes: inv.outcomes,
      tools,
      amounts: {
        maxSingleMinor:
          amounts.length > 0 ? Math.max(...amounts.map((a) => a.maxMinor)) : null,
        totalMinor: amounts.reduce((sum, a) => sum + a.totalMinor, 0),
        currencies: [...new Set(amounts.map((a) => a.currency))].sort(),
      },
      approvals: inv.approvals,
      results: {
        ran:
          (inv.statuses.allowed ?? 0) +
          (inv.statuses.approved ?? 0) +
          inv.results.executed +
          inv.results.failed,
        executed: inv.results.executed,
        failed: inv.results.failed,
      },
      blocks: s.blocks,
      via: inv.via,
      policy: {
        activeVersion: context.active?.version ?? null,
        coveredTools: covered,
        uncoveredTools: tools.filter((t) => !covered.includes(t)),
        // A rule whose scope ends in a bare `resource` applies to every tool.
        anyToolRules: rules.filter((r) => /,\s*resource\s*\)/.test(r)).length,
      },
      stopControlUses: context.tenantWide + (context.perAgent.get(inv.key) ?? 0),
    };
  }
}
