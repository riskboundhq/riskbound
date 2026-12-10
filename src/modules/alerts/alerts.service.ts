import { and, desc, eq, gte, sql } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { InvalidInputError, NotFoundError } from '../../common/errors';
import {
  ALERT_KINDS,
  alertSettings,
  alerts,
  decisions,
  type AlertKind,
  type AlertRule,
  type AlertStatus,
  type Outcome,
} from '../../db/schema';
import { rowsOf } from '../../db/rows';
import { runWithTenant } from '../../db/tenant-scope';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';
import { RUN_LIMIT_REASONS } from '../limits/run';
import type { AlertNotifier } from './notifier';

// Alerts: something a person should look at, raised from decisions and
// events that are already recorded. See docs/adr/0030.
//
// Three rules hold everywhere in this file:
//   - An alert never decides. It is raised after the answer is given and
//     cannot change it, slow it or fail it.
//   - At most one open alert for each kind and agent. A repeat adds to its
//     count and tells nobody again.
//   - An alert holds counts, codes and ids. Never params or text.

export const ALERTS = Symbol('ALERTS');

export type AlertRules = Record<AlertKind, Required<AlertRule>>;

// What an organisation gets until it says otherwise. A kind that takes no
// number keeps 0 in the fields it does not read.
export const DEFAULT_RULES: AlertRules = {
  // One agent blocked this many times within the window.
  blocked_repeatedly: { enabled: true, threshold: 5, windowMinutes: 10 },
  // Screening found a secret in an action (docs/adr/0027).
  secret_found: { enabled: true, threshold: 0, windowMinutes: 0 },
  // Screening found wording that tries to steer a model.
  injection_found: { enabled: true, threshold: 0, windowMinutes: 0 },
  // The behaviour model scored an action this far from the agent's normal
  // (docs/adr/0021). Only once the model has learned the agent.
  unusual_action: { enabled: true, threshold: 80, windowMinutes: 0 },
  // An agent's saved risk score reached this (docs/adr/0010).
  risk_score_high: { enabled: true, threshold: 70, windowMinutes: 0 },
  // The organisation's kill switch was turned on.
  kill_switch_on: { enabled: true, threshold: 0, windowMinutes: 0 },
  // A check of the evidence log did not pass.
  evidence_check_failed: { enabled: true, threshold: 0, windowMinutes: 0 },
  // A run reached its budget and its next action was blocked
  // (docs/adr/0033).
  run_limit_reached: { enabled: true, threshold: 0, windowMinutes: 0 },
  // A tool's definition changed after a person approved it (docs/adr/0038).
  tool_changed: { enabled: true, threshold: 0, windowMinutes: 0 },
};

const RUN_LIMIT_WORDS: Record<string, string> = {
  run_action_cap: 'actions',
  run_spend_cap: 'spend',
  run_time_cap: 'time',
};

// The numbers a rule may take. A kind not listed takes none.
const LIMITS: Partial<
  Record<AlertKind, { threshold: [number, number]; windowMinutes?: [number, number] }>
> = {
  blocked_repeatedly: { threshold: [2, 1000], windowMinutes: [1, 1440] },
  unusual_action: { threshold: [30, 100] },
  risk_score_high: { threshold: [1, 100] },
};

// The lowest score unusual_action can be set to. Below it, an allowed
// action with nothing found costs no query at all.
const LOWEST_UNUSUAL = LIMITS.unusual_action!.threshold[0];

// How long a tenant's rules are remembered, so a burst of blocked actions
// does not read them from the database every time.
const RULES_TTL_MS = 30_000;

// What the decision path hands over, after it has answered.
export interface DecisionSeen {
  decisionId: string;
  agent: string;
  // Null when the request named an agent that is not registered.
  agentId: string | null;
  tool: string;
  outcome: Outcome;
  reasons: string[];
  behaviour: { learned: boolean; score: number };
  // Finding codes from screening, such as secret_api_token.
  findings: string[];
  // The run the action named, if any.
  runId?: string | null;
}

