import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import { DomainError, ForbiddenError, NotFoundError } from '../../common/errors';
import { decisions, type ApiKeyRole } from '../../db/schema';
import type { Db } from '../../db/types';
import type { AlertsService } from '../alerts/alerts.service';
import { agentsHeldTo } from '../auth/api-keys.service';
import type { EventLog } from '../decisions/event-log';
import type { RateLimiter } from '../limits/rate-limiter';
import { buildResultContext, evaluateResultPolicy } from '../policy/policy-engine';
import type { PolicyStore } from '../policy/policy.store';
import { screen, screeningRecord, type Finding } from '../screening/screening';

export const RESULTS = Symbol('RESULTS');

// At most this many result checks a minute for one agent. A result check
// reads up to 400,000 characters, so it is limited like a decision is.
export const RESULT_CHECKS_PER_MINUTE = 600;

export const checkResultSchema = z.object({
  agent: z.string().min(1).max(120),
  tool: z.string().min(1).max(120),
  // The decision that allowed the call, when there was one. A read-only
  // tool behind the gateway is called with no decision.
  decision_id: z.string().uuid().optional(),
  // What the tool sent back, by name. Read and hashed, never stored.
  text: z
    .record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().max(50_000))
    .refine((r) => Object.keys(r).length >= 1, 'at least one text')
    .refine((r) => Object.keys(r).length <= 8, 'at most 8 texts'),
  // True when the result was longer than what was sent, so part of it was
  // not read. A rule can ask: context.screening.truncated.
  truncated: z.boolean().optional(),
});
export type CheckResult = z.infer<typeof checkResultSchema>;

export interface ResultCheck {
  // deliver: the result may go to the agent. withhold: it must not.
  outcome: 'deliver' | 'withhold';
  // The rules that withheld it, or why it could not be judged.
  reasons: string[];
  // What was found, as codes and places. Never the text.
  findings: Finding[];
  // Whether this check is in the evidence log. A result with nothing found
  // that is delivered leaves no record.
  recorded: boolean;
}

interface Caller {
  role: ApiKeyRole;
  agents: readonly string[];
  bound?: boolean;
}

export class TooManyResultChecksError extends DomainError {
  constructor() {
    super('too_many_requests', 'Too many result checks for this agent', 429);
  }
}

// The statuses of a decision whose tool may have run.
const RAN = ['allowed', 'approved', 'executed', 'failed'];

// Checks what a tool sent back before it reaches the agent (docs/adr/0037).
//
// Screening reads the result and says what it found. It never decides. The
// organisation's rules for `Action::"receive"` decide, and with no rule
// against it a result is delivered. If the result cannot be read or the
// rules cannot be asked, it is withheld: a result that was not checked does
// not go through.
export class ResultsService {
  constructor(
    private readonly deps: {
      db: Db;
      policies: PolicyStore;
      limiter: RateLimiter;
      eventLog: EventLog;
      clock: Clock;
      alerts?: AlertsService;
    },
  ) {}

  async check(
    tenantId: string,
    input: CheckResult,
    caller?: Caller,
  ): Promise<ResultCheck> {
    const { db, policies, limiter, eventLog, clock } = this.deps;

    // A gateway key, and an agent key that is bound, speak only for their
    // agents, as for a decision.
    const heldTo = caller ? agentsHeldTo(caller) : null;
    if (caller && heldTo && !heldTo.includes(input.agent)) {
      throw new ForbiddenError(
        'agent_not_bound',
        `This ${caller.role} key is not bound to agent "${input.agent}"`,
      );
    }

    if (input.decision_id) {
      const [row] = await db
        .select({
          agentKey: decisions.agentKey,
          tool: decisions.tool,
          status: decisions.status,
        })
        .from(decisions)
        .where(
          and(eq(decisions.tenantId, tenantId), eq(decisions.id, input.decision_id)),
        );
      // A result is checked for the call it came from and no other.
      if (
        !row ||
        row.agentKey !== input.agent ||
        row.tool !== input.tool ||
        !RAN.includes(row.status)
      ) {
        throw new NotFoundError('decision');
      }
    }

    const allowed = await limiter.hit(
      `result:${tenantId}:${input.agent}`,
      RESULT_CHECKS_PER_MINUTE,
      60,
    );
    if (!allowed) throw new TooManyResultChecksError();

    let findings: Finding[] = [];
    let record: Record<string, unknown> | null = null;
    let outcome: ResultCheck['outcome'] = 'withhold';
    let reasons: string[] = [];
    try {
      // A result is text the agent receives: a promise in it is not ours.
      const screening = screen({}, input.text, { wording: false });
      if (input.truncated) screening.truncated = true;
      findings = screening.findings;
      record = screeningRecord(screening);
      const active = await policies.getActive(tenantId);
      if (!active) {
        // No policy at all has no rule about results.
        outcome = 'deliver';
      } else {
        const result = evaluateResultPolicy(active.parsed, {
          agent: input.agent,
          tool: input.tool,
          context: buildResultContext({
            tool: input.tool,
            agent: input.agent,
            screening,
          }),
        });
        outcome = result.outcome;
        reasons = result.reasons;
      }
    } catch (err) {
      console.error('result check failed', err instanceof Error ? err.message : err);
      outcome = 'withhold';
      reasons = ['screening_error'];
    }

    // Kept in the evidence log when something was found or the result was
    // withheld. A clean result that is delivered is the common case, and a
    // record of each would double the log for no finding.
    const recorded = outcome === 'withhold' || findings.length > 0;
    if (recorded) {
      const now = clock();
      await db.transaction(async (tx) => {
        await eventLog.append(tx, now, {
          tenantId,
          type: 'result.screened',
          decisionId: input.decision_id ?? null,
          payload: {
            agent: input.agent,
            tool: input.tool,
            outcome,
            reasons,
            screening: record,
          },
        });
      });
    }

    // Not awaited, and it cannot throw: the answer is already made.
    this.deps.alerts?.resultSeen(tenantId, {
      decisionId: input.decision_id ?? null,
      agent: input.agent,
      tool: input.tool,
      outcome,
      findings: findings.map((f) => f.code),
    });

    return { outcome, reasons, findings, recorded };
  }
}
