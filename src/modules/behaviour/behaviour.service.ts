import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { NotFoundError } from '../../common/errors';
import type { Db } from '../../db/types';
import { agentMinutes, agents, decisions, type DecisionStatus } from '../../db/schema';
import {
  assess,
  buildProfile,
  MIN_DECISIONS,
  unavailable,
  type Assessment,
  type Profile,
} from './profile';
import { suggest, type Suggestion } from './suggestions';

export const BEHAVIOUR = Symbol('BEHAVIOUR');

// What the model learns from: actions that were let through, by policy or
// by a person. Blocked attempts never become an agent's normal, or a
// compromised agent could teach the model that its attacks are routine.
const ACCEPTED: DecisionStatus[] = ['allowed', 'approved', 'executed', 'failed'];

const WINDOW_DAYS = 30;
const MAX_ROWS = 5_000;
const CACHE_MS = 5 * 60 * 1000;

export interface BehaviourDeps {
  db: Db;
  clock: () => Date;
}

// One unusual action, or a run of them: consecutive actions on the same
// tool with the same signals (a loop, a repeated new value) are one entry,
// so a single incident cannot push the others off the list.
export interface UnusualAction {
  // The newest decision in the run.
  decisionId: string;
  tool: string;
  outcome: string;
  // The newest and oldest decision times in the run.
  at: string;
  firstAt: string;
  count: number;
  // The highest score in the run, and its band.
  score: number;
  band: string;
  // The newest decision's signals.
  signals: { code: string; detail: string }[];
}

const UNUSUAL_ROWS = 500;
const UNUSUAL_ENTRIES = 20;

// What the dashboard shows for one agent: what the model has learned, the
// recent actions it found unusual, and the policy changes people's answers
// suggest.
export interface BehaviourOverview {
  agent: string;
  profile: Profile;
  unusual: UnusualAction[];
  suggestions: Suggestion[];
}

export interface ActionToAssess {
  tool: string;
  params: Record<string, unknown>;
  amountMinor: number | null;
}

// Learns each agent's normal from its own decisions and assesses new
// actions against it (docs/adr/0021). It never decides: the decision
// pipeline passes the assessment to the policy.
export class BehaviourService {
  // Profiles per tenant and agent, rebuilt after CACHE_MS. Per process:
  // each assessment records how much history its profile came from.
  private readonly profiles = new Map<string, { profile: Profile; builtAt: number }>();

  constructor(private readonly deps: BehaviourDeps) {}

  // Never throws. A failure to read the history gives an assessment that
  // says so and adds nothing; the policy decides as if the model were not
  // there.
  async assess(
    tenantId: string,
    agentId: string,
    action: ActionToAssess,
    now: Date,
  ): Promise<Assessment> {
    try {
      const [profile, lastHourCount] = await Promise.all([
        this.profile(tenantId, agentId, now),
        this.countSince(tenantId, agentId, new Date(now.getTime() - 3_600_000)),
      ]);
      return assess(profile, { ...action, at: now, lastHourCount });
    } catch (err) {
      console.error('behaviour assessment failed', err);
      return unavailable();
    }
  }

  // `fresh` skips the cache, for a person reading the profile. A profile
  // that is still learning is never cached: a new agent's history grows
  // with every action, and an empty profile kept for five minutes would
  // ignore all of it.
  async profile(
    tenantId: string,
    agentId: string,
    now: Date = this.deps.clock(),
    { fresh = false }: { fresh?: boolean } = {},
  ): Promise<Profile> {
    const key = `${tenantId}:${agentId}`;
    const cached = this.profiles.get(key);
    if (!fresh && cached && now.getTime() - cached.builtAt < CACHE_MS)
      return cached.profile;

    const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
    const rows = await this.deps.db
      .select({
        tool: decisions.tool,
        params: decisions.params,
        amountMinor: decisions.amountMinor,
        at: decisions.createdAt,
      })
      .from(decisions)
      .where(
        and(
          eq(decisions.tenantId, tenantId),
          eq(decisions.agentId, agentId),
          gte(decisions.createdAt, since),
          inArray(decisions.status, ACCEPTED),
        ),
      )
      .orderBy(desc(decisions.createdAt))
      .limit(MAX_ROWS);

    const profile = buildProfile(rows);
    if (profile.learnedFrom >= MIN_DECISIONS) {
      this.profiles.set(key, { profile, builtAt: now.getTime() });
    } else {
      this.profiles.delete(key);
    }
    return profile;
  }

