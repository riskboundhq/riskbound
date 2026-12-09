import { and, asc, eq } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { ConflictError, NotFoundError } from '../../common/errors';
import { agents, tenants, type AgentStatus } from '../../db/schema';
import type { Db } from '../../db/types';
import type { AlertsService } from '../alerts/alerts.service';
import type { EventLog } from '../decisions/event-log';
import type { RunBudget } from '../limits/run';

export const AGENTS = Symbol('AGENTS');

export interface RegisterAgentInput {
  key: string;
  name: string;
  dailySpendCapMinor?: number | null;
  ratePerMinute?: number | null;
  runMaxActions?: number | null;
  runMaxSpendMinor?: number | null;
  runMaxMinutes?: number | null;
}

// The agent registry and both stop controls: per agent, and tenant-wide.
// Every change to a stop control is recorded as an event.
export class AgentsService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly eventLog: EventLog,
    // Told when the kill switch changes (docs/adr/0030).
    private readonly alerts?: AlertsService,
  ) {}

  async register(tenantId: string, input: RegisterAgentInput) {
    const [existing] = await this.db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.key, input.key)));
    if (existing) throw new ConflictError(`Agent "${input.key}" is already registered`);

    const [row] = await this.db
      .insert(agents)
      .values({
        tenantId,
        key: input.key,
        name: input.name,
        dailySpendCapMinor: input.dailySpendCapMinor ?? null,
        ratePerMinute: input.ratePerMinute ?? null,
        runMaxActions: input.runMaxActions ?? null,
        runMaxSpendMinor: input.runMaxSpendMinor ?? null,
        runMaxMinutes: input.runMaxMinutes ?? null,
      })
      .returning();
    return row!;
  }

  async getTenant(tenantId: string) {
    const [tenant] = await this.db
      .select({
        id: tenants.id,
        name: tenants.name,
        killSwitch: tenants.killSwitch,
        killSwitchReason: tenants.killSwitchReason,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!tenant) throw new NotFoundError('tenant');
    return tenant;
  }

  async list(tenantId: string) {
    return this.db
      .select()
      .from(agents)
      .where(eq(agents.tenantId, tenantId))
      .orderBy(asc(agents.key));
  }

  async setStatus(tenantId: string, key: string, status: AgentStatus, actor: string) {
    const now = this.clock();
    return this.db.transaction(async (tx) => {
      const [agent] = await tx
        .select()
        .from(agents)
        .where(and(eq(agents.tenantId, tenantId), eq(agents.key, key)))
        // Only non-key columns change, so NO KEY UPDATE is enough, and it
        // does not wait on decisions that reference this agent.
        .for('no key update');
      if (!agent) throw new NotFoundError(`agent "${key}"`);
      // A killed agent stays killed. Bringing it back means registering a new one.
      if (agent.status === 'killed' && status !== 'killed') {
        throw new ConflictError('A killed agent cannot be reactivated');
      }

      await tx
        .update(agents)
        .set({ status, updatedAt: now })
        .where(eq(agents.id, agent.id));
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'agent.status_changed',
        decisionId: null,
        payload: { agent: key, from: agent.status, to: status, actor },
      });
      return { key, status };
    });
  }

  // Sets the budget for each run of an agent. It applies from the next
  // action, to runs that are already under way too.
  async setRunBudget(tenantId: string, key: string, budget: RunBudget, actor: string) {
    const now = this.clock();
    return this.db.transaction(async (tx) => {
      const [agent] = await tx
        .select()
        .from(agents)
        .where(and(eq(agents.tenantId, tenantId), eq(agents.key, key)))
        .for('no key update');
      if (!agent) throw new NotFoundError(`agent "${key}"`);

      await tx
        .update(agents)
        .set({ ...budget, updatedAt: now })
        .where(eq(agents.id, agent.id));
      const named = (b: RunBudget) => ({
        max_actions: b.runMaxActions,
        max_spend_minor: b.runMaxSpendMinor,
        max_minutes: b.runMaxMinutes,
      });
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'agent.run_budget_changed',
        decisionId: null,
        payload: { agent: key, from: named(agent), to: named(budget), actor },
      });
      return { key, runBudget: named(budget) };
    });
  }

  async setKillSwitch(tenantId: string, on: boolean, actor: string, reason?: string) {
    const now = this.clock();
    const result = await this.db.transaction(async (tx) => {
      const [tenant] = await tx
        .select()
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        // The same lock the evidence log takes (see EventLog.append).
        .for('no key update');
      if (!tenant) throw new NotFoundError('tenant');

      await tx
        .update(tenants)
        .set({ killSwitch: on, killSwitchReason: on ? (reason ?? null) : null })
        .where(eq(tenants.id, tenantId));
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'tenant.kill_switch_changed',
        decisionId: null,
        payload: { on, reason: reason ?? null, actor },
      });
      return { killSwitch: on };
    });
    // After the change is committed, and never part of it.
    this.alerts?.killSwitchChanged(tenantId, on, actor);
    return result;
  }
}
