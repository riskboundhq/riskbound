import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import { ForbiddenError, NotFoundError } from '../../common/errors';
import { agentTools, tenants, type ApiKeyRole } from '../../db/schema';
import type { Db } from '../../db/types';
import type { AlertsService } from '../alerts/alerts.service';
import { agentsHeldTo } from '../auth/api-keys.service';
import type { EventLog } from '../decisions/event-log';
import { screen } from '../screening/screening';

export const TOOLS = Symbol('TOOLS');

// The most tools one report may name.
export const MAX_TOOLS = 300;
// A row's last-seen time is written at most this often.
const SEEN_EVERY_MS = 60 * 60 * 1000;

const name = z.string().min(1).max(120);

export const toolsSeenSchema = z.object({
  agent: name,
  // The tool server's own name.
  server: z.string().min(1).max(200),
  tools: z
    .array(
      z.object({
        name,
        // SHA-256 of the definition, as hex.
        hash: z.string().regex(/^[0-9a-f]{64}$/),
        // Read for wording that tries to steer a model, and never stored.
        description: z.string().max(8000).optional(),
      }),
    )
    .max(MAX_TOOLS),
});
export type ToolsSeen = z.infer<typeof toolsSeenSchema>;

export const approveToolsSchema = z.object({
  agent: name,
  server: z.string().min(1).max(200),
  // Left out: every tool of this agent and server, as last seen.
  tools: z.array(name).min(1).max(MAX_TOOLS).optional(),
  actor: z.string().min(1).max(200).optional(),
});
export type ApproveTools = z.infer<typeof approveToolsSchema>;

export const toolsRuleSchema = z.object({
  approved_only: z.boolean(),
  actor: z.string().min(1).max(200).optional(),
});

// approved: seen as a person approved it. new: never approved.
// changed: approved once, and its definition is different now.
export type ToolStatus = 'approved' | 'new' | 'changed';

export interface ToolView {
  agent: string;
  server: string;
  tool: string;
  status: ToolStatus;
  // What screening found in its description, as codes.
  findings: string[];
  firstSeenAt: string;
  lastSeenAt: string;
  changedAt: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
}

interface Caller {
  role: ApiKeyRole;
  agents: readonly string[];
  bound?: boolean;
}

const statusOf = (seenHash: string, approvedHash: string | null): ToolStatus =>
  approvedHash === null ? 'new' : approvedHash === seenHash ? 'approved' : 'changed';

// The tools each agent is offered, and which a person approved
// (docs/adr/0038).
//
// A tool's definition is what the model reads to decide when to call it. A
// tool server can change it after a person looked. The gateway reports a
// hash of each definition; this remembers the hash a person approved and
// says when a tool no longer matches it. It does not decide a tool call:
// the gateway hides and refuses unapproved tools only when the organisation
// has turned that on.
export class ToolsService {
  constructor(
    private readonly deps: {
      db: Db;
      eventLog: EventLog;
      clock: Clock;
      alerts?: AlertsService;
    },
  ) {}

  // What the gateway reports when it lists an agent's tools. Returns each
  // tool's standing and whether only approved tools may be used.
  async seen(
    tenantId: string,
    input: ToolsSeen,
    caller?: Caller,
  ): Promise<{ approvedOnly: boolean; tools: { name: string; status: ToolStatus }[] }> {
    const { db, eventLog, clock } = this.deps;
    const heldTo = caller ? agentsHeldTo(caller) : null;
    if (caller && heldTo && !heldTo.includes(input.agent)) {
      throw new ForbiddenError(
        'agent_not_bound',
        `This ${caller.role} key is not bound to agent "${input.agent}"`,
      );
    }
    const now = clock();
    const [tenant] = await db
      .select({ approvedToolsOnly: tenants.approvedToolsOnly })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!tenant) throw new NotFoundError('tenant');

    // One tool once, the last report of it winning.
    const reported = new Map(input.tools.map((t) => [t.name, t]));
    const existing = await db
      .select()
      .from(agentTools)
      .where(
        and(
          eq(agentTools.tenantId, tenantId),
          eq(agentTools.agentKey, input.agent),
          eq(agentTools.server, input.server),
        ),
      );
    const known = new Map(existing.map((r) => [r.tool, r]));

    const injectionIn = (description: string | undefined): string[] =>
      description
        ? screen({}, { description }, { wording: false })
            .findings.map((f) => f.code)
            .filter((c) => c.startsWith('injection_'))
        : [];

    const out: { name: string; status: ToolStatus }[] = [];
    const changed: string[] = [];
    const injected: { tool: string; findings: string[] }[] = [];
    const changedEvents: { tool: string; from: string; to: string }[] = [];

