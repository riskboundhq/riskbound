import { and, desc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import {
  agents,
  approvals,
  decisions,
  events,
  policies,
  riskScores,
  runSteps,
  runs,
  tenants,
  traceSettings,
} from '../../db/schema';
import type { Db } from '../../db/types';
import type { EvidenceService } from '../evidence/evidence.service';

// Reads what a tenant's records show for one time window, once, so every
// control and every framework item is backed by the same snapshot. It only
// reads. The event log is the source wherever it can be: decisions and
// approvals are read models, events are the evidence (ADR 0004).

export interface EvidenceWindow {
  from: Date;
  to: Date;
}

// One event, as an auditor can find it in the signed export by its seq.
// Only named fields of the payload are kept. Params and free text are left
// out on purpose: they can hold customer data, and a pack is passed around.
export interface EventSample {
  seq: number;
  type: string;
  created_at: string;
  decision_id: string | null;
  fields: Record<string, unknown>;
}

export const SAMPLE_KINDS = [
  'decisions',
  'policy_decisions',
  'approvals',
  'policy_activations',
  'stops',
  'limit_blocks',
  'error_blocks',
  'unknown_agent_blocks',
  'results',
  'failed_results',
  'gateway',
] as const;
export type SampleKind = (typeof SAMPLE_KINDS)[number];

const SAMPLE_LIMIT = 5;

export interface TenantEvidence {
  tenantId: string;
  // The organisation's name, for the title of a report. Not in a pack.
  tenantName: string | null;
  window: { from: string; to: string };
  events: {
    total: number;
    firstSeq: number | null;
    lastSeq: number | null;
    byType: Record<string, number>;
  };
  decisions: {
    total: number;
    byOutcome: Record<string, number>;
    // Block decisions by their reason, such as spend_cap or kill_switch.
    // A block from Cedar policy has its policy reason here instead.
    blockReasons: Record<string, number>;
    // As the client said. Self-reported (ADR 0010).
    byVia: { sdk: number; gateway: number; direct: number };
    // Decisions that reached the Cedar policy check.
    policyEvaluated: number;
    policyVersions: number[];
  };
  approvals: {
    opened: number;
    resolved: { approved: number; rejected: number };
    byChannel: Record<string, number>;
    expired: number;
    pendingNow: number;
  };
  results: Record<string, number>;
  failuresByTool: { tool: string; count: number }[];
  policies: {
    activeVersion: number | null;
    activeSourceHash: string | null;
    activatedAt: string | null;
    versionsTotal: number;
    activationsInWindow: number;
  };
  agents: {
    total: number;
    byStatus: Record<string, number>;
    withRateLimit: number;
    withSpendCap: number;
    // Distinct agents and tools seen in decisions in the window.
    seenAgents: number;
    seenTools: number;
  };
  killSwitch: { on: boolean; changesInWindow: number; agentStatusChanges: number };
  riskScores: { saved: number; agents: number };
  // Traces (ADR 0029), from the runs started and the steps received in the
  // window.
  traces: {
    runs: number;
    // Runs closed and sealed with a run.closed event in the window.
    sealed: number;
    steps: number;
    // Steps the gateway recorded itself, as opposed to steps an agent
    // reported.
    gatewaySteps: number;
    // Decisions in the window that name the run they were made in.
    decisionsInRuns: number;
    // Whether this tenant keeps the text of its traces.
    storesText: boolean;
  };
  // Content screening (ADR 0027), from the decisions made in the window.
  screening: {
    // Decisions whose event carries a screening record.
    screened: number;
    withFindings: number;
    secrets: number;
    pii: number;
    injection: number;
    // Whether the live policy has a rule that reads what screening found.
    policyReads: boolean;
  };
  // The whole log, not only the window: a chain is checked from the start.
  verify: {
    ok: boolean;
    checked: number;
    problem: string | null;
    brokenAtSeq: number | null;
    chainOk: boolean;
    signed: number;
    unsigned: number;
    invalid: number;
    fullySigned: boolean;
    keyIds: string[];
    headSeq: number | null;
    headHash: string | null;
  };
  seals: {
    enabled: boolean;
    count: number;
    sealedThroughSeq: number | null;
    unsealedCount: number;
    findings: number;
  };
  samples: Record<SampleKind, EventSample[]>;
}

const LIMIT_REASONS = [
  'rate_limited',
  'spend_cap',
  'run_action_cap',
  'run_spend_cap',
  'run_time_cap',
];
const ERROR_REASONS = ['limit_error', 'policy_error', 'no_active_policy'];
const STOP_REASONS = ['kill_switch', 'agent_paused', 'agent_killed', 'run_stopped'];

// The payload fields each event type may show in a sample.
const SAMPLE_FIELDS: Record<string, string[]> = {
  'decision.made': [
    'agent',
    'tool',
    'outcome',
    'reasons',
    'policy_version',
    'via',
    'approval_id',
  ],
  'approval.resolved': ['approval_id', 'status', 'resolved_by', 'channel'],
  'approval.expired': ['approval_id'],
  'decision.result': ['status'],
  'policy.activated': ['version', 'source_hash', 'actor'],
  'agent.status_changed': ['agent', 'from', 'to', 'actor'],
  'tenant.kill_switch_changed': ['on', 'actor'],
};

export class EvidenceCollector {
  constructor(
    private readonly db: Db,
    private readonly evidence: EvidenceService,
  ) {}

  async collect(tenantId: string, window: EvidenceWindow): Promise<TenantEvidence> {
    const inWindow = and(
      eq(events.tenantId, tenantId),
      gte(events.createdAt, window.from),
      lte(events.createdAt, window.to),
    )!;
    const made = and(inWindow, eq(events.type, 'decision.made'))!;
    const outcome = sql<string>`${events.payload}->>'outcome'`;
    const firstReason = sql<string>`${events.payload}->'reasons'->>0`;
    const hasPolicyVersion = sql`${events.payload}->>'policy_version' is not null`;

    const [
      byType,
      byOutcome,
      blockReasons,
      byVia,
      policyVersions,
      resolvedRows,
      resultRows,
      failuresByTool,
      pendingNow,
      activePolicy,
      versionsTotal,
      agentRows,
      seen,
      tenant,
      scores,
      head,
      report,
      samples,
    ] = await Promise.all([
      this.db
        .select({
          type: events.type,
          count: sql<number>`count(*)::int`,
          firstSeq: sql<unknown>`min(${events.seq})`,
          lastSeq: sql<unknown>`max(${events.seq})`,
        })
        .from(events)
        .where(inWindow)
        .groupBy(events.type),
      this.db
        .select({ key: outcome, count: sql<number>`count(*)::int` })
        .from(events)
        .where(made)
        .groupBy(outcome),
      this.db
        .select({ key: firstReason, count: sql<number>`count(*)::int` })
        .from(events)
        .where(and(made, sql`${outcome} = 'block'`))
        .groupBy(firstReason),
      this.db
        .select({
          key: sql<string | null>`${events.payload}->>'via'`,
          count: sql<number>`count(*)::int`,
        })
        .from(events)
        .where(made)
        .groupBy(sql`${events.payload}->>'via'`),
      this.db
        .select({
          version: sql<unknown>`(${events.payload}->>'policy_version')::int`,
          count: sql<number>`count(*)::int`,
        })
        .from(events)
        .where(and(made, hasPolicyVersion))
        .groupBy(sql`(${events.payload}->>'policy_version')::int`),
      this.db
        .select({
          status: sql<string>`${events.payload}->>'status'`,
          channel: sql<string | null>`${events.payload}->>'channel'`,
          count: sql<number>`count(*)::int`,
        })
        .from(events)
        .where(and(inWindow, eq(events.type, 'approval.resolved')))
        .groupBy(sql`${events.payload}->>'status'`, sql`${events.payload}->>'channel'`),
      this.db
        .select({
          key: sql<string>`${events.payload}->>'status'`,
          count: sql<number>`count(*)::int`,
        })
        .from(events)
        .where(and(inWindow, eq(events.type, 'decision.result')))
        .groupBy(sql`${events.payload}->>'status'`),
      // Failed actions by tool. Read from the decisions read model, which
      // holds the tool next to the final status.
      this.db
        .select({ tool: decisions.tool, count: sql<number>`count(*)::int` })
        .from(decisions)
        .where(
          and(
            eq(decisions.tenantId, tenantId),
            eq(decisions.status, 'failed'),
            gte(decisions.createdAt, window.from),
            lte(decisions.createdAt, window.to),
          ),
        )
        .groupBy(decisions.tool)
        .orderBy(desc(sql`count(*)`), decisions.tool),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(approvals)
        .where(and(eq(approvals.tenantId, tenantId), eq(approvals.status, 'pending'))),
      this.db
        .select()
        .from(policies)
        .where(and(eq(policies.tenantId, tenantId), eq(policies.active, true))),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(policies)
        .where(eq(policies.tenantId, tenantId)),
      this.db
        .select({
          status: agents.status,
          count: sql<number>`count(*)::int`,
          withRate: sql<number>`count(${agents.ratePerMinute})::int`,
          withCap: sql<number>`count(${agents.dailySpendCapMinor})::int`,
        })
        .from(agents)
        .where(eq(agents.tenantId, tenantId))
        .groupBy(agents.status),
      this.db
        .select({
          agents: sql<number>`count(distinct ${events.payload}->>'agent')::int`,
          tools: sql<number>`count(distinct ${events.payload}->>'tool')::int`,
        })
        .from(events)
        .where(made),
      this.db
        .select({ killSwitch: tenants.killSwitch, name: tenants.name })
        .from(tenants)
        .where(eq(tenants.id, tenantId)),
      this.db
        .select({
          saved: sql<number>`count(*)::int`,
          agents: sql<number>`count(distinct ${riskScores.agentKey})::int`,
        })
        .from(riskScores)
        .where(
          and(
            eq(riskScores.tenantId, tenantId),
            gte(riskScores.createdAt, window.from),
            lte(riskScores.createdAt, window.to),
          ),
        ),
      this.db
        .select({ seq: events.seq, hash: events.hash })
        .from(events)
        .where(eq(events.tenantId, tenantId))
        .orderBy(desc(events.seq))
        .limit(1),
      this.evidence.verify(tenantId),
      this.samples(inWindow, made, outcome, firstReason, hasPolicyVersion),
    ]);

    const findings = sql`${events.payload}->'screening'->'findings'`;
    const withCode = (prefix: string) =>
      sql<number>`count(*) filter (where jsonb_path_exists(${findings}, ${`$[*] ? (@.code starts with "${prefix}")`}::jsonpath))::int`;
    const [screened] = await this.db
      .select({
        screened: sql<number>`count(*) filter (where jsonb_typeof(${findings}) = 'array')::int`,
        withFindings: sql<number>`count(*) filter (where jsonb_typeof(${findings}) = 'array' and jsonb_array_length(${findings}) > 0)::int`,
        secrets: withCode('secret_'),
        pii: withCode('pii_'),
        injection: withCode('injection_'),
      })
      .from(events)
      .where(made);

    const [[tracedRuns], [tracedSteps], [inRuns], [traceSetting]] = await Promise.all([
      this.db
        .select({ runs: sql<number>`count(*)::int` })
        .from(runs)
        .where(
          and(
            eq(runs.tenantId, tenantId),
            gte(runs.startedAt, window.from),
            lte(runs.startedAt, window.to),
          ),
        ),
      this.db
        .select({
          steps: sql<number>`count(*)::int`,
          gateway: sql<number>`count(*) filter (where ${runSteps.source} = 'gateway')::int`,
        })
        .from(runSteps)
        .where(
          and(
            eq(runSteps.tenantId, tenantId),
            gte(runSteps.receivedAt, window.from),
            lte(runSteps.receivedAt, window.to),
          ),
        ),
      this.db
        .select({
          count: sql<number>`count(*) filter (where ${events.payload}->>'run_id' is not null)::int`,
        })
        .from(events)
        .where(made),
      this.db
        .select({ mode: traceSettings.contentMode })
        .from(traceSettings)
        .where(eq(traceSettings.tenantId, tenantId)),
    ]);

    const typeCounts = Object.fromEntries(byType.map((r) => [r.type, r.count]));
    const count = (type: string) => typeCounts[type] ?? 0;
    const sum = (rows: { count: number }[]) => rows.reduce((n, r) => n + r.count, 0);
    const outcomes = Object.fromEntries(byOutcome.map((r) => [r.key, r.count]));
    const via = { sdk: 0, gateway: 0, direct: 0 };
    for (const r of byVia) {
      if (r.key === 'sdk' || r.key === 'gateway') via[r.key] += r.count;
      else via.direct += r.count;
    }
    const resolved = { approved: 0, rejected: 0 };
    const byChannel: Record<string, number> = {};
    for (const r of resolvedRows) {
      if (r.status === 'approved' || r.status === 'rejected')
        resolved[r.status] += r.count;
      const channel = r.channel ?? 'api';
      byChannel[channel] = (byChannel[channel] ?? 0) + r.count;
    }
    const firstSeqs = byType.map((r) => Number(r.firstSeq));
    const lastSeqs = byType.map((r) => Number(r.lastSeq));
    const policy = activePolicy[0];

    return {
      tenantId,
      tenantName: tenant[0]?.name ?? null,
      window: { from: window.from.toISOString(), to: window.to.toISOString() },
      events: {
        total: sum(byType),
        firstSeq: firstSeqs.length ? Math.min(...firstSeqs) : null,
        lastSeq: lastSeqs.length ? Math.max(...lastSeqs) : null,
        byType: typeCounts,
      },
      decisions: {
        total: count('decision.made'),
        byOutcome: outcomes,
        blockReasons: Object.fromEntries(
          blockReasons.map((r) => [r.key ?? 'none', r.count]),
        ),
        byVia: via,
        policyEvaluated: sum(policyVersions),
        policyVersions: policyVersions
          .map((r) => Number(r.version))
          .sort((a, b) => a - b),
      },
      approvals: {
        opened: outcomes.ask_human ?? 0,
        resolved,
        byChannel,
        expired: count('approval.expired'),
        pendingNow: pendingNow[0]?.count ?? 0,
      },
      results: Object.fromEntries(resultRows.map((r) => [r.key, r.count])),
      failuresByTool: failuresByTool.slice(0, 10),
      policies: {
        activeVersion: policy?.version ?? null,
        activeSourceHash: policy?.sourceHash ?? null,
        activatedAt: policy?.activatedAt?.toISOString() ?? null,
        versionsTotal: versionsTotal[0]?.count ?? 0,
        activationsInWindow: count('policy.activated'),
      },
      agents: {
        total: sum(agentRows),
        byStatus: Object.fromEntries(agentRows.map((r) => [r.status, r.count])),
        withRateLimit: agentRows.reduce((n, r) => n + r.withRate, 0),
        withSpendCap: agentRows.reduce((n, r) => n + r.withCap, 0),
        seenAgents: seen[0]?.agents ?? 0,
        seenTools: seen[0]?.tools ?? 0,
      },
      killSwitch: {
        on: tenant[0]?.killSwitch ?? false,
        changesInWindow: count('tenant.kill_switch_changed'),
        agentStatusChanges: count('agent.status_changed'),
      },
      riskScores: { saved: scores[0]?.saved ?? 0, agents: scores[0]?.agents ?? 0 },
      traces: {
        runs: tracedRuns?.runs ?? 0,
        sealed: count('run.closed'),
        steps: tracedSteps?.steps ?? 0,
        gatewaySteps: tracedSteps?.gateway ?? 0,
        decisionsInRuns: inRuns?.count ?? 0,
        storesText: traceSetting?.mode === 'store',
      },
      screening: {
        screened: screened?.screened ?? 0,
        withFindings: screened?.withFindings ?? 0,
        secrets: screened?.secrets ?? 0,
        pii: screened?.pii ?? 0,
        injection: screened?.injection ?? 0,
        policyReads: policy?.source.includes('context.screening') ?? false,
      },
      verify: {
        ok: report.ok,
        checked: report.checked,
        problem: report.problem,
        brokenAtSeq: report.brokenAtSeq,
        chainOk: report.chain.ok,
        signed: report.signatures.signed,
        unsigned: report.signatures.unsigned,
        invalid: report.signatures.invalid,
        fullySigned: report.fullySigned,
        keyIds: report.signatures.keyIds,
        headSeq: head[0]?.seq ?? null,
        headHash: head[0]?.hash ?? null,
      },
      seals: {
        enabled: report.seals.enabled,
        count: report.seals.count,
        sealedThroughSeq: report.seals.sealedThroughSeq,
        unsealedCount: report.seals.unsealed?.count ?? 0,
        findings: report.seals.findings.length,
      },
      samples,
    };
  }

  // The newest few events of each kind in the window.
  private async samples(
    inWindow: SQL,
    made: SQL,
    outcome: SQL<string>,
    firstReason: SQL<string>,
    hasPolicyVersion: SQL,
  ): Promise<Record<SampleKind, EventSample[]>> {
    const reasonIn = (reasons: string[]) =>
      and(made, sql`${outcome} = 'block'`, inArray(firstReason, reasons))!;
    const where: Record<SampleKind, SQL> = {
      decisions: made,
      policy_decisions: and(made, hasPolicyVersion)!,
      approvals: and(
        inWindow,
        inArray(events.type, ['approval.resolved', 'approval.expired']),
      )!,
      policy_activations: and(inWindow, eq(events.type, 'policy.activated'))!,
      stops: or(
        and(
          inWindow,
          inArray(events.type, ['tenant.kill_switch_changed', 'agent.status_changed']),
        )!,
        reasonIn(STOP_REASONS),
      ),
      limit_blocks: reasonIn(LIMIT_REASONS),
      error_blocks: reasonIn(ERROR_REASONS),
      unknown_agent_blocks: reasonIn(['unknown_agent']),
      results: and(inWindow, eq(events.type, 'decision.result'))!,
      failed_results: and(
        inWindow,
        eq(events.type, 'decision.result'),
        sql`${events.payload}->>'status' = 'failed'`,
      )!,
      gateway: and(made, sql`${events.payload}->>'via' = 'gateway'`)!,
    };
    const entries = await Promise.all(
      SAMPLE_KINDS.map(async (kind) => {
        const rows = await this.db
          .select()
          .from(events)
          .where(where[kind])
          .orderBy(desc(events.seq))
          .limit(SAMPLE_LIMIT);
        return [kind, rows.map(toSample)] as const;
      }),
    );
    return Object.fromEntries(entries) as Record<SampleKind, EventSample[]>;
  }
}

function or(a: SQL, b: SQL): SQL {
  return sql`(${a} or ${b})`;
}

function toSample(row: typeof events.$inferSelect): EventSample {
  const allowed = SAMPLE_FIELDS[row.type] ?? [];
  const fields: Record<string, unknown> = {};
  for (const name of allowed) {
    if (row.payload[name] !== undefined) fields[name] = row.payload[name];
  }
  return {
    seq: row.seq,
    type: row.type,
    created_at: row.createdAt.toISOString(),
    decision_id: row.decisionId,
    fields,
  };
}