export interface AlertView {
  id: string;
  kind: AlertKind;
  agent: string | null;
  status: AlertStatus;
  summary: string;
  detail: Record<string, unknown>;
  decisionId: string | null;
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

interface Candidate {
  kind: AlertKind;
  agent: string;
  summary: string;
  detail: Record<string, unknown>;
  decisionId: string | null;
}

// Where an organisation's alert emails go. `available` is false on a server
// with no receiver that sends email, where the rest is kept and not used.
export interface AlertEmail {
  available: boolean;
  enabled: boolean;
  // Empty means the default address.
  addresses: string[];
  // The address the organisation's invite was sent to, if it came from one.
  defaultAddress: string | null;
}

// A few people, not a mailing list.
export const MAX_ALERT_ADDRESSES = 5;

export class AlertsService {
  private readonly rulesCache = new Map<string, { rules: AlertRules; at: number }>();
  // Work started after an answer was given. Tests wait for it with settled().
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly eventLog: EventLog,
    private readonly notifier: AlertNotifier,
    // True where the server has a receiver that sends alert emails.
    private readonly emailAvailable = false,
  ) {}

  // ---- Rules

  async rules(tenantId: string): Promise<AlertRules> {
    const [row] = await this.db
      .select()
      .from(alertSettings)
      .where(eq(alertSettings.tenantId, tenantId));
    return mergeRules(row?.rules ?? {});
  }

