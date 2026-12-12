import { and, asc, desc, eq, gte, inArray, lt } from 'drizzle-orm';
import { startOfUtcDay, type Clock } from '../../common/clock';
import { ConflictError, DomainError } from '../../common/errors';
import { decisions, type DecisionStatus, type Outcome } from '../../db/schema';
import type { Db } from '../../db/types';
import { exposureKindsOf, type Exposure } from '../exposure/exposure';
import {
  SIGNAL_CODES,
  bandOf,
  unavailable,
  type Assessment,
  type SignalCode,
} from '../behaviour/profile';
import type { RateLimiter } from '../limits/rate-limiter';
import {
  FINDING_CODES,
  screen,
  type FindingCode,
  type Screening,
} from '../screening/screening';
import {
  buildPolicyContext,
  evaluatePolicy,
  parsePolicySet,
  type ParsedPolicySet,
} from './policy-engine';
import type { PolicyStore } from './policy.store';

// Policy replay: what a policy would have decided for the actions that were
// really asked for. See docs/adr/0031.
//
// It reads decisions and writes nothing. No decision is changed, no event
// is written, and nothing here is on the path of a live decision.

export const POLICY_REPLAY = Symbol('POLICY_REPLAY');

const DAY_MS = 86_400_000;

// A replay evaluates the policy once for each past decision, on the same
// process that answers live decisions. So it gives way after every
// evaluation, stops when it has used its time, and says so.
export const REPLAY_BUDGET_MS = 4000;
export const REPLAY_MAX_DECISIONS = 2000;
// Changed decisions listed in the answer. The counts cover all of them.
const MAX_EXAMPLES = 50;

// Replays for one organisation in a minute.
const REPLAYS_A_MINUTE = 6;

// Statuses that count against the day's spend, as in limits/spend.ts.
const COUNTED: DecisionStatus[] = ['allowed', 'pending_approval', 'approved', 'executed'];

export class ReplayBusyError extends DomainError {
  constructor() {
    super('rate_limited', 'Too many replays. Try again in a minute.', 429);
  }
}

export interface ReplayInput {
  // A draft to try. Without it, `version` names a stored version.
  source?: string;
  version?: number;
  days: number;
  agent?: string;
  tool?: string;
}

interface Verdict {
  outcome: Outcome;
  reasons: string[];
}

export interface ReplayChange {
  decisionId: string;
  at: string;
  agent: string;
  tool: string;
  amountMinor: number | null;
  currency: string | null;
  was: Verdict & { policyVersion: number | null };
  now: Verdict;
}

export interface ReplayResult {
  candidate: { kind: 'draft' } | { kind: 'version'; version: number };
  window: { from: string; to: string; days: number };
  // Decisions in the window that match the filters, up to the cap.
  found: number;
  // True when there were more than the cap. The newest were read.
  capped: boolean;
  // Of those, how many the policy was replayed for.
  replayed: number;
  // Not replayed because the policy never saw them: a limit, the kill
  // switch, a paused agent and so on answered first, and would again.
  beforePolicy: number;
  // Not replayed because the replay ran out of time. The newest decisions
  // are replayed first, so these are the oldest.
  notReached: number;
  unchanged: number;
  changed: number;
  // The candidate could not be evaluated for these, usually because a rule
  // reads a param the action did not send. Each counts as a block.
  errors: number;
  // How outcomes moved, such as allow to block.
  transitions: { from: Outcome; to: Outcome; count: number }[];
  // The rules of the candidate behind the changed decisions.
  rules: { rule: string; count: number }[];
  // Up to 50 changed decisions, newest first.
  examples: ReplayChange[];
  // What a replay cannot know. Shown with the result.
  notes: string[];
}

// Reasons that mean the policy was never asked.
const isBeforePolicy = (row: { policyVersion: number | null; reasons: string[] }) =>
  row.policyVersion === null && !row.reasons.includes('no_active_policy');

export class PolicyReplayService {
  private readonly running = new Set<string>();

  constructor(
    private readonly db: Db,
    private readonly policies: PolicyStore,
    private readonly limiter: RateLimiter,
    private readonly clock: Clock,
    // How long one replay may spend evaluating. Tests make it small.
    private readonly budgetMs = REPLAY_BUDGET_MS,
    private readonly maxDecisions = REPLAY_MAX_DECISIONS,
  ) {}

  async replay(tenantId: string, input: ReplayInput): Promise<ReplayResult> {
    // Parsed first: a draft that does not parse is told to the person
    // before anything is read or counted against the limit.
    const { parsed, candidate } = await this.candidate(tenantId, input);

    if (this.running.has(tenantId)) {
      throw new ConflictError('A replay is already running for this organisation');
    }
    // Marked before the first await below, so two calls cannot both pass.
    this.running.add(tenantId);
    try {
      if (!(await this.limiter.hit(`replay:${tenantId}`, REPLAYS_A_MINUTE, 60))) {
        throw new ReplayBusyError();
      }
      return await this.run(tenantId, input, parsed, candidate);
    } finally {
      this.running.delete(tenantId);
    }
  }

