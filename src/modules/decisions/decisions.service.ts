import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import {
  ConflictError,
  ForbiddenError,
  InvalidInputError,
  NotFoundError,
} from '../../common/errors';
import {
  agents,
  approvals,
  decisions,
  tenants,
  type ApiKeyRole,
  type DecisionStatus,
  type DecisionVia,
  type Outcome,
  type RunSeen,
} from '../../db/schema';
import type { Db } from '../../db/types';
import type { ApprovalNotifier } from '../approvals/notifier';
import type { BehaviourService } from '../behaviour/behaviour.service';
import { unavailable, type Assessment } from '../behaviour/profile';
import type { AlertsService } from '../alerts/alerts.service';
import type { RateLimiter } from '../limits/rate-limiter';
import { agentsHeldTo } from '../auth/api-keys.service';
import { overBudget, runState } from '../limits/run';
import { spentTodayMinor } from '../limits/spend';
import {
  buildPolicyContext,
  evaluatePolicy,
  toCedarContext,
  type PassportContext,
} from '../policy/policy-engine';
import {
  toPassportContext,
  type Passport,
  type PassportService,
} from '../passport/passport.service';
import type { PolicyStore } from '../policy/policy.store';
import {
  findingsOf,
  screen,
  screeningRecord,
  type Screening,
} from '../screening/screening';
import {
  exposureKindsOf,
  exposureOf,
  exposureRecord,
  type Exposure,
  type ExposureKind,
} from '../exposure/exposure';
import { toolExposureSetting } from '../exposure/exposure.service';
import { decisionAttributes, failSpan, tracer } from '../telemetry/telemetry';
import type { EventLog } from './event-log';

export const DECISIONS = Symbol('DECISIONS');

export interface DecideInput {
  agent: string;
  tool: string;
  params: Record<string, unknown>;
  // True when the caller can run the action without side effects.
  dryRunSupported?: boolean;
  // A repeat with the same key returns the first answer.
  idempotencyKey?: string;
  // How the request arrived, as the client says. Only 'sdk' is taken at its
  // word, and it proves nothing. 'gateway' is believed only from a gateway
  // key; from any other key the request is blocked (ADR 0012).
  via?: DecisionVia;
  // Extra text to screen with the action, by name: a model's input or
  // output, say. It is read and hashed, never stored (docs/adr/0027).
  screen?: Record<string, string>;
  // What the action exposes, when the caller says (docs/adr/0047).
  exposure?: ExposureKind[];
  // The run and step this action belongs to, when the caller keeps a trace
  // (docs/adr/0029). The run id is also what a run budget and a run stop
  // go by (docs/adr/0033). The step id is recorded and never read.
  runId?: string;
  stepId?: string;
  // The passport of an outside agent this action is for, and where it was
  // shown (docs/adr/0041). It is checked again here. An action that names a
  // passport which does not check out is blocked.
  passport?: { token: string; audience?: string };
}

// The key that is asking, from the auth guard. Never from the body.
export interface Caller {
  role: ApiKeyRole;
  keyId: string;
  // The agents the key may act for: a gateway key's always, an agent key's
  // when `bound` (docs/adr/0034).
  agents: readonly string[];
  bound?: boolean;
}

export interface DecisionView {
  id: string;
  outcome: Outcome;
  status: DecisionStatus;
  reasons: string[];
  agent: string;
  tool: string;
  policyVersion: number | null;
  approval: { id: string; status: string; expiresAt: string } | null;
  createdAt: string;
}

interface Verdict {
  outcome: Outcome;
  reasons: string[];
  policyVersion: number | null;
}