    for (const tool of reported.values()) {
      const row = known.get(tool.name);
      if (!row) {
        const findings = injectionIn(tool.description);
        await db
          .insert(agentTools)
          .values({
            tenantId,
            agentKey: input.agent,
            server: input.server,
            tool: tool.name,
            seenHash: tool.hash,
            findings,
            firstSeenAt: now,
            lastSeenAt: now,
          })
          // Two sessions may report a new tool at the same moment.
          .onConflictDoNothing();
        if (findings.length) injected.push({ tool: tool.name, findings });
        out.push({ name: tool.name, status: 'new' });
        continue;
      }
      if (row.seenHash === tool.hash) {
        if (now.getTime() - row.lastSeenAt.getTime() > SEEN_EVERY_MS) {
          await db
            .update(agentTools)
            .set({ lastSeenAt: now })
            .where(eq(agentTools.id, row.id));
        }
        out.push({ name: tool.name, status: statusOf(row.seenHash, row.approvedHash) });
        continue;
      }
      // The definition is different from the last one seen.
      const findings = injectionIn(tool.description);
      await db
        .update(agentTools)
        .set({ seenHash: tool.hash, findings, lastSeenAt: now, changedAt: now })
        .where(eq(agentTools.id, row.id));
      const status = statusOf(tool.hash, row.approvedHash);
      // It matched what a person approved, and now it does not.
      if (row.approvedHash !== null && row.seenHash === row.approvedHash) {
        changed.push(tool.name);
        changedEvents.push({ tool: tool.name, from: row.seenHash, to: tool.hash });
      }
      if (findings.length) injected.push({ tool: tool.name, findings });
      out.push({ name: tool.name, status });
    }

    if (changedEvents.length) {
      await db.transaction(async (tx) => {
        await eventLog.append(tx, now, {
          tenantId,
          type: 'tool.changed',
          decisionId: null,
          payload: { agent: input.agent, server: input.server, tools: changedEvents },
        });
      });
    }
    // Not awaited, and it cannot throw.
    this.deps.alerts?.toolsSeen(tenantId, {
      agent: input.agent,
      server: input.server,
      changed,
      injected,
    });

    return { approvedOnly: tenant.approvedToolsOnly, tools: out };
  }

  async list(tenantId: string, agent?: string): Promise<ToolView[]> {
    const rows = await this.deps.db
      .select()
      .from(agentTools)
      .where(
        and(
          eq(agentTools.tenantId, tenantId),
          agent ? eq(agentTools.agentKey, agent) : undefined,
        ),
      )
      .orderBy(agentTools.agentKey, agentTools.server, agentTools.tool);
    return rows.map((r) => ({
      agent: r.agentKey,
      server: r.server,
      tool: r.tool,
      status: statusOf(r.seenHash, r.approvedHash),
      findings: r.findings,
      firstSeenAt: r.firstSeenAt.toISOString(),
      lastSeenAt: r.lastSeenAt.toISOString(),
      changedAt: r.changedAt?.toISOString() ?? null,
      approvedAt: r.approvedAt?.toISOString() ?? null,
      approvedBy: r.approvedBy,
    }));
  }

  // Approves tools as they were last seen. Recorded with each hash, so the
  // record says exactly which definition a person approved.
  async approve(
    tenantId: string,
    input: ApproveTools & { actor: string },
  ): Promise<{ approved: string[] }> {
    const { db, eventLog, clock } = this.deps;
    const now = clock();
    return db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(agentTools)
        .where(
          and(
            eq(agentTools.tenantId, tenantId),
            eq(agentTools.agentKey, input.agent),
            eq(agentTools.server, input.server),
            input.tools ? inArray(agentTools.tool, input.tools) : undefined,
          ),
        )
        .for('no key update');
      if (rows.length === 0) throw new NotFoundError('tool');
      const todo = rows.filter((r) => r.approvedHash !== r.seenHash);
      for (const r of todo) {
        await tx
          .update(agentTools)
          .set({ approvedHash: r.seenHash, approvedAt: now, approvedBy: input.actor })
          .where(eq(agentTools.id, r.id));
      }
      if (todo.length) {
        await eventLog.append(tx, now, {
          tenantId,
          type: 'tool.approved',
          decisionId: null,
          payload: {
            agent: input.agent,
            server: input.server,
            tools: todo.map((r) => ({ tool: r.tool, hash: r.seenHash })),
            actor: input.actor,
          },
        });
      }
      return { approved: todo.map((r) => r.tool) };
    });
  }

  // Whether only approved tools may be used, and how many are not approved.
  async rule(tenantId: string): Promise<{ approvedOnly: boolean; unapproved: number }> {
    const [tenant] = await this.deps.db
      .select({ approvedToolsOnly: tenants.approvedToolsOnly })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!tenant) throw new NotFoundError('tenant');
    return {
      approvedOnly: tenant.approvedToolsOnly,
      unapproved: await this.unapproved(this.deps.db, tenantId),
    };
  }

  // Turns the rule on or off. On, the gateway stops offering every tool
  // that is not approved, so the count of those is recorded with the change.
  async setRule(tenantId: string, on: boolean, actor: string) {
    const { db, eventLog, clock } = this.deps;
    const now = clock();
    return db.transaction(async (tx) => {
      const [tenant] = await tx
        .select({ approvedToolsOnly: tenants.approvedToolsOnly })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        // The same lock the evidence log takes (see EventLog.append).
        .for('no key update');
      if (!tenant) throw new NotFoundError('tenant');
      const unapproved = await this.unapproved(tx, tenantId);
      if (tenant.approvedToolsOnly !== on) {
        await tx
          .update(tenants)
          .set({ approvedToolsOnly: on })
          .where(eq(tenants.id, tenantId));
        await eventLog.append(tx, now, {
          tenantId,
          type: 'tenant.approved_tools_only_changed',
          decisionId: null,
          payload: { on, unapproved_tools: unapproved, actor },
        });
      }
      return { approvedOnly: on, unapproved };
    });
  }

  private async unapproved(db: Db, tenantId: string): Promise<number> {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(agentTools)
      .where(
        and(
          eq(agentTools.tenantId, tenantId),
          sql`${agentTools.approvedHash} is distinct from ${agentTools.seenHash}`,
        ),
      );
    return row?.n ?? 0;
  }
}