  private async candidate(tenantId: string, input: ReplayInput) {
    if (input.source !== undefined) {
      return {
        parsed: parsePolicySet(input.source),
        candidate: { kind: 'draft' } as const,
      };
    }
    const stored = await this.policies.getVersion(tenantId, input.version!);
    return {
      parsed: parsePolicySet(stored.source),
      candidate: { kind: 'version', version: stored.version } as const,
    };
  }

  private async run(
    tenantId: string,
    input: ReplayInput,
    parsed: ParsedPolicySet,
    candidate: ReplayResult['candidate'],
  ): Promise<ReplayResult> {
    const to = this.clock();
    const from = new Date(to.getTime() - input.days * DAY_MS);

    // Newest first, one more than the cap so we know if there were more.
    const rows = await this.db
      .select()
      .from(decisions)
      .where(
        and(
          eq(decisions.tenantId, tenantId),
          gte(decisions.createdAt, from),
          input.agent ? eq(decisions.agentKey, input.agent) : undefined,
          input.tool ? eq(decisions.tool, input.tool) : undefined,
        ),
      )
      .orderBy(desc(decisions.createdAt))
      .limit(this.maxDecisions + 1);
    const capped = rows.length > this.maxDecisions;
    const considered = capped ? rows.slice(0, this.maxDecisions) : rows;

    const forPolicy = considered.filter((r) => !isBeforePolicy(r));
    const spent = await this.spentBefore(tenantId, forPolicy);

    const transitions = new Map<string, { from: Outcome; to: Outcome; count: number }>();
    const rules = new Map<string, number>();
    const examples: ReplayChange[] = [];
    let replayed = 0;
    let unchanged = 0;
    let changed = 0;
    let errors = 0;
    let assumedNoDryRun = 0;

    const started = performance.now();
    for (const row of forPolicy) {
      if (performance.now() - started > this.budgetMs) break;

      // A decision from before this was recorded: the caller had a dry-run
      // handler if a dry run is what it got. Otherwise we cannot know.
      const dryRunSupported = row.dryRunSupported ?? row.outcome === 'dry_run';
      if (row.dryRunSupported === null && row.outcome !== 'dry_run') assumedNoDryRun += 1;

      let now: Verdict;
      try {
        now = evaluatePolicy(parsed, {
          agent: row.agentKey,
          tool: row.tool,
          dryRunSupported,
          context: buildPolicyContext(row.params, {
            tool: row.tool,
            agent: row.agentKey,
            spentTodayMinor: spent.get(row.id) ?? 0,
            behaviour: behaviourOf(row.behaviour),
            screening: screeningOf(row.screening, row.params),
            // What the decision was given at the time. One from before
            // exposure existed is read from the tool's name.
            exposure: row.exposure
              ? {
                  kinds: exposureKindsOf(row.exposure),
                  source: row.exposure.source as Exposure['source'],
                }
              : undefined,
            run: row.runSeen,
          }),
        });
      } catch {
        // Params the engine cannot turn into a context. The live path
        // blocks these with policy_error too.
        now = { outcome: 'block', reasons: ['policy_error'] };
      }
      replayed += 1;
      if (now.reasons.includes('policy_error')) errors += 1;

      if (now.outcome === row.outcome) {
        unchanged += 1;
      } else {
        changed += 1;
        const key = `${row.outcome}>${now.outcome}`;
        const t = transitions.get(key) ?? {
          from: row.outcome,
          to: now.outcome,
          count: 0,
        };
        t.count += 1;
        transitions.set(key, t);
        for (const rule of now.reasons) rules.set(rule, (rules.get(rule) ?? 0) + 1);
        if (examples.length < MAX_EXAMPLES) {
          examples.push({
            decisionId: row.id,
            at: row.createdAt.toISOString(),
            agent: row.agentKey,
            tool: row.tool,
            amountMinor: row.amountMinor,
            currency: row.currency,
            was: {
              outcome: row.outcome,
              reasons: row.reasons,
              policyVersion: row.policyVersion,
            },
            now,
          });
        }
      }
      // Give way, so a live decision never waits for more than one
      // evaluation of the replay.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const notReached = forPolicy.length - replayed;
    const notes = [
      'Limits, the kill switch and paused agents are not replayed. They answer before the policy and would again.',
      'What an agent had spent that day is worked out from the records as they stand now.',
    ];
    if (assumedNoDryRun > 0) {
      notes.push(
        `${assumedNoDryRun} of these decisions were made before Riskbound recorded whether the caller could do a dry run. They are replayed as if it could not.`,
      );
    }
    if (capped) {
      notes.push(
        `There were more decisions than a replay looks at. Only the newest ${this.maxDecisions} were read. Narrow the window, or pick an agent or a tool.`,
      );
    }
    if (notReached > 0) {
      notes.push(
        `The replay ran out of time with ${notReached} older decisions left. Narrow the window, or pick an agent or a tool.`,
      );
    }

    return {
      candidate,
      window: { from: from.toISOString(), to: to.toISOString(), days: input.days },
      found: considered.length,
      capped,
      replayed,
      beforePolicy: considered.length - forPolicy.length,
      notReached,
      unchanged,
      changed,
      errors,
      transitions: [...transitions.values()].sort((a, b) => b.count - a.count),
      rules: [...rules.entries()]
        .map(([rule, count]) => ({ rule, count }))
        .sort((a, b) => b.count - a.count),
      examples,
      notes,
    };
  }

  // For each decision, what its agent had spent that UTC day before it: the
  // value the live path puts in context.spent_today_minor. Read in one
  // query for every agent and day the replay touches.
  private async spentBefore(
    tenantId: string,
    rows: Array<{ id: string; agentId: string | null; createdAt: Date }>,
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const agentIds = [...new Set(rows.map((r) => r.agentId).filter((id) => id !== null))];
    if (agentIds.length === 0) return out;
    const times = rows.map((r) => r.createdAt.getTime());
    const first = startOfUtcDay(new Date(Math.min(...times)));
    const last = new Date(Math.max(...times) + 1);

    const spends = await this.db
      .select({
        agentId: decisions.agentId,
        createdAt: decisions.createdAt,
        amountMinor: decisions.amountMinor,
      })
      .from(decisions)
      .where(
        and(
          eq(decisions.tenantId, tenantId),
          inArray(decisions.agentId, agentIds),
          gte(decisions.createdAt, first),
          lt(decisions.createdAt, last),
          inArray(decisions.status, COUNTED),
        ),
      )
      .orderBy(asc(decisions.createdAt));

    const byAgent = new Map<string, Array<{ at: number; amount: number }>>();
    for (const s of spends) {
      if (!s.agentId || !s.amountMinor) continue;
      const list = byAgent.get(s.agentId) ?? [];
      list.push({ at: s.createdAt.getTime(), amount: s.amountMinor });
      byAgent.set(s.agentId, list);
    }
    for (const row of rows) {
      if (!row.agentId) continue;
      const at = row.createdAt.getTime();
      const dayStart = startOfUtcDay(row.createdAt).getTime();
      let total = 0;
      for (const s of byAgent.get(row.agentId) ?? []) {
        if (s.at >= at) break;
        if (s.at >= dayStart) total += s.amount;
      }
      out.set(row.id, total);
    }
    return out;
  }
}

// What the behaviour model said when the decision was made, read back from
// the record. A decision from before the model existed, or a record that
// does not have the expected shape, says the model was not available.
function behaviourOf(record: Record<string, unknown> | null): Assessment {
  if (!record || typeof record.score !== 'number') return unavailable();
  const signals = Array.isArray(record.signals)
    ? record.signals
        .map((s) => (s as { code?: unknown; detail?: unknown } | null) ?? {})
        .filter((s): s is { code: SignalCode; detail?: unknown } =>
          (SIGNAL_CODES as readonly string[]).includes(String(s.code)),
        )
        .map((s) => ({ code: s.code, detail: String(s.detail ?? ''), weight: 0 }))
    : [];
  return {
    method: String(record.method ?? ''),
    learned: record.learned === true,
    available: record.available !== false,
    score: record.score,
    band: bandOf(record.score),
    signals,
    learnedFrom: typeof record.learned_from === 'number' ? record.learned_from : 0,
  };
}

// What screening found when the decision was made. The record holds the
// findings from text the caller sent to be screened too, which the params
// alone would not show. Without a record, the params are screened again.
function screeningOf(
  record: Record<string, unknown> | null,
  params: Record<string, unknown>,
): Screening {
  if (!record || !Array.isArray(record.findings)) return screen(params);
  return {
    method: String(record.method ?? ''),
    scanned: typeof record.scanned === 'number' ? record.scanned : 0,
    truncated: record.truncated === true,
    findings: record.findings
      .map(
        (f) => (f as { code?: unknown; where?: unknown; count?: unknown } | null) ?? {},
      )
      .filter((f): f is { code: FindingCode; where?: unknown; count?: unknown } =>
        (FINDING_CODES as readonly string[]).includes(String(f.code)),
      )
      .map((f) => ({
        code: f.code,
        where: String(f.where ?? ''),
        count: typeof f.count === 'number' ? f.count : 1,
      })),
    texts: [],
  };
}
