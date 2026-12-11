import { and, asc, desc, eq, inArray, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../../src/common/clock';
import {
  ConflictError,
  InvalidInputError,
  NotFoundError,
} from '../../../src/common/errors';
import { decisions, events, losses } from '../../../src/db/schema';
import type { Db } from '../../../src/db/types';
import type { EventLog } from '../../../src/modules/decisions/event-log';
import type { EvidenceService } from '../../../src/modules/evidence/evidence.service';
import { toEvidenceEvent } from '../../../src/modules/evidence/rows';
import type { EventSigner } from '../../../src/modules/evidence/signer';
import {
  insureClaims,
  insureCovers,
  type ClaimCheck,
  type ClaimStatus,
} from '../db/schema';
import {
  CLAIM_DISCLAIMER,
  CLAIM_FILE_FORMAT,
  CLAIM_FILE_VERSION,
  HOW_TO_CHECK,
  type ClaimFile,
} from './claim-file';
import { inForce, RAN, termsOf, type CoverService } from './cover.service';
import { signPack, type SignedPack } from './pack';

export const CLAIMS = Symbol('CLAIMS');

const DAY_MS = 24 * 60 * 60 * 1000;

const minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const actor = z.string().trim().min(1).max(120).optional();
const note = z.string().trim().max(2000).optional();
// The provider's own number for the claim. It goes on the signed record.
const reference = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\r\n\t]+$/, 'one line only');

export const openClaimSchema = z.object({ loss_id: z.string().uuid(), note, actor });
export type OpenClaim = z.infer<typeof openClaimSchema>;

export const decideClaimSchema = z
  .object({
    answer: z.enum(['accepted', 'declined']),
    // What the provider agreed to pay. For an accepted claim only.
    agreed_minor: minor.optional(),
    provider_reference: reference,
    note,
    actor,
  })
  .refine((v) => v.answer === 'declined' || v.agreed_minor !== undefined, {
    message: 'give agreed_minor: what the provider agreed to pay',
  })
  .refine((v) => v.answer === 'accepted' || v.agreed_minor === undefined, {
    message: 'a declined claim has no agreed_minor',
  });
export type DecideClaim = z.infer<typeof decideClaimSchema>;

export const paidClaimSchema = z.object({ paid_minor: minor.optional(), actor });
export type PaidClaim = z.infer<typeof paidClaimSchema>;

