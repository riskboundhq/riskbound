import { and, desc, eq } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { NotFoundError } from '../../common/errors';
import { sha256 } from '../../common/hash';
import { policies, type RunSeen } from '../../db/schema';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';
import { exposureOf } from '../exposure/exposure';
import { toolExposureSetting } from '../exposure/exposure.service';
import {
  buildPolicyContext,
  evaluatePolicy,
  parsePolicySet,
  type ParsedPolicySet,
  type PolicyResult,
} from './policy-engine';

export const POLICY_STORE = Symbol('POLICY_STORE');

export interface SimulateInput {
  // A draft to try. Without it, only the live policy is tried.
  source?: string;
  agent: string;
  tool: string;
  params: Record<string, unknown>;
  dryRunSupported: boolean;
  // Stands in for what the agent has already spent today.
  spentTodayMinor: number;
  // Stands in for what the run has used so far. Without it, the action is
  // tried as one made outside a run.
  run?: RunSeen;
}

export interface SimulateResult {
  draft: PolicyResult | null;
  live: (PolicyResult & { version: number }) | null;
}

export interface ActivePolicy {
  version: number;
  parsed: ParsedPolicySet;
}

// Policies are versioned and never edited. Storing one and making it live
// are separate steps, and going live is recorded as an event.
export class PolicyStore {
  // Parsed policy sets by policy row id. A row never changes, so an entry
  // never goes stale.
  private readonly parsedCache = new Map<string, ParsedPolicySet>();

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly eventLog: EventLog,
  ) {}

  async create(tenantId: string, source: string, note?: string) {
    parsePolicySet(source); // Refuses a policy that does not parse.

    const [latest] = await this.db
      .select({ version: policies.version })
      .from(policies)
      .where(eq(policies.tenantId, tenantId))
      .orderBy(desc(policies.version))
      .limit(1);

    const [row] = await this.db
      .insert(policies)
      .values({
        tenantId,
        version: (latest?.version ?? 0) + 1,
        source,
        sourceHash: sha256(source),
        note: note ?? null,
      })
      .returning();
    return row!;
  }

  async activate(tenantId: string, version: number, actor: string) {
    return this.db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(policies)
        .where(and(eq(policies.tenantId, tenantId), eq(policies.version, version)));
      if (!target) throw new NotFoundError(`policy version ${version}`);

      const now = this.clock();
      await tx
        .update(policies)
        .set({ active: false })
        .where(and(eq(policies.tenantId, tenantId), eq(policies.active, true)));
      await tx
        .update(policies)
        .set({ active: true, activatedAt: now })
        .where(eq(policies.id, target.id));

      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'policy.activated',
        decisionId: null,
        payload: { version, source_hash: target.sourceHash, actor },
      });
      return { version, sourceHash: target.sourceHash };
    });
  }

  async getActive(tenantId: string): Promise<ActivePolicy | null> {
    const [row] = await this.db
      .select()
      .from(policies)
      .where(and(eq(policies.tenantId, tenantId), eq(policies.active, true)))
      .limit(1);
    if (!row) return null;

    let parsed = this.parsedCache.get(row.id);
    if (!parsed) {
      parsed = parsePolicySet(row.source);
      this.parsedCache.set(row.id, parsed);
    }
    return { version: row.version, parsed };
  }

  // One version in full, including its text.
  async getVersion(tenantId: string, version: number) {
    const [row] = await this.db
      .select({
        version: policies.version,
        source: policies.source,
        sourceHash: policies.sourceHash,
        note: policies.note,
        active: policies.active,
        createdAt: policies.createdAt,
        activatedAt: policies.activatedAt,
      })
      .from(policies)
      .where(and(eq(policies.tenantId, tenantId), eq(policies.version, version)));
    if (!row) throw new NotFoundError(`policy version ${version}`);
    return row;
  }

  // Answers "what would happen" for one request, against a draft and the live
  // policy. Policy only: limits, stop controls and approvals are not applied,
  // and nothing is recorded.
  async simulate(tenantId: string, input: SimulateInput): Promise<SimulateResult> {
    const request = {
      agent: input.agent,
      tool: input.tool,
      context: buildPolicyContext(input.params, {
        tool: input.tool,
        agent: input.agent,
        spentTodayMinor: input.spentTodayMinor,
        run: input.run,
        // What an admin set for the tool, as a real decision would see.
        exposure: exposureOf(
          input.tool,
          undefined,
          await toolExposureSetting(this.db, tenantId, input.tool),
        ),
      }),
      dryRunSupported: input.dryRunSupported,
    };

    const draft =
      input.source === undefined
        ? null
        : evaluatePolicy(parsePolicySet(input.source), request);
    const active = await this.getActive(tenantId);
    const live = active
      ? { ...evaluatePolicy(active.parsed, request), version: active.version }
      : null;
    return { draft, live };
  }

  async list(tenantId: string) {
    return this.db
      .select({
        version: policies.version,
        active: policies.active,
        note: policies.note,
        sourceHash: policies.sourceHash,
        createdAt: policies.createdAt,
        activatedAt: policies.activatedAt,
      })
      .from(policies)
      .where(eq(policies.tenantId, tenantId))
      .orderBy(desc(policies.version));
  }
}