export interface DecisionsDeps {
  db: Db;
  policies: PolicyStore;
  limiter: RateLimiter;
  notifier: ApprovalNotifier;
  clock: Clock;
  approvalTtlSeconds: number;
  eventLog: EventLog;
  // Learns each agent's normal and describes each new action against it,
  // for the policy to read (docs/adr/0021). Optional: without it, every
  // decision says the model was not available.
  behaviour?: BehaviourService;
  // Told about each decision after it is answered, so it can raise an
  // alert (docs/adr/0030). It never changes or delays a decision.
  alerts?: AlertsService;
  // Checks the passport an action came with (docs/adr/0041). Without it,
  // an action that names a passport is blocked.
  passports?: PassportService;
}

const block = (reason: string, policyVersion: number | null = null): Verdict => ({
  outcome: 'block',
  reasons: [reason],
  policyVersion,
});

const STATUS_FOR: Record<Outcome, DecisionStatus> = {
  allow: 'allowed',
  ask_human: 'pending_approval',
  dry_run: 'dry_run',
  block: 'blocked',
};

// The decision pipeline. See docs/architecture.md for the order and why
// every step fails closed.
export class DecisionsService {
  constructor(private readonly deps: DecisionsDeps) {}

  // One span per decision, with the outcome, reasons, policy version, agent
  // and tool. Never the params: see src/modules/telemetry/telemetry.ts.
  // Without a caller the request is treated as coming from an agent key:
  // it can never be marked as made through the gateway.
  decide(tenantId: string, input: DecideInput, caller?: Caller): Promise<DecisionView> {
    return tracer().startActiveSpan('riskbound.decision', async (span) => {
      span.setAttributes({
        'riskbound.tenant_id': tenantId,
        'riskbound.agent': input.agent,
        'riskbound.tool': input.tool,
      });
      try {
        const view = await this.decideAndRecord(tenantId, input, caller);
        span.setAttributes(decisionAttributes(tenantId, view));
        return view;
      } catch (err) {
        failSpan(span, err);
        throw err;
      } finally {
        span.end();
      }
    });
  }