export const listClaimsSchema = z.object({
  cover_id: z.string().uuid().optional(),
  status: z
    .enum(['open', 'submitted', 'accepted', 'declined', 'paid', 'withdrawn'])
    .optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type ListClaims = z.infer<typeof listClaimsSchema>;

export interface ClaimView {
  id: string;
  coverId: string;
  coverName: string;
  provider: string;
  lossId: string;
  decisionId: string;
  agent: string;
  tool: string;
  status: ClaimStatus;
  supported: boolean;
  checks: ClaimCheck[];
  currency: string;
  claimedMinor: number;
  agreedMinor: number | null;
  paidMinor: number | null;
  providerReference: string | null;
  note: string | null;
  openedAt: string;
  openedBy: string;
  submittedAt: string | null;
  decidedAt: string | null;
  paidAt: string | null;
}

type ClaimRow = typeof insureClaims.$inferSelect;
type CoverRow = typeof insureCovers.$inferSelect;
type LossRow = typeof losses.$inferSelect;
type DecisionRow = typeof decisions.$inferSelect;

const money = (minorUnits: number, currency: string) =>
  `${(minorUnits / 100).toFixed(2)} ${currency}`;

// Claims (docs/adr/0044). A claim is made on a cover for one recorded loss
// that came from one decision. What Riskbound adds is the checks: each is
// read from the record, and together they say whether the record supports
// the claim under the terms. Riskbound decides nothing. A person writes
// down what the provider answered, and every step is an event.
export class ClaimsService {
  constructor(
    private readonly deps: {
      db: Db;
      clock: Clock;
      eventLog: EventLog;
      evidence: EvidenceService;
      covers: CoverService;
      signer: EventSigner | null;
    },
  ) {}

  async open(tenantId: string, input: OpenClaim, by: string): Promise<ClaimView> {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    const [loss] = await db
      .select()
      .from(losses)
      .where(and(eq(losses.tenantId, tenantId), eq(losses.id, input.loss_id)));
    if (!loss) throw new NotFoundError('loss');
    if (!loss.decisionId) {
      throw new InvalidInputError(
        'This loss is not tied to a decision, so the record cannot show what the agent asked and what Riskbound answered. A claim needs that',
      );
    }
    const decision = await this.decision(tenantId, loss.decisionId);
    const cover = await this.coverFor(tenantId, decision);
    if (!cover) {
      throw new ConflictError(
        `No cover was in force for ${decision.agentKey}'s "${decision.tool}" in ${decision.currency ?? loss.currency} when that action was decided`,
      );
    }
    const [live] = await db
      .select({ id: insureClaims.id })
      .from(insureClaims)
      .where(
        and(
          eq(insureClaims.tenantId, tenantId),
          eq(insureClaims.lossId, loss.id),
          notInArray(insureClaims.status, ['withdrawn', 'declined']),
        ),
      );
    if (live) throw new ConflictError('There is already a claim for this loss');

    const worked = await this.work(tenantId, cover, loss, decision, now, null);
    const row = await db.transaction(async (tx) => {
      const [made] = await tx
        .insert(insureClaims)
        .values({
          tenantId,
          coverId: cover.id,
          lossId: loss.id,
          decisionId: decision.id,
          checks: worked.checks,
          supported: worked.supported,
          currency: cover.currency,
          claimedMinor: worked.claimedMinor,
          note: input.note || null,
          openedAt: now,
          openedBy: by,
          updatedAt: now,
        })
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'claim.opened',
        decisionId: decision.id,
        payload: {
          claim_id: made!.id,
          cover_id: cover.id,
          terms_digest: cover.termsDigest,
          loss_id: loss.id,
          agent: decision.agentKey,
          tool: decision.tool,
          supported: worked.supported,
          checks: worked.checks.map((c) => ({ check: c.check, passed: c.passed })),
          claimed_minor: worked.claimedMinor,
          currency: cover.currency,
          actor: by,
        },
      });
      return made!;
    });
    return toView(row, cover);
  }

  // Sends the claim: the checks are worked out again, because the loss may
  // have changed, and then they are fixed. A claim the record does not
  // support is not sent.
  async submit(tenantId: string, id: string, by: string): Promise<ClaimView> {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    const claim = await this.row(tenantId, id);
    if (claim.status !== 'open') {
      throw new ConflictError(`This claim is ${claim.status}, not open`);
    }
    const cover = await this.deps.covers.row(tenantId, claim.coverId);
    const decision = await this.decision(tenantId, claim.decisionId);
    const [loss] = await db
      .select()
      .from(losses)
      .where(and(eq(losses.tenantId, tenantId), eq(losses.id, claim.lossId)));
    const worked = await this.work(tenantId, cover, loss!, decision, claim.openedAt, id);
    const row = await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ status: insureClaims.status })
        .from(insureClaims)
        .where(and(eq(insureClaims.tenantId, tenantId), eq(insureClaims.id, id)))
        .for('update');
      if (locked?.status !== 'open') {
        throw new ConflictError('This claim is no longer open');
      }
      // Claims on one cover are sent one at a time, so two cannot both take
      // the last of the term limit.
      await tx
        .select({ id: insureCovers.id })
        .from(insureCovers)
        .where(and(eq(insureCovers.tenantId, tenantId), eq(insureCovers.id, cover.id)))
        .for('update');
      const used =
        (await this.deps.covers.usedByCover(tenantId, id, tx)).get(cover.id) ?? 0;
      const left = Math.max(0, cover.termLimitMinor - used);
      if (worked.supported && left < worked.claimedMinor) {
        worked.claimedMinor = left;
        if (left === 0) {
          worked.supported = false;
          worked.checks = worked.checks.map((c) =>
            c.check === 'limit_left'
              ? {
                  ...c,
                  passed: false,
                  detail: 'The term limit is used up by other claims',
                }
              : c,
          );
        }
      }
      if (!worked.supported) {
        // The fresh checks are kept, so the page shows why.
        const [kept] = await tx
          .update(insureClaims)
          .set({
            checks: worked.checks,
            supported: false,
            claimedMinor: 0,
            updatedAt: now,
          })
          .where(and(eq(insureClaims.tenantId, tenantId), eq(insureClaims.id, id)))
          .returning();
        return kept!;
      }
      const [next] = await tx
        .update(insureClaims)
        .set({
          status: 'submitted',
          checks: worked.checks,
          supported: true,
          claimedMinor: worked.claimedMinor,
          submittedAt: now,
          submittedBy: by,
          updatedAt: now,
        })
        .where(and(eq(insureClaims.tenantId, tenantId), eq(insureClaims.id, id)))
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'claim.submitted',
        decisionId: claim.decisionId,
        payload: {
          claim_id: id,
          cover_id: cover.id,
          terms_digest: cover.termsDigest,
          loss_id: claim.lossId,
          checks: worked.checks.map((c) => ({ check: c.check, passed: c.passed })),
          claimed_minor: worked.claimedMinor,
          currency: cover.currency,
          actor: by,
        },
      });
      return next!;
    });
    if (row.status !== 'submitted') {
      const failed = worked.checks.filter((c) => !c.passed).map((c) => c.detail);
      throw new ConflictError(
        `The record does not support this claim under the terms: ${failed.join('; ')}`,
      );
    }
    return toView(row, cover);
  }

  // What the provider answered, written down by a person.
  async decide(
    tenantId: string,
    id: string,
    input: DecideClaim,
    by: string,
  ): Promise<ClaimView> {
    const now = this.deps.clock();
    const row = await this.step(
      tenantId,
      id,
      ['submitted'],
      async (claim) => {
        if (input.answer === 'accepted' && input.agreed_minor! > claim.claimedMinor) {
          throw new InvalidInputError(
            `agreed_minor cannot be more than what was claimed (${claim.claimedMinor})`,
          );
        }
        return {
          set: {
            status: input.answer,
            agreedMinor: input.answer === 'accepted' ? input.agreed_minor! : null,
            providerReference: input.provider_reference,
            note: input.note === undefined ? claim.note : input.note || null,
            decidedAt: now,
            decidedBy: by,
          },
          event: {
            type: 'claim.decided' as const,
            payload: {
              answer: input.answer,
              agreed_minor: input.answer === 'accepted' ? input.agreed_minor! : null,
              claimed_minor: claim.claimedMinor,
              currency: claim.currency,
              provider_reference: input.provider_reference,
            },
          },
        };
      },
      by,
    );
    return this.viewOf(tenantId, row);
  }

  // The provider paid. The loss is left as it is: what a guarantee pays is
  // not money the failure gave back, so it does not make the loss smaller.
  async paid(
    tenantId: string,
    id: string,
    input: PaidClaim,
    by: string,
  ): Promise<ClaimView> {
    const now = this.deps.clock();
    const row = await this.step(
      tenantId,
      id,
      ['accepted'],
      async (claim) => {
        const paidMinor = input.paid_minor ?? claim.agreedMinor ?? 0;
        if (paidMinor > (claim.agreedMinor ?? 0)) {
          throw new InvalidInputError(
            `paid_minor cannot be more than what was agreed (${claim.agreedMinor ?? 0})`,
          );
        }
        return {
          set: { status: 'paid' as const, paidMinor, paidAt: now, paidBy: by },
          event: {
            type: 'claim.paid' as const,
            payload: {
              paid_minor: paidMinor,
              agreed_minor: claim.agreedMinor,
              currency: claim.currency,
              provider_reference: claim.providerReference,
            },
          },
        };
      },
      by,
    );
    return this.viewOf(tenantId, row);
  }

  async withdraw(tenantId: string, id: string, by: string): Promise<ClaimView> {
    const now = this.deps.clock();
    const row = await this.step(
      tenantId,
      id,
      ['open', 'submitted'],
      async (claim) => ({
        set: { status: 'withdrawn' as const, withdrawnAt: now, withdrawnBy: by },
        event: { type: 'claim.withdrawn' as const, payload: { was: claim.status } },
      }),
      by,
    );
    return this.viewOf(tenantId, row);
  }

  async list(tenantId: string, query: ListClaims): Promise<{ claims: ClaimView[] }> {
    const { db } = this.deps;
    const rows = await db
      .select()
      .from(insureClaims)
      .where(
        and(
          eq(insureClaims.tenantId, tenantId),
          query.cover_id ? eq(insureClaims.coverId, query.cover_id) : undefined,
          query.status ? eq(insureClaims.status, query.status) : undefined,
        ),
      )
      .orderBy(desc(insureClaims.openedAt))
      .limit(query.limit);
    if (rows.length === 0) return { claims: [] };
    const coverRows = await db
      .select()
      .from(insureCovers)
      .where(
        and(
          eq(insureCovers.tenantId, tenantId),
          inArray(insureCovers.id, [...new Set(rows.map((r) => r.coverId))]),
        ),
      );
    return {
      claims: rows.map((r) => {
        const cover = coverRows.find((c) => c.id === r.coverId)!;
        return toView(r, cover);
      }),
    };
  }

  async get(tenantId: string, id: string): Promise<ClaimView> {
    return this.viewOf(tenantId, await this.row(tenantId, id));
  }

  // The claim file: the claim, the terms, the loss, the action and every
  // signed event about it, with the whole record checked. Signed.
  async file(tenantId: string, id: string): Promise<SignedPack<ClaimFile>> {
    const { db, clock, evidence, signer } = this.deps;
    const claim = await this.row(tenantId, id);
    const cover = await this.deps.covers.row(tenantId, claim.coverId);
    const decision = await this.decision(tenantId, claim.decisionId);
    const [loss] = await db
      .select()
      .from(losses)
      .where(and(eq(losses.tenantId, tenantId), eq(losses.id, claim.lossId)));
    const eventRows = await db
      .select()
      .from(events)
      .where(and(eq(events.tenantId, tenantId), eq(events.decisionId, decision.id)))
      .orderBy(asc(events.seq));
    const about = eventRows.map(toEvidenceEvent);
    const used = new Set(about.flatMap((e) => (e.key_id ? [e.key_id] : [])));
    const [known, report] = await Promise.all([
      evidence.keys(tenantId),
      evidence.verify(tenantId),
    ]);
    const made = about.find((e) => e.type === 'decision.made');
    const proven = made?.payload.key_bound;
    const period = inForce(cover);
    const file: ClaimFile = {
      format: CLAIM_FILE_FORMAT,
      version: CLAIM_FILE_VERSION,
      generated_at: clock().toISOString(),
      tenant_id: tenantId,
      disclaimer: CLAIM_DISCLAIMER,
      how_to_check: HOW_TO_CHECK,
      claim: {
        id: claim.id,
        status: claim.status,
        currency: claim.currency,
        claimed_minor: claim.claimedMinor,
        agreed_minor: claim.agreedMinor,
        paid_minor: claim.paidMinor,
        provider_reference: claim.providerReference,
        opened_at: claim.openedAt.toISOString(),
        opened_by: claim.openedBy,
        submitted_at: claim.submittedAt?.toISOString() ?? null,
        submitted_by: claim.submittedBy,
        decided_at: claim.decidedAt?.toISOString() ?? null,
        decided_by: claim.decidedBy,
        paid_at: claim.paidAt?.toISOString() ?? null,
        paid_by: claim.paidBy,
      },
      supported: claim.supported,
      checks: claim.checks,
      cover: {
        id: cover.id,
        status: cover.status,
        terms: termsOf(cover),
        terms_digest: cover.termsDigest,
        in_force: period
          ? { from: period.from.toISOString(), to: period.to.toISOString() }
          : null,
        activated_by: cover.activatedBy,
      },
      loss: {
        id: loss!.id,
        kind: loss!.kind,
        amount_minor: loss!.amountMinor,
        recovered_minor: loss!.recoveredMinor,
        net_minor: loss!.amountMinor - loss!.recoveredMinor,
        currency: loss!.currency,
        occurred_at: loss!.occurredAt.toISOString(),
        status: loss!.status,
        recorded_at: loss!.recordedAt.toISOString(),
        recorded_by: loss!.recordedBy,
        source:
          'recorded by the organisation itself, not audited by Riskbound or anyone else',
      },
      action: {
        decision_id: decision.id,
        agent: decision.agentKey,
        tool: decision.tool,
        amount_minor: decision.amountMinor,
        currency: decision.currency,
        outcome: decision.outcome,
        status: decision.status,
        reasons: decision.reasons,
        policy_version: decision.policyVersion,
        via: decision.via,
        agent_proven: typeof proven === 'boolean' ? proven : null,
        decided_at: decision.createdAt.toISOString(),
      },
      events: about,
      keys: known.keys.flatMap((k) =>
        used.has(k.keyId) && k.algorithm && k.publicKeyPem
          ? [{ key_id: k.keyId, algorithm: k.algorithm, public_key_pem: k.publicKeyPem }]
          : [],
      ),
      record: {
        ok: report.ok,
        events_checked: report.checked,
        problem: report.problem,
        fully_signed: report.fullySigned,
        sealing: report.seals.enabled,
      },
    };
    return signPack(file, signer);
  }

  // ---- The checks.

  // Everything the record is asked about a claim, in the order a person
  // would ask it. `openedAt` is when the claim was opened, which is what
  // the claim period is measured to.
  private async work(
    tenantId: string,
    cover: CoverRow,
    loss: LossRow,
    decision: DecisionRow,
    openedAt: Date,
    claimId: string | null,
  ): Promise<{ checks: ClaimCheck[]; supported: boolean; claimedMinor: number }> {
    const { db, evidence, covers } = this.deps;
    const checks: ClaimCheck[] = [];
    const add = (check: string, passed: boolean, detail: string) =>
      checks.push({ check, passed, detail });

    const ran = RAN.includes(decision.status);
    add(
      'cleared_to_run',
      ran,
      ran
        ? `Riskbound answered ${decision.outcome} and the action is recorded as ${decision.status}`
        : `Riskbound answered ${decision.outcome} and the action is recorded as ${decision.status}: it was not cleared to run`,
    );

    if (cover.requiresProvenAgent) {
      const [made] = await db
        .select({ payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.tenantId, tenantId),
            eq(events.decisionId, decision.id),
            eq(events.type, 'decision.made'),
          ),
        )
        .orderBy(asc(events.seq))
        .limit(1);
      const proven = made?.payload.key_bound === true;
      add(
        'agent_proven',
        proven,
        proven
          ? "The agent's name was proven by its key"
          : "The agent's name was only stated in the request, not proven by its key",
      );
    }
    if (cover.requiresGateway) {
      const gateway = decision.via === 'gateway';
      add(
        'through_gateway',
        gateway,
        gateway
          ? 'The action came through the gateway'
          : 'The action did not come through the gateway',
      );
    }

    const lastDay = new Date(decision.createdAt.getTime() + cover.claimDays * DAY_MS);
    const inTime = openedAt.getTime() <= lastDay.getTime();
    add(
      'claimed_in_time',
      inTime,
      inTime
        ? `Opened within ${cover.claimDays} days of the action`
        : `Opened more than ${cover.claimDays} days after the action`,
    );

    const net = loss.amountMinor - loss.recoveredMinor;
    const over = net > cover.excessMinor;
    add(
      'loss_over_excess',
      over,
      over
        ? `The loss after what came back is ${money(net, loss.currency)}, over the excess of ${money(cover.excessMinor, cover.currency)}`
        : `The loss after what came back is ${money(net, loss.currency)}, not over the excess of ${money(cover.excessMinor, cover.currency)}`,
    );

    const used =
      (await covers.usedByCover(tenantId, claimId ?? undefined)).get(cover.id) ?? 0;
    const left = Math.max(0, cover.termLimitMinor - used);
    add(
      'limit_left',
      left > 0,
      left > 0
        ? `${money(left, cover.currency)} of the term limit is left`
        : 'The term limit is used up by other claims',
    );

    const report = await evidence.verify(tenantId);
    add(
      'record_intact',
      report.ok,
      report.ok
        ? `The signed record checks: ${report.checked} events`
        : `The signed record does not check at event ${report.brokenAtSeq ?? '?'} (${report.problem ?? 'unknown'})`,
    );

    const supported = checks.every((c) => c.passed);
    const claimedMinor = supported
      ? Math.min(net - cover.excessMinor, cover.perActionLimitMinor, left)
      : 0;
    return { checks, supported, claimedMinor };
  }

  // The cover that was in force for a decision's action when it was
  // decided. At most one: bringing a cover into force refuses an overlap.
  private async coverFor(
    tenantId: string,
    decision: DecisionRow,
  ): Promise<CoverRow | null> {
    if (!decision.currency) return null;
    const rows = await this.deps.db
      .select()
      .from(insureCovers)
      .where(
        and(
          eq(insureCovers.tenantId, tenantId),
          eq(insureCovers.agentKey, decision.agentKey),
          eq(insureCovers.tool, decision.tool),
          eq(insureCovers.currency, decision.currency),
          inArray(insureCovers.status, ['active', 'ended']),
        ),
      );
    const at = decision.createdAt.getTime();
    return (
      rows.find((r) => {
        const p = inForce(r);
        return p && p.from.getTime() <= at && at < p.to.getTime();
      }) ?? null
    );
  }

  // ---- Helpers.

  // One change of state: lock the claim, check where it stands, write the
  // change and its event together.
  private async step(
    tenantId: string,
    id: string,
    from: ClaimStatus[],
    change: (claim: ClaimRow) => Promise<{
      set: Partial<ClaimRow>;
      event: {
        type: 'claim.decided' | 'claim.paid' | 'claim.withdrawn';
        payload: Record<string, unknown>;
      };
    }>,
    by: string,
  ): Promise<ClaimRow> {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    return db.transaction(async (tx) => {
      const [claim] = await tx
        .select()
        .from(insureClaims)
        .where(and(eq(insureClaims.tenantId, tenantId), eq(insureClaims.id, id)))
        .for('update');
      if (!claim) throw new NotFoundError('claim');
      if (!from.includes(claim.status)) {
        throw new ConflictError(
          `This claim is ${claim.status}. This step is for a claim that is ${from.join(' or ')}`,
        );
      }
      const { set, event } = await change(claim);
      const [next] = await tx
        .update(insureClaims)
        .set({ ...set, updatedAt: now })
        .where(and(eq(insureClaims.tenantId, tenantId), eq(insureClaims.id, id)))
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: event.type,
        decisionId: claim.decisionId,
        payload: {
          claim_id: id,
          cover_id: claim.coverId,
          loss_id: claim.lossId,
          ...event.payload,
          actor: by,
        },
      });
      return next!;
    });
  }

  private async row(tenantId: string, id: string): Promise<ClaimRow> {
    const [row] = await this.deps.db
      .select()
      .from(insureClaims)
      .where(and(eq(insureClaims.tenantId, tenantId), eq(insureClaims.id, id)));
    if (!row) throw new NotFoundError('claim');
    return row;
  }

  private async decision(tenantId: string, id: string): Promise<DecisionRow> {
    const [row] = await this.deps.db
      .select()
      .from(decisions)
      .where(and(eq(decisions.tenantId, tenantId), eq(decisions.id, id)));
    if (!row) throw new NotFoundError('decision');
    return row;
  }

  private async viewOf(tenantId: string, row: ClaimRow): Promise<ClaimView> {
    return toView(row, await this.deps.covers.row(tenantId, row.coverId));
  }
}

function toView(row: ClaimRow, cover: CoverRow): ClaimView {
  return {
    id: row.id,
    coverId: row.coverId,
    coverName: cover.name,
    provider: cover.provider,
    lossId: row.lossId,
    decisionId: row.decisionId,
    agent: cover.agentKey,
    tool: cover.tool,
    status: row.status,
    supported: row.supported,
    checks: row.checks,
    currency: row.currency,
    claimedMinor: row.claimedMinor,
    agreedMinor: row.agreedMinor,
    paidMinor: row.paidMinor,
    providerReference: row.providerReference,
    note: row.note,
    openedAt: row.openedAt.toISOString(),
    openedBy: row.openedBy,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    paidAt: row.paidAt?.toISOString() ?? null,
  };
}