  // Replaces the organisation's rules. A kind left out keeps its default.
  // Recorded in the evidence log: turning an alert off is a change someone
  // may have to answer for.
  async setRules(
    tenantId: string,
    next: Partial<Record<AlertKind, AlertRule>>,
    actor: string,
  ): Promise<AlertRules> {
    const rules = mergeRules(validate(next));
    const now = this.clock();
    await this.db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(alertSettings)
        .where(eq(alertSettings.tenantId, tenantId));
      await tx
        .insert(alertSettings)
        .values({ tenantId, rules, updatedAt: now })
        .onConflictDoUpdate({
          target: alertSettings.tenantId,
          set: { rules, updatedAt: now },
        });
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'alerts.settings_changed',
        decisionId: null,
        payload: { actor, rules, previous: mergeRules(before?.rules ?? {}) },
      });
    });
    this.rulesCache.delete(tenantId);
    return rules;
  }

  // ---- Email

  async email(tenantId: string): Promise<AlertEmail> {
    const [row] = await this.db
      .select({ enabled: alertSettings.emailEnabled, to: alertSettings.emailTo })
      .from(alertSettings)
      .where(eq(alertSettings.tenantId, tenantId));
    const [contact] = rowsOf<{ contact_email: string | null }>(
      await this.db.execute(
        sql`select contact_email from riskbound_tenant_contact(${tenantId}::uuid)`,
      ),
    );
    return {
      available: this.emailAvailable,
      enabled: row?.enabled ?? true,
      addresses: row?.to ?? [],
      defaultAddress: contact?.contact_email ?? null,
    };
  }

  // Sets whether alerts are emailed and to whom. Recorded in the evidence
  // log, like a change to the rules: turning the email off is a change
  // someone may have to answer for. The log holds how many addresses there
  // are and not the addresses, because it cannot be changed afterwards and
  // an address is a person's.
  async setEmail(
    tenantId: string,
    next: { enabled: boolean; addresses: string[] },
    actor: string,
  ): Promise<AlertEmail> {
    const addresses = [...new Set(next.addresses.map((a) => a.trim().toLowerCase()))];
    if (addresses.length > MAX_ALERT_ADDRESSES) {
      throw new InvalidInputError(`At most ${MAX_ALERT_ADDRESSES} addresses`);
    }
    const now = this.clock();
    await this.db.transaction(async (tx) => {
      const [before] = await tx
        .select({ enabled: alertSettings.emailEnabled, to: alertSettings.emailTo })
        .from(alertSettings)
        .where(eq(alertSettings.tenantId, tenantId));
      await tx
        .insert(alertSettings)
        .values({
          tenantId,
          emailEnabled: next.enabled,
          emailTo: addresses,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: alertSettings.tenantId,
          set: { emailEnabled: next.enabled, emailTo: addresses, updatedAt: now },
        });
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'alerts.settings_changed',
        decisionId: null,
        payload: {
          actor,
          email: { enabled: next.enabled, addresses: addresses.length },
          previous_email: {
            enabled: before?.enabled ?? true,
            addresses: before?.to.length ?? 0,
          },
        },
      });
    });
    return this.email(tenantId);
  }

  // ---- Reading and resolving

  async list(
    tenantId: string,
    options: { status?: AlertStatus; limit: number },
  ): Promise<{ open: number; alerts: AlertView[] }> {
    const rows = await this.db
      .select()
      .from(alerts)
      .where(
        and(
          eq(alerts.tenantId, tenantId),
          options.status ? eq(alerts.status, options.status) : undefined,
        ),
      )
      .orderBy(desc(alerts.lastSeenAt))
      .limit(options.limit);
    const [count] = await this.db
      .select({ open: sql<number>`count(*)::int` })
      .from(alerts)
      .where(and(eq(alerts.tenantId, tenantId), eq(alerts.status, 'open')));
    return { open: count?.open ?? 0, alerts: rows.map(view) };
  }

  // Closes an alert. The same thing happening again opens a new one, and
  // tells people again. Resolving twice changes nothing.
  async resolve(tenantId: string, id: string, actor: string): Promise<AlertView> {
    const now = this.clock();
    const [row] = await this.db
      .update(alerts)
      .set({ status: 'resolved', resolvedAt: now, resolvedBy: actor })
      .where(
        and(eq(alerts.tenantId, tenantId), eq(alerts.id, id), eq(alerts.status, 'open')),
      )
      .returning();
    if (row) {
      await this.record(tenantId, now, 'alert.resolved', {
        alert_id: row.id,
        kind: row.kind,
        agent: row.agentKey || null,
        actor,
      });
      return view(row);
    }
    const [existing] = await this.db
      .select()
      .from(alerts)
      .where(and(eq(alerts.tenantId, tenantId), eq(alerts.id, id)));
    if (!existing) throw new NotFoundError('alert');
    return view(existing);
  }

  // ---- What raises an alert. None of these throws, and none is awaited by
  // its caller: the answer has already been given.

  // After a decision. An allowed action with nothing found returns at once,
  // with no query.
  decisionSeen(tenantId: string, seen: DecisionSeen): void {
    const secrets = seen.findings.filter((c) => c.startsWith('secret_'));
    const injection = seen.findings.filter((c) => c.startsWith('injection_'));
    const blocked = seen.outcome === 'block';
    const runLimit = seen.reasons.find((r) => RUN_LIMIT_REASONS.includes(r));
    const unusual = seen.behaviour.learned && seen.behaviour.score >= LOWEST_UNUSUAL;
    if (!blocked && !secrets.length && !injection.length && !unusual) return;

    this.later(tenantId, async () => {
      const rules = await this.cachedRules(tenantId);
      const base = { agent: seen.agent, decisionId: seen.decisionId };
      const found: Candidate[] = [];

      if (secrets.length && rules.secret_found.enabled) {
        found.push({
          ...base,
          kind: 'secret_found',
          summary: `An action for "${seen.tool}" carried a secret.`,
          detail: { tool: seen.tool, findings: secrets, outcome: seen.outcome },
        });
      }
      if (injection.length && rules.injection_found.enabled) {
        found.push({
          ...base,
          kind: 'injection_found',
          summary: `An action for "${seen.tool}" carried wording that tries to steer a model.`,
          detail: { tool: seen.tool, findings: injection, outcome: seen.outcome },
        });
      }
      if (
        seen.behaviour.learned &&
        rules.unusual_action.enabled &&
        seen.behaviour.score >= rules.unusual_action.threshold
      ) {
        found.push({
          ...base,
          kind: 'unusual_action',
          summary: `An action for "${seen.tool}" was far from this agent's normal (score ${seen.behaviour.score} of 100).`,
          detail: {
            tool: seen.tool,
            score: seen.behaviour.score,
            threshold: rules.unusual_action.threshold,
            outcome: seen.outcome,
          },
        });
      }
      // A run reached its budget (docs/adr/0033). One open alert for each
      // agent, kept current with the latest run.
      if (runLimit && seen.runId && rules.run_limit_reached.enabled) {
        found.push({
          ...base,
          kind: 'run_limit_reached',
          summary: `A run reached its limit on ${RUN_LIMIT_WORDS[runLimit] ?? 'use'} and its next action was blocked.`,
          detail: { run_id: seen.runId, limit: runLimit, tool: seen.tool },
        });
      }
      // Only registered agents: a caller could otherwise open one alert for
      // every made-up agent name it sends.
      if (blocked && seen.agentId && rules.blocked_repeatedly.enabled) {
        const rule = rules.blocked_repeatedly;
        const count = await this.blockedSince(tenantId, seen.agent, seen.agentId, rule);
        if (count >= rule.threshold) {
          found.push({
            ...base,
            kind: 'blocked_repeatedly',
            summary: `Blocked ${count} times in ${rule.windowMinutes} minutes.`,
            detail: {
              blocked: count,
              window_minutes: rule.windowMinutes,
              threshold: rule.threshold,
              last_tool: seen.tool,
              last_reasons: seen.reasons,
            },
          });
        }
      }
      for (const c of found) await this.raise(tenantId, c);
    });
  }

  // After a tool's result was checked (docs/adr/0037). The same two alerts
  // as for an action, saying that it was a result. A clean result returns at
  // once, with no query.
  resultSeen(
    tenantId: string,
    seen: {
      decisionId: string | null;
      agent: string;
      tool: string;
      outcome: 'deliver' | 'withhold';
      findings: string[];
    },
  ): void {
    const secrets = seen.findings.filter((c) => c.startsWith('secret_'));
    const injection = seen.findings.filter((c) => c.startsWith('injection_'));
    if (!secrets.length && !injection.length) return;

    this.later(tenantId, async () => {
      const rules = await this.cachedRules(tenantId);
      const base = { agent: seen.agent, decisionId: seen.decisionId };
      const kept = seen.outcome === 'withhold' ? 'withheld' : 'delivered';
      if (injection.length && rules.injection_found.enabled) {
        await this.raise(tenantId, {
          ...base,
          kind: 'injection_found',
          summary: `A result from "${seen.tool}" carried wording that tries to steer a model. It was ${kept}.`,
          detail: {
            tool: seen.tool,
            findings: injection,
            source: 'result',
            outcome: seen.outcome,
          },
        });
      }
      if (secrets.length && rules.secret_found.enabled) {
        await this.raise(tenantId, {
          ...base,
          kind: 'secret_found',
          summary: `A result from "${seen.tool}" carried a secret. It was ${kept}.`,
          detail: {
            tool: seen.tool,
            findings: secrets,
            source: 'result',
            outcome: seen.outcome,
          },
        });
      }
    });
  }

  // After the gateway reported an agent's tools (docs/adr/0038). A tool
  // whose definition changed after a person approved it, and a description
  // that carries wording that tries to steer a model.
  toolsSeen(
    tenantId: string,
    seen: {
      agent: string;
      server: string;
      changed: string[];
      injected: { tool: string; findings: string[] }[];
    },
  ): void {
    if (!seen.changed.length && !seen.injected.length) return;
    this.later(tenantId, async () => {
      const rules = await this.cachedRules(tenantId);
      const base = { agent: seen.agent, decisionId: null };
      if (seen.changed.length && rules.tool_changed.enabled) {
        const n = seen.changed.length;
        await this.raise(tenantId, {
          ...base,
          kind: 'tool_changed',
          summary:
            n === 1
              ? `The tool "${seen.changed[0]}" changed after it was approved.`
              : `${n} tools changed after they were approved.`,
          detail: { server: seen.server, tools: seen.changed.slice(0, 50) },
        });
      }
      if (seen.injected.length && rules.injection_found.enabled) {
        const first = seen.injected[0]!;
        await this.raise(tenantId, {
          ...base,
          kind: 'injection_found',
          summary: `The description of the tool "${first.tool}" carries wording that tries to steer a model.`,
          detail: {
            server: seen.server,
            source: 'tool_description',
            tools: seen.injected.slice(0, 50).map((t) => t.tool),
            findings: [...new Set(seen.injected.flatMap((t) => t.findings))],
          },
        });
      }
    });
  }

  // After the kill switch changes. Turning it off closes the alert.
  killSwitchChanged(tenantId: string, on: boolean, actor: string): void {
    this.later(tenantId, async () => {
      if (!on) {
        await this.db
          .update(alerts)
          .set({
            status: 'resolved',
            resolvedAt: this.clock(),
            resolvedBy: `${actor} (kill switch released)`,
          })
          .where(
            and(
              eq(alerts.tenantId, tenantId),
              eq(alerts.kind, 'kill_switch_on'),
              eq(alerts.status, 'open'),
            ),
          );
        return;
      }
      const rules = await this.cachedRules(tenantId);
      if (!rules.kill_switch_on.enabled) return;
      await this.raise(tenantId, {
        kind: 'kill_switch_on',
        agent: '',
        summary: `The kill switch was turned on by ${actor}. Every agent is blocked.`,
        detail: { actor },
        decisionId: null,
      });
    });
  }

  // After an agent's risk score is saved.
  riskScored(tenantId: string, agent: string, overall: number | null): void {
    if (overall === null) return;
    this.later(tenantId, async () => {
      const rule = (await this.cachedRules(tenantId)).risk_score_high;
      if (!rule.enabled || overall < rule.threshold) return;
      await this.raise(tenantId, {
        kind: 'risk_score_high',
        agent,
        summary: `Risk score ${overall} of 100, at or above ${rule.threshold}.`,
        detail: { score: overall, threshold: rule.threshold },
        decisionId: null,
      });
    });
  }

  // After a check of the evidence log that did not pass.
  evidenceCheckFailed(tenantId: string, detail: Record<string, unknown>): void {
    this.later(tenantId, async () => {
      const rules = await this.cachedRules(tenantId);
      if (!rules.evidence_check_failed.enabled) return;
      await this.raise(tenantId, {
        kind: 'evidence_check_failed',
        agent: '',
        summary: 'A check of the evidence log did not pass.',
        detail,
        decisionId: null,
      });
    });
  }

  // Waits for everything started so far. For tests and for shutdown.
  async settled(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  // ---- Internals

  // Runs after the caller has moved on, in the tenant's scope, and never
  // lets an error out.
  private later(tenantId: string, work: () => Promise<void>): void {
    const run: Promise<void> = runWithTenant(tenantId, work)
      .catch((err: unknown) =>
        console.warn('alert not raised', err instanceof Error ? err.message : err),
      )
      .finally(() => this.pending.delete(run));
    this.pending.add(run);
  }

  private async cachedRules(tenantId: string): Promise<AlertRules> {
    const hit = this.rulesCache.get(tenantId);
    const now = Date.now();
    if (hit && now - hit.at < RULES_TTL_MS) return hit.rules;
    const rules = await this.rules(tenantId);
    this.rulesCache.set(tenantId, { rules, at: now });
    return rules;
  }

  // Blocks of one agent inside the window. After someone resolved the last
  // alert, only blocks since then count, so resolving is not undone by the
  // very next block.
  private async blockedSince(
    tenantId: string,
    agent: string,
    agentId: string,
    rule: Required<AlertRule>,
  ): Promise<number> {
    let since = new Date(this.clock().getTime() - rule.windowMinutes * 60_000);
    const [last] = await this.db
      .select({ resolvedAt: alerts.resolvedAt })
      .from(alerts)
      .where(
        and(
          eq(alerts.tenantId, tenantId),
          eq(alerts.kind, 'blocked_repeatedly'),
          eq(alerts.agentKey, agent),
          eq(alerts.status, 'resolved'),
        ),
      )
      .orderBy(desc(alerts.resolvedAt))
      .limit(1);
    if (last?.resolvedAt && last.resolvedAt > since) since = last.resolvedAt;
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(decisions)
      .where(
        and(
          eq(decisions.tenantId, tenantId),
          eq(decisions.agentId, agentId),
          eq(decisions.outcome, 'block'),
          gte(decisions.createdAt, since),
        ),
      );
    return row?.n ?? 0;
  }

  // Puts an alert's opening or closing on the record, where the feed for
  // security tools reads it (docs/adr/0042). The summary of an alert holds
  // counts, codes and names, never an action. If the record cannot be
  // written the alert still stands: people are told either way.
  private async record(
    tenantId: string,
    now: Date,
    type: 'alert.raised' | 'alert.resolved',
    payload: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.db.transaction((tx) =>
        this.eventLog.append(tx, now, { tenantId, type, decisionId: null, payload }),
      );
    } catch (err) {
      console.error(`${type} could not be recorded`, err);
    }
  }

  // Opens an alert, or adds to the one already open for this kind and
  // agent. People are told only when it opens.
  private async raise(tenantId: string, c: Candidate): Promise<void> {
    const now = this.clock();
    const [row] = await this.db
      .insert(alerts)
      .values({
        tenantId,
        kind: c.kind,
        agentKey: c.agent,
        summary: c.summary,
        detail: c.detail,
        decisionId: c.decisionId,
        firstSeenAt: now,
        lastSeenAt: now,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [alerts.tenantId, alerts.kind, alerts.agentKey],
        targetWhere: sql`"status" = 'open'`,
        set: {
          occurrences: sql`"alerts"."occurrences" + 1`,
          lastSeenAt: now,
          // The latest summary and numbers, so an open alert stays current.
          summary: c.summary,
          detail: c.detail,
        },
      })
      .returning({ id: alerts.id, occurrences: alerts.occurrences });
    if (!row || row.occurrences !== 1) return;
    await this.record(tenantId, now, 'alert.raised', {
      alert_id: row.id,
      kind: c.kind,
      agent: c.agent || null,
      summary: c.summary,
      decision_id: c.decisionId,
    });
    await this.notifier.notify({
      tenantId,
      id: row.id,
      kind: c.kind,
      agent: c.agent,
      summary: c.summary,
      detail: c.detail,
      decisionId: c.decisionId,
      raisedAt: now,
    });
  }
}