  private async decideAndRecord(
    tenantId: string,
    input: DecideInput,
    caller: Caller | undefined,
  ): Promise<DecisionView> {
    const { db, clock } = this.deps;

    // A gateway key, and an agent key that is bound, act only for their
    // agents. Anything else is refused before it is looked at or recorded:
    // the agent did not ask.
    const gatewayKeyId = caller?.role === 'gateway' ? caller.keyId : null;
    const heldTo = caller ? agentsHeldTo(caller) : null;
    if (caller && heldTo && !heldTo.includes(input.agent)) {
      throw new ForbiddenError(
        'agent_not_bound',
        `This ${caller.role} key is not bound to agent "${input.agent}"`,
      );
    }
    // Whether the agent's name was proven by the key, and not only said in
    // the request. Recorded with the decision (docs/adr/0034).
    const keyBound = heldTo !== null;

    if (input.idempotencyKey) {
      const existing = await this.findByIdempotencyKey(tenantId, input.idempotencyKey);
      if (existing) return this.view(existing.id, tenantId, caller);
    }

    // What is recorded is what the key proves. A claim to be the gateway
    // from any other key is a lie or a misconfiguration, and it is blocked
    // and recorded, so it shows in Watch (ADR 0012).
    const via: DecisionVia | null = gatewayKeyId
      ? 'gateway'
      : input.via === 'sdk'
        ? 'sdk'
        : null;
    const untrustedGatewayClaim = input.via === 'gateway' && !gatewayKeyId;

    const now = clock();
    const amountMinor = readAmount(input.params);
    const currency =
      typeof input.params.currency === 'string' ? input.params.currency : null;
    const context = toCedarContext(input.params);

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    if (!tenant) throw new NotFoundError('tenant');
    const [agent] = await db
      .select()
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.key, input.agent)));

    // The behaviour model describes the action before the policy reads it.
    // It never decides, and it never throws: when it cannot read the
    // history it says so and adds nothing.
    const behaviour =
      agent && this.deps.behaviour
        ? await this.deps.behaviour.assess(
            tenantId,
            agent.id,
            { tool: input.tool, params: input.params, amountMinor },
            now,
          )
        : unavailable();

    // Content screening describes what the action carries. Like the
    // behaviour model it never decides. If it cannot read the action, the
    // action is blocked: an unread action is not a clean one.
    let screening: Screening | null = null;
    try {
      screening = screen(input.params, input.screen);
    } catch (err) {
      console.error('content screening failed', err);
    }

    // The passport the action came with, checked again now: the holder may
    // have been stopped since the session opened. It never decides. It is
    // handed to the policy, which does.
    let passport: Passport | null = null;
    let passportRefusal: string | null = null;
    if (input.passport) {
      try {
        const checked = this.deps.passports
          ? await this.deps.passports.check(tenantId, {
              passport: input.passport.token,
              audience: input.passport.audience ?? null,
            })
          : null;
        if (checked?.admitted) passport = checked.passport;
        else passportRefusal = `passport_${checked?.reason ?? 'not_checked'}`;
      } catch (err) {
        console.error('passport check failed', err);
        passportRefusal = 'passport_error';
      }
    }

    // What the action exposes: stated by the caller, or read from the
    // tool's name. It describes and never decides (docs/adr/0047).
    // What an admin set for the tool wins over both.
    const exposure = exposureOf(
      input.tool,
      input.exposure,
      await toolExposureSetting(db, tenantId, input.tool),
    );

    // Filled in by evaluate when the action names a run: what the run had
    // used before this action.
    const seen: { run: RunSeen | null } = { run: null };
    const verdict = untrustedGatewayClaim
      ? block('via_not_trusted')
      : !screening
        ? block('screening_error')
        : passportRefusal
          ? block(passportRefusal)
          : await this.evaluate({
              seen,
              tenantId,
              killSwitch: tenant.killSwitch,
              agent,
              input,
              amountMinor,
              context,
              behaviour,
              screening,
              exposure,
              passport: passport ? toPassportContext(passport, now) : undefined,
              now,
            });
    const behaviourRecord = recordOf(behaviour);
    const screeningStored = screening ? screeningRecord(screening) : null;
    const exposureStored = exposureRecord(exposure);

    let created: {
      decisionId: string;
      approvalId: string | null;
      expiresAt: Date | null;
    };
    try {
      created = await db.transaction(async (tx) => {
        const [decision] = await tx
          .insert(decisions)
          .values({
            tenantId,
            agentId: agent?.id ?? null,
            agentKey: input.agent,
            tool: input.tool,
            params: input.params,
            outcome: verdict.outcome,
            status: STATUS_FOR[verdict.outcome],
            reasons: verdict.reasons,
            policyVersion: verdict.policyVersion,
            amountMinor,
            currency,
            idempotencyKey: input.idempotencyKey ?? null,
            via,
            gatewayKeyId,
            behaviour: behaviourRecord,
            screening: screeningStored,
            exposure: exposureStored,
            runId: input.runId ?? null,
            stepId: input.stepId ?? null,
            runSeen: seen.run,
            dryRunSupported: input.dryRunSupported ?? false,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: decisions.id });

        let approvalId: string | null = null;
        let expiresAt: Date | null = null;
        if (verdict.outcome === 'ask_human') {
          expiresAt = new Date(now.getTime() + this.deps.approvalTtlSeconds * 1000);
          const [approval] = await tx
            .insert(approvals)
            .values({ tenantId, decisionId: decision!.id, expiresAt, createdAt: now })
            .returning({ id: approvals.id });
          approvalId = approval!.id;
        }

        await this.deps.eventLog.append(tx, now, {
          tenantId,
          type: 'decision.made',
          decisionId: decision!.id,
          payload: {
            agent: input.agent,
            tool: input.tool,
            params: input.params,
            outcome: verdict.outcome,
            reasons: verdict.reasons,
            policy_version: verdict.policyVersion,
            approval_id: approvalId,
            approval_expires_at: expiresAt?.toISOString() ?? null,
            via,
            gateway_key_id: gatewayKeyId,
            key_bound: keyBound,
            claimed_via: input.via ?? null,
            behaviour: behaviourRecord,
            screening: screeningStored,
            exposure: exposureStored,
            // Whose agent this was, when it came on a passport.
            ...(passport
              ? {
                  passport: {
                    id: passport.id,
                    org_id: passport.org.id,
                    org_name: passport.org.name,
                    agent: passport.agent.name,
                  },
                }
              : {}),
            ...(input.runId
              ? {
                  run_id: input.runId,
                  step_id: input.stepId ?? null,
                  ...(seen.run ? { run: seen.run } : {}),
                }
              : {}),
          },
        });
        return { decisionId: decision!.id, approvalId, expiresAt };
      });
    } catch (err) {
      // Two requests with the same idempotency key raced. The loser returns
      // the winner's answer.
      if (input.idempotencyKey) {
        const existing = await this.findByIdempotencyKey(tenantId, input.idempotencyKey);
        if (existing) return this.view(existing.id, tenantId, caller);
      }
      throw err;
    }

    if (created.approvalId && created.expiresAt) {
      await this.deps.notifier
        .notify({
          tenantId,
          approvalId: created.approvalId,
          decisionId: created.decisionId,
          agent: input.agent,
          tool: input.tool,
          params: input.params,
          reasons: verdict.reasons,
          expiresAt: created.expiresAt,
        })
        .catch((err) => console.error('approval notification failed', err));
    }

    // Not awaited, and it cannot throw: the answer is already made.
    this.deps.alerts?.decisionSeen(tenantId, {
      decisionId: created.decisionId,
      agent: input.agent,
      agentId: agent?.id ?? null,
      tool: input.tool,
      outcome: verdict.outcome,
      reasons: verdict.reasons,
      behaviour: { learned: behaviour.learned, score: behaviour.score },
      findings: screening?.findings.map((f) => f.code) ?? [],
      runId: input.runId ?? null,
    });

    return this.view(created.decisionId, tenantId, caller);
  }

  // The decision log, newest first. `before` is the createdAt of the last row
  // already shown, for paging.
  async listRecent(
    tenantId: string,
    options: { limit: number; before?: Date; outcome?: Outcome; exposure?: ExposureKind },
  ) {
    const filters = [eq(decisions.tenantId, tenantId)];
    if (options.before) filters.push(lt(decisions.createdAt, options.before));
    if (options.outcome) filters.push(eq(decisions.outcome, options.outcome));
    if (options.exposure) {
      filters.push(
        sql`${decisions.exposure} -> 'kinds' @> ${JSON.stringify([options.exposure])}::jsonb`,
      );
    }

    const rows = await this.deps.db
      .select({
        id: decisions.id,
        agent: decisions.agentKey,
        tool: decisions.tool,
        params: decisions.params,
        outcome: decisions.outcome,
        status: decisions.status,
        reasons: decisions.reasons,
        policyVersion: decisions.policyVersion,
        amountMinor: decisions.amountMinor,
        currency: decisions.currency,
        screening: decisions.screening,
        exposure: decisions.exposure,
        runId: decisions.runId,
        createdAt: decisions.createdAt,
        updatedAt: decisions.updatedAt,
        approvalExpiresAt: approvals.expiresAt,
      })
      .from(decisions)
      .leftJoin(approvals, eq(approvals.decisionId, decisions.id))
      .where(and(...filters))
      .orderBy(desc(decisions.createdAt))
      .limit(options.limit);

    // An approval whose time ran out is recorded as a refusal the next time
    // the decision is read on its own (see get). The log says so already,
    // rather than showing it as still waiting.
    const now = this.deps.clock();
    return rows.map(({ approvalExpiresAt, screening, exposure, ...r }) => ({
      ...r,
      // What the action exposes, as kinds. Empty for an older decision.
      exposure: exposureKindsOf(exposure),
      // What screening found, as codes and places, never the text.
      findings: findingsOf(screening),
      status:
        r.status === 'pending_approval' && approvalExpiresAt && approvalExpiresAt <= now
          ? ('expired' as const)
          : r.status,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  // Reads a decision. If its approval has run out of time, this is where it
  // becomes a refusal.
  async get(
    tenantId: string,
    decisionId: string,
    caller?: Caller,
  ): Promise<DecisionView> {
    await this.assertVisible(tenantId, decisionId, caller);
    await this.expireIfDue(tenantId, decisionId);
    return this.view(decisionId, tenantId, caller);
  }

  // Records what happened when the action ran. Only an action that was
  // allowed or approved can report a result.
  async reportResult(
    tenantId: string,
    decisionId: string,
    result: { status: 'executed' | 'failed'; detail?: string },
    caller?: Caller,
  ): Promise<DecisionView> {
    await this.assertVisible(tenantId, decisionId, caller);
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(decisions)
        .where(and(eq(decisions.tenantId, tenantId), eq(decisions.id, decisionId)))
        .for('no key update');
      if (!row) throw new NotFoundError('decision');
      if (row.status !== 'allowed' && row.status !== 'approved') {
        throw new ConflictError(
          `A decision with status "${row.status}" cannot report a result`,
        );
      }
      await tx
        .update(decisions)
        .set({ status: result.status, updatedAt: now })
        .where(eq(decisions.id, decisionId));
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'decision.result',
        decisionId,
        payload: { status: result.status, detail: result.detail ?? null },
      });
    });
    return this.view(decisionId, tenantId, caller);
  }

  // A gateway key, and an agent key that is bound, see only decisions for
  // their agents. To them, any other decision does not exist: it cannot be
  // read, and its result cannot be reported.
  private async assertVisible(tenantId: string, decisionId: string, caller?: Caller) {
    const heldTo = caller ? agentsHeldTo(caller) : null;
    if (!heldTo) return;
    const [row] = await this.deps.db
      .select({ agentKey: decisions.agentKey })
      .from(decisions)
      .where(and(eq(decisions.tenantId, tenantId), eq(decisions.id, decisionId)));
    if (!row || !heldTo.includes(row.agentKey)) {
      throw new NotFoundError('decision');
    }
  }

  private async evaluate(args: {
    seen: { run: RunSeen | null };
    tenantId: string;
    killSwitch: boolean;
    agent: typeof agents.$inferSelect | undefined;
    input: DecideInput;
    amountMinor: number | null;
    context: ReturnType<typeof toCedarContext>;
    behaviour: Assessment;
    screening: Screening;
    exposure: Exposure;
    passport?: PassportContext;
    now: Date;
  }): Promise<Verdict> {
    const { tenantId, agent, input, amountMinor, behaviour, screening, now } = args;
    const { db, limiter, policies } = this.deps;

    if (!agent) return block('unknown_agent');
    if (args.killSwitch) return block('kill_switch');
    if (agent.status !== 'active') return block(`agent_${agent.status}`);

    let spentToday = 0;
    try {
      // A stopped run is refused before it uses any of the agent's rate.
      if (input.runId) {
        const run = await runState(db, tenantId, input.runId, agent.id, now);
        if (run.stopped) return block('run_stopped');
        args.seen.run = run.seen;
      }
      if (agent.ratePerMinute !== null) {
        const within = await limiter.hit(
          `rl:${tenantId}:${agent.id}`,
          agent.ratePerMinute,
          60,
        );
        if (!within) return block('rate_limited');
      }
      spentToday = await spentTodayMinor(db, tenantId, agent.id, now);
      if (
        agent.dailySpendCapMinor !== null &&
        amountMinor !== null &&
        spentToday + amountMinor > agent.dailySpendCapMinor
      ) {
        return block('spend_cap');
      }
      const over = args.seen.run && overBudget(agent, args.seen.run, amountMinor);
      if (over) return block(over);
    } catch (err) {
      console.error('limit check failed', err);
      return block('limit_error');
    }

    let active;
    try {
      active = await policies.getActive(tenantId);
    } catch (err) {
      console.error('policy load failed', err);
      return block('policy_error');
    }
    if (!active) return block('no_active_policy');

    try {
      const result = evaluatePolicy(active.parsed, {
        agent: agent.key,
        tool: input.tool,
        context: buildPolicyContext(input.params, {
          tool: input.tool,
          agent: agent.key,
          spentTodayMinor: spentToday,
          behaviour,
          screening,
          exposure: args.exposure,
          run: args.seen.run,
          passport: args.passport,
        }),
        dryRunSupported: input.dryRunSupported ?? false,
      });
      return { ...result, policyVersion: active.version };
    } catch (err) {
      console.error('policy evaluation failed', err);
      return block('policy_error', active.version);
    }
  }

  private async expireIfDue(tenantId: string, decisionId: string): Promise<void> {
    const now = this.deps.clock();
    await this.deps.db.transaction(async (tx) => {
      const [approval] = await tx
        .select()
        .from(approvals)
        .where(
          and(eq(approvals.tenantId, tenantId), eq(approvals.decisionId, decisionId)),
        )
        .for('no key update');
      if (!approval || approval.status !== 'pending' || approval.expiresAt > now) return;

      await tx
        .update(approvals)
        .set({ status: 'expired', resolvedAt: now })
        .where(eq(approvals.id, approval.id));
      await tx
        .update(decisions)
        .set({ status: 'expired', updatedAt: now })
        .where(eq(decisions.id, decisionId));
      await this.deps.eventLog.append(tx, now, {
        tenantId,
        type: 'approval.expired',
        decisionId,
        payload: { approval_id: approval.id },
      });
    });
  }

  private async findByIdempotencyKey(tenantId: string, key: string) {
    const [row] = await this.deps.db
      .select({ id: decisions.id })
      .from(decisions)
      .where(and(eq(decisions.tenantId, tenantId), eq(decisions.idempotencyKey, key)));
    return row;
  }

  private async view(
    decisionId: string,
    tenantId: string,
    caller?: Caller,
  ): Promise<DecisionView> {
    const [row] = await this.deps.db
      .select()
      .from(decisions)
      .where(and(eq(decisions.tenantId, tenantId), eq(decisions.id, decisionId)));
    if (!row) throw new NotFoundError('decision');
    const heldTo = caller ? agentsHeldTo(caller) : null;
    if (heldTo && !heldTo.includes(row.agentKey)) {
      throw new NotFoundError('decision');
    }

    const [approval] = await this.deps.db
      .select()
      .from(approvals)
      .where(eq(approvals.decisionId, decisionId));

    return {
      id: row.id,
      outcome: row.outcome,
      status: row.status,
      reasons: row.reasons,
      agent: row.agentKey,
      tool: row.tool,
      policyVersion: row.policyVersion,
      approval: approval
        ? {
            id: approval.id,
            status: approval.status,
            expiresAt: approval.expiresAt.toISOString(),
          }
        : null,
      createdAt: row.createdAt.toISOString(),
    };
  }
}

function readAmount(params: Record<string, unknown>): number | null {
  const raw = params.amount_minor;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
    throw new InvalidInputError(
      'params.amount_minor must be a whole number of minor units, zero or more',
    );
  }
  return raw;
}

// What is stored on the decision and signed into its event: what the model
// said at the moment of the decision, not what it would say today.
function recordOf(a: Assessment): Record<string, unknown> {
  return {
    method: a.method,
    learned: a.learned,
    available: a.available,
    score: a.score,
    band: a.band,
    learned_from: a.learnedFrom,
    signals: a.signals.map((s) => ({ code: s.code, detail: s.detail })),
  };
}