  async overview(
    tenantId: string,
    agentKey: string,
    now: Date = this.deps.clock(),
  ): Promise<BehaviourOverview> {
    const { db } = this.deps;
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.key, agentKey)));
    if (!agent) throw new NotFoundError(`agent ${agentKey}`);

    const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
    const band = sql<string>`${decisions.behaviour}->>'band'`;
    const [profile, unusualRows, answered] = await Promise.all([
      this.profile(tenantId, agent.id, now, { fresh: true }),
      db
        .select({
          id: decisions.id,
          tool: decisions.tool,
          outcome: decisions.outcome,
          at: decisions.createdAt,
          behaviour: decisions.behaviour,
        })
        .from(decisions)
        .where(
          and(
            eq(decisions.tenantId, tenantId),
            eq(decisions.agentId, agent.id),
            gte(decisions.createdAt, since),
            inArray(band, ['medium', 'high']),
          ),
        )
        .orderBy(desc(decisions.createdAt))
        .limit(UNUSUAL_ROWS),
      db
        .select({
          tool: decisions.tool,
          amountMinor: decisions.amountMinor,
          status: decisions.status,
        })
        .from(decisions)
        .where(
          and(
            eq(decisions.tenantId, tenantId),
            eq(decisions.agentId, agent.id),
            eq(decisions.outcome, 'ask_human'),
            gte(decisions.createdAt, since),
            inArray(decisions.status, ['approved', 'rejected', 'executed', 'failed']),
          ),
        ),
    ]);

    return {
      agent: agentKey,
      profile,
      unusual: groupRuns(unusualRows).slice(0, UNUSUAL_ENTRIES),
      // A request that ran or failed after asking was approved first.
      suggestions: suggest(
        answered.map((r) => ({
          agent: agentKey,
          tool: r.tool,
          amountMinor: r.amountMinor,
          answer: r.status === 'rejected' ? 'rejected' : 'approved',
        })),
      ),
    };
  }

  // Every attempt counts toward a burst, accepted or not. Whole minutes come
  // from the running totals (docs/adr/0032). The part of a minute at the
  // start of the window is counted from the decisions themselves, so the
  // answer is exact and never reads more than a minute of them.
  private async countSince(
    tenantId: string,
    agentId: string,
    since: Date,
  ): Promise<number> {
    const firstWholeMinute = new Date(Math.ceil(since.getTime() / 60_000) * 60_000);
    // One statement, so the count costs one trip to the database.
    const part = sql`(
      select count(*) from ${decisions}
      where ${decisions.tenantId} = ${tenantId}
        and ${decisions.agentId} = ${agentId}
        and ${decisions.createdAt} >= ${since.toISOString()}::timestamptz
        and ${decisions.createdAt} < ${firstWholeMinute.toISOString()}::timestamptz
    )`;
    const [row] = await this.deps.db
      .select({ n: sql<string>`coalesce(sum(${agentMinutes.attempts}), 0) + ${part}` })
      .from(agentMinutes)
      .where(
        and(
          eq(agentMinutes.tenantId, tenantId),
          eq(agentMinutes.agentId, agentId),
          gte(agentMinutes.minute, firstWholeMinute),
        ),
      );
    return Number(row?.n ?? 0);
  }
}

// Newest first in, newest first out. Consecutive rows on the same tool with
// the same signal codes become one entry.
function groupRuns(
  rows: {
    id: string;
    tool: string;
    outcome: string;
    at: Date;
    behaviour: Record<string, unknown> | null;
  }[],
): UnusualAction[] {
  const out: UnusualAction[] = [];
  let runKey = '';
  for (const r of rows) {
    const b = r.behaviour ?? {};
    const signals = (b.signals as UnusualAction['signals'] | undefined) ?? [];
    const score = Number(b.score ?? 0);
    const key = `${r.tool}|${signals
      .map((s) => s.code)
      .sort()
      .join(',')}`;
    const last = out[out.length - 1];
    if (last && key === runKey) {
      last.count += 1;
      last.firstAt = r.at.toISOString();
      if (score > last.score) {
        last.score = score;
        last.band = String(b.band ?? last.band);
      }
      continue;
    }
    runKey = key;
    out.push({
      decisionId: r.id,
      tool: r.tool,
      outcome: r.outcome,
      at: r.at.toISOString(),
      firstAt: r.at.toISOString(),
      count: 1,
      score,
      band: String(b.band ?? 'low'),
      signals,
    });
  }
  return out;
}