function view(row: typeof alerts.$inferSelect): AlertView {
  return {
    id: row.id,
    kind: row.kind,
    agent: row.agentKey || null,
    status: row.status,
    summary: row.summary,
    detail: row.detail,
    decisionId: row.decisionId,
    occurrences: row.occurrences,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedBy: row.resolvedBy,
  };
}

// The stored rules over the defaults. Anything unknown or out of shape in
// storage is ignored, so a bad row cannot switch an alert off.
function mergeRules(stored: Partial<Record<AlertKind, AlertRule>>): AlertRules {
  const out = structuredClone(DEFAULT_RULES);
  for (const kind of ALERT_KINDS) {
    const rule = stored[kind];
    if (!rule || typeof rule.enabled !== 'boolean') continue;
    out[kind].enabled = rule.enabled;
    const limits = LIMITS[kind];
    if (limits && inRange(rule.threshold, limits.threshold)) {
      out[kind].threshold = rule.threshold!;
    }
    if (limits?.windowMinutes && inRange(rule.windowMinutes, limits.windowMinutes)) {
      out[kind].windowMinutes = rule.windowMinutes!;
    }
  }
  return out;
}

const inRange = (n: unknown, [min, max]: [number, number]) =>
  typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;

// Refuses a number outside its range, and a number on a kind that takes
// none, so a typo is told to the person and not silently dropped.
function validate(
  next: Partial<Record<AlertKind, AlertRule>>,
): Partial<Record<AlertKind, AlertRule>> {
  for (const kind of ALERT_KINDS) {
    const rule = next[kind];
    if (!rule) continue;
    const limits = LIMITS[kind];
    for (const field of ['threshold', 'windowMinutes'] as const) {
      const value = rule[field];
      if (value === undefined) continue;
      const range = limits?.[field];
      if (!range) throw new InvalidInputError(`${kind} does not take ${field}`);
      if (!inRange(value, range)) {
        throw new InvalidInputError(
          `${kind}.${field} must be a whole number from ${range[0]} to ${range[1]}`,
        );
      }
    }
  }
  return next;
}
