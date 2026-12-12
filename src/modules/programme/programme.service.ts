import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import { ConflictError, ForbiddenError, NotFoundError } from '../../common/errors';
import { rowsOf } from '../../db/rows';
import {
  certificates,
  decisions,
  incidentItems,
  incidents,
  losses,
  programmeClaims,
  programmeEnrolments,
  type ProgrammeCheck,
} from '../../db/schema';
import { runWithTenant } from '../../db/tenant-scope';
import type { Db } from '../../db/types';
import type { Principal } from '../auth/api-keys.service';
import type { EventLog } from '../decisions/event-log';
import { eligibility, yearOf } from './eligibility';

export const PROGRAMME = Symbol('PROGRAMME');

export const NOT_OPEN = 'The cover programme is not open on this Riskbound';

export const PROGRAMME_NOTE =
  "The cover is given by the provider named in the terms, on those terms, and the provider decides every claim. Riskbound software checks who may join, records what was agreed and shows what its signed record says about a claim. A check passing is not a decision to pay. Losses and costs are the organisation's own account and nobody has audited them.";

export interface ProgrammeSettings {
  provider: string;
  capMinor: number;
  currency: string;
  termsVersion: string;
  termsUrl: string;
}

const actor = z.string().trim().min(1).max(120).optional();

export const enrolSchema = z.object({
  // The version the person read. It must be the one on offer.
  accept_terms_version: z.string().min(1).max(40),
  actor,
});
export type Enrol = z.infer<typeof enrolSchema>;

export const claimSchema = z.object({
  incident_id: z.string().uuid(),
  amount_minor: z.number().int().min(1).max(1_000_000_000_000),
  actor,
});
export type OpenClaim = z.infer<typeof claimSchema>;

export const decideSchema = z
  .object({
    decision: z.enum(['approve', 'decline']),
    // What the provider approved. Needed to approve.
    approved_minor: z.number().int().min(1).max(1_000_000_000_000).optional(),
    reason: z.string().trim().min(3).max(2000),
    actor: z.string().trim().min(1).max(120),
  })
  .refine((v) => v.decision === 'decline' || v.approved_minor !== undefined, {
    message: 'give approved_minor to approve',
  });
export type Decide = z.infer<typeof decideSchema>;

type Enrolment = typeof programmeEnrolments.$inferSelect;
type Claim = typeof programmeClaims.$inferSelect;

const claimView = (c: Claim) => ({
  id: c.id,
  incidentId: c.incidentId,
  amountMinor: Number(c.amountMinor),
  currency: c.currency,
  status: c.status,
  checks: c.checks,
  submittedAt: c.submittedAt.toISOString(),
  submittedBy: c.submittedBy,
  decidedMinor: c.decidedMinor === null ? null : Number(c.decidedMinor),
  decidedAt: c.decidedAt?.toISOString() ?? null,
  reason: c.reason,
  paidAt: c.paidAt?.toISOString() ?? null,
});

// The cover programme (docs/adr/0052). An organisation that holds a
// certificate and has a history joins by accepting a provider's terms.
// When something goes wrong it puts a claim in from an incident, the
// record is read against it, and the provider's decision is recorded,
// never past the yearly cap.
//
// Riskbound software decides nothing here except who may join and how
// much is left under the cap. With no settings, all of it is off.
export class ProgrammeService {
  constructor(
    private readonly deps: {
      db: Db;
      clock: Clock;
      eventLog: EventLog;
      settings: ProgrammeSettings | null;
    },
  ) {}

  get open(): boolean {
    return this.deps.settings !== null;
  }

  private settings(): ProgrammeSettings {
    if (!this.deps.settings) throw new ConflictError(NOT_OPEN);
    return this.deps.settings;
  }

  private async live(db: Db, tenantId: string): Promise<Enrolment | null> {
    const [row] = await db
      .select()
      .from(programmeEnrolments)
      .where(
        and(
          eq(programmeEnrolments.tenantId, tenantId),
          eq(programmeEnrolments.status, 'enrolled'),
        ),
      );
    return row ?? null;
  }

  private async facts(db: Db, tenantId: string, now: Date) {
    const since = new Date(now.getTime() - 30 * 86_400_000);
    const [[certificate], [first], [recent]] = await Promise.all([
      db
        .select({ status: certificates.status })
        .from(certificates)
        .where(
          and(eq(certificates.tenantId, tenantId), isNull(certificates.withdrawnAt)),
        ),
      db
        .select({ at: sql<Date | null>`min(${decisions.createdAt})` })
        .from(decisions)
        .where(eq(decisions.tenantId, tenantId)),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(decisions)
        .where(and(eq(decisions.tenantId, tenantId), gte(decisions.createdAt, since))),
    ]);
    return {
      certificate: certificate?.status ?? null,
      firstDecisionAt: first?.at ? new Date(first.at) : null,
      decisions30d: recent?.n ?? 0,
    };
  }

  // What has been approved or paid in the year of the enrolment that
  // `at` falls in. Claims still waiting do not count.
  private async used(db: Db, enrolment: Enrolment, at: Date): Promise<number> {
    const { start, end } = yearOf(enrolment.acceptedAt, at);
    const [row] = await db
      .select({ n: sql<string>`coalesce(sum(${programmeClaims.decidedMinor}), 0)` })
      .from(programmeClaims)
      .where(
        and(
          eq(programmeClaims.tenantId, enrolment.tenantId),
          eq(programmeClaims.enrolmentId, enrolment.id),
          inArray(programmeClaims.status, ['approved', 'paid']),
          gte(programmeClaims.decidedAt, start),
          lt(programmeClaims.decidedAt, end),
        ),
      );
    return Number(row?.n ?? 0);
  }

  async status(tenantId: string) {
    const { db, clock, settings } = this.deps;
    const now = clock();
    const enrolment = await this.live(db, tenantId);
    if (!settings && !enrolment) {
      return { open: false as const, note: PROGRAMME_NOTE };
    }
    const [facts, claims, used] = await Promise.all([
      this.facts(db, tenantId, now),
      db
        .select()
        .from(programmeClaims)
        .where(eq(programmeClaims.tenantId, tenantId))
        .orderBy(desc(programmeClaims.submittedAt))
        .limit(100),
      enrolment ? this.used(db, enrolment, now) : 0,
    ]);
    const year = enrolment ? yearOf(enrolment.acceptedAt, now) : null;
    return {
      open: settings !== null,
      note: PROGRAMME_NOTE,
      // What is on offer now, to someone who has not joined.
      offer: settings
        ? {
            provider: settings.provider,
            capMinor: settings.capMinor,
            currency: settings.currency,
            termsVersion: settings.termsVersion,
            termsUrl: settings.termsUrl,
          }
        : null,
      eligibility: eligibility(facts, now),
      enrolment: enrolment
        ? {
            provider: enrolment.provider,
            termsVersion: enrolment.termsVersion,
            termsUrl: enrolment.termsUrl,
            capMinor: Number(enrolment.capMinor),
            currency: enrolment.currency,
            acceptedAt: enrolment.acceptedAt.toISOString(),
            acceptedBy: enrolment.acceptedBy,
            yearEnds: year!.end.toISOString(),
            usedMinor: used,
            remainingMinor: Math.max(0, Number(enrolment.capMinor) - used),
          }
        : null,
      claims: claims.map(claimView),
    };
  }

  // Joins the programme. Only a person signed in as themselves may accept
  // terms for the organisation: a key is not a person.
  async enrol(principal: Principal, input: Enrol, by: string) {
    const s = this.settings();
    const { db, clock, eventLog } = this.deps;
    const tenantId = principal.tenantId;
    if (!principal.person) {
      throw new ForbiddenError(
        'person_required',
        'Terms are accepted by a person signed in as themselves, not with a key',
      );
    }
    if (input.accept_terms_version !== s.termsVersion) {
      throw new ConflictError(
        `The terms on offer are version ${s.termsVersion}. Read those and accept them`,
      );
    }
    const now = clock();
    await db.transaction(async (tx) => {
      if (await this.live(tx, tenantId)) {
        throw new ConflictError('This organisation has already joined');
      }
      const check = eligibility(await this.facts(tx, tenantId, now), now);
      if (!check.eligible) {
        const failing = check.checks.filter((c) => !c.ok).map((c) => c.key);
        throw new ConflictError(`Not eligible yet: ${failing.join(', ')}`);
      }
      const [row] = await tx
        .insert(programmeEnrolments)
        .values({
          tenantId,
          provider: s.provider,
          termsVersion: s.termsVersion,
          termsUrl: s.termsUrl,
          capMinor: s.capMinor,
          currency: s.currency,
          acceptedAt: now,
          acceptedBy: by,
        })
        .returning();
      // What was agreed goes on the signed record, so neither side can
      // say later it was something else.
      await eventLog.append(tx, now, {
        tenantId,
        type: 'programme.enrolled',
        decisionId: null,
        payload: {
          enrolment_id: row!.id,
          provider: s.provider,
          terms_version: s.termsVersion,
          terms_url: s.termsUrl,
          cap_minor: s.capMinor,
          currency: s.currency,
          actor: by,
        },
      });
    });
    return this.status(tenantId);
  }

  // Leaves the programme. Claims already in stay as they are.
  async leave(tenantId: string, by: string) {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    await db.transaction(async (tx) => {
      const enrolment = await this.live(tx, tenantId);
      if (!enrolment) throw new ConflictError('This organisation has not joined');
      await tx
        .update(programmeEnrolments)
        .set({ status: 'left', leftAt: now, leftBy: by })
        .where(
          and(
            eq(programmeEnrolments.tenantId, tenantId),
            eq(programmeEnrolments.id, enrolment.id),
          ),
        );
      await eventLog.append(tx, now, {
        tenantId,
        type: 'programme.left',
        decisionId: null,
        payload: { enrolment_id: enrolment.id, actor: by },
      });
    });
    return this.status(tenantId);
  }

  // Reads the record against a claim. Each line is a fact, not a verdict.
  private async checksFor(
    db: Db,
    enrolment: Enrolment,
    incidentId: string,
    amountMinor: number,
    now: Date,
  ): Promise<ProgrammeCheck[]> {
    const tenantId = enrolment.tenantId;
    const items = await db
      .select()
      .from(incidentItems)
      .where(
        and(
          eq(incidentItems.tenantId, tenantId),
          eq(incidentItems.incidentId, incidentId),
        ),
      )
      .orderBy(asc(incidentItems.addedAt));
    const decisionIds = items.flatMap((i) => (i.decisionId ? [i.decisionId] : []));
    const lossIds = items.flatMap((i) => (i.lossId ? [i.lossId] : []));
    const [decided, lost, [certificate]] = await Promise.all([
      decisionIds.length
        ? db
            .select({ id: decisions.id, createdAt: decisions.createdAt })
            .from(decisions)
            .where(
              and(eq(decisions.tenantId, tenantId), inArray(decisions.id, decisionIds)),
            )
        : [],
      lossIds.length
        ? db
            .select()
            .from(losses)
            .where(and(eq(losses.tenantId, tenantId), inArray(losses.id, lossIds)))
        : [],
      db
        .select({ status: certificates.status })
        .from(certificates)
        .where(
          and(eq(certificates.tenantId, tenantId), isNull(certificates.withdrawnAt)),
        ),
    ]);
    const before = decided.filter(
      (d) => d.createdAt.getTime() < enrolment.acceptedAt.getTime(),
    );
    let recorded = 0;
    for (const l of lost) {
      if (l.currency === enrolment.currency) {
        recorded += Number(l.amountMinor) - Number(l.recoveredMinor);
      }
    }
    for (const i of items) {
      if (i.kind === 'cost' && i.currency === enrolment.currency) {
        recorded += Number(i.amountMinor ?? 0);
      }
    }
    const remaining = Math.max(
      0,
      Number(enrolment.capMinor) - (await this.used(db, enrolment, now)),
    );
    return [
      {
        key: 'on_the_record',
        ok: decided.length > 0,
        detail:
          decided.length > 0
            ? `${decided.length} decision${decided.length === 1 ? '' : 's'} in the incident ${decided.length === 1 ? 'is' : 'are'} on the signed record.`
            : 'The incident holds no decision. Nothing on the signed record ties it to an agent.',
      },
      {
        key: 'after_joining',
        ok: decided.length > 0 && before.length === 0,
        detail:
          before.length === 0
            ? 'Every decision in the incident was made after the terms were accepted.'
            : `${before.length} decision${before.length === 1 ? ' was' : 's were'} made before the terms were accepted.`,
      },
      {
        key: 'amount_recorded',
        ok: recorded >= amountMinor,
        detail: `The incident records ${recorded} in ${enrolment.currency} minor units of loss and cost. The claim is for ${amountMinor}.`,
      },
      {
        key: 'within_cap',
        ok: amountMinor <= remaining,
        detail: `${remaining} is left under this year's cap. The claim is for ${amountMinor}.`,
      },
      {
        key: 'certified_now',
        ok: certificate?.status === 'certified',
        detail:
          certificate?.status === 'certified'
            ? 'The certificate is in force today.'
            : 'The certificate is not in force today.',
      },
    ];
  }

  // Puts a claim in from an incident. A check that fails does not stop
  // it: the provider sees every line and decides.
  async claim(tenantId: string, input: OpenClaim, by: string) {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    const id = await db.transaction(async (tx) => {
      const enrolment = await this.live(tx, tenantId);
      if (!enrolment)
        throw new ConflictError('This organisation has not joined the programme');
      const [incident] = await tx
        .select({ id: incidents.id })
        .from(incidents)
        .where(
          and(eq(incidents.tenantId, tenantId), eq(incidents.id, input.incident_id)),
        );
      if (!incident) throw new NotFoundError('incident');
      const [dup] = await tx
        .select({ id: programmeClaims.id })
        .from(programmeClaims)
        .where(
          and(
            eq(programmeClaims.tenantId, tenantId),
            eq(programmeClaims.incidentId, input.incident_id),
            inArray(programmeClaims.status, ['submitted', 'approved', 'paid']),
          ),
        );
      if (dup) throw new ConflictError('A claim on this incident is already in');
      const checks = await this.checksFor(
        tx,
        enrolment,
        input.incident_id,
        input.amount_minor,
        now,
      );
      const [row] = await tx
        .insert(programmeClaims)
        .values({
          tenantId,
          enrolmentId: enrolment.id,
          incidentId: input.incident_id,
          amountMinor: input.amount_minor,
          currency: enrolment.currency,
          checks,
          submittedAt: now,
          submittedBy: by,
        })
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'programme.claim_submitted',
        decisionId: null,
        payload: {
          claim_id: row!.id,
          incident_id: input.incident_id,
          amount_minor: input.amount_minor,
          currency: enrolment.currency,
          checks: checks.map((c) => ({ key: c.key, ok: c.ok })),
          actor: by,
        },
      });
      return row!.id;
    });
    const [row] = await db
      .select()
      .from(programmeClaims)
      .where(and(eq(programmeClaims.tenantId, tenantId), eq(programmeClaims.id, id)));
    return claimView(row!);
  }

  async withdraw(tenantId: string, id: string, by: string) {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(programmeClaims)
        .where(and(eq(programmeClaims.tenantId, tenantId), eq(programmeClaims.id, id)));
      if (!row) throw new NotFoundError('claim');
      if (row.status !== 'submitted') {
        throw new ConflictError('Only a claim that is still waiting can be withdrawn');
      }
      await tx
        .update(programmeClaims)
        .set({ status: 'withdrawn' })
        .where(and(eq(programmeClaims.tenantId, tenantId), eq(programmeClaims.id, id)));
      await eventLog.append(tx, now, {
        tenantId,
        type: 'programme.claim_withdrawn',
        decisionId: null,
        payload: { claim_id: id, actor: by },
      });
    });
    return this.status(tenantId);
  }

  // ---- For the operator of a hosted Riskbound. ----

  // Every claim, newest first. Crosses tenants.
  async queue(limit = 200) {
    const rows = rowsOf<{
      id: string;
      tenant_id: string;
      organisation: string;
      incident_id: string;
      amount_minor: string;
      currency: string;
      status: Claim['status'];
      checks: ProgrammeCheck[];
      submitted_at: Date | string;
      decided_minor: string | null;
      decided_at: Date | string | null;
      reason: string | null;
      paid_at: Date | string | null;
      cap_minor: string;
    }>(
      await this.deps.db.execute(sql`select * from riskbound_programme_claims(${limit})`),
    );
    const iso = (v: Date | string | null) =>
      v === null ? null : new Date(v).toISOString();
    return {
      open: this.open,
      claims: rows.map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        organisation: r.organisation,
        incidentId: r.incident_id,
        amountMinor: Number(r.amount_minor),
        currency: r.currency,
        status: r.status,
        checks: r.checks,
        submittedAt: iso(r.submitted_at),
        decidedMinor: r.decided_minor === null ? null : Number(r.decided_minor),
        decidedAt: iso(r.decided_at),
        reason: r.reason,
        paidAt: iso(r.paid_at),
        capMinor: Number(r.cap_minor),
      })),
    };
  }

  // Records the provider's decision. An approval never goes past what is
  // left under the year's cap: that one rule is the server's own.
  async decide(tenantId: string, id: string, input: Decide) {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    return runWithTenant(tenantId, () =>
      db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(programmeClaims)
          .where(and(eq(programmeClaims.tenantId, tenantId), eq(programmeClaims.id, id)))
          .for('update');
        if (!row) throw new NotFoundError('claim');
        if (row.status !== 'submitted') {
          throw new ConflictError('This claim has already been decided or withdrawn');
        }
        let approved = 0;
        if (input.decision === 'approve') {
          approved = input.approved_minor!;
          if (approved > Number(row.amountMinor)) {
            throw new ConflictError('More than was claimed cannot be approved');
          }
          const [enrolment] = await tx
            .select()
            .from(programmeEnrolments)
            .where(
              and(
                eq(programmeEnrolments.tenantId, tenantId),
                eq(programmeEnrolments.id, row.enrolmentId),
              ),
            )
            .for('update');
          const remaining =
            Number(enrolment!.capMinor) - (await this.used(tx, enrolment!, now));
          if (approved > remaining) {
            throw new ConflictError(
              `Only ${Math.max(0, remaining)} is left under this year's cap of ${Number(enrolment!.capMinor)}`,
            );
          }
        }
        const [updated] = await tx
          .update(programmeClaims)
          .set({
            status: input.decision === 'approve' ? 'approved' : 'declined',
            decidedMinor: approved,
            decidedAt: now,
            decidedBy: input.actor,
            reason: input.reason,
          })
          .where(and(eq(programmeClaims.tenantId, tenantId), eq(programmeClaims.id, id)))
          .returning();
        // The reason is the provider's words and stays off the record.
        await eventLog.append(tx, now, {
          tenantId,
          type: 'programme.claim_decided',
          decisionId: null,
          payload: {
            claim_id: id,
            decision: input.decision,
            approved_minor: approved,
            currency: row.currency,
            actor: input.actor,
          },
        });
        return claimView(updated!);
      }),
    );
  }

  // Records that the provider paid an approved claim. No money moves here.
  async paid(tenantId: string, id: string, by: string) {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    return runWithTenant(tenantId, () =>
      db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(programmeClaims)
          .where(and(eq(programmeClaims.tenantId, tenantId), eq(programmeClaims.id, id)));
        if (!row) throw new NotFoundError('claim');
        if (row.status !== 'approved') {
          throw new ConflictError('Only an approved claim can be marked as paid');
        }
        const [updated] = await tx
          .update(programmeClaims)
          .set({ status: 'paid', paidAt: now })
          .where(and(eq(programmeClaims.tenantId, tenantId), eq(programmeClaims.id, id)))
          .returning();
        await eventLog.append(tx, now, {
          tenantId,
          type: 'programme.claim_paid',
          decisionId: null,
          payload: { claim_id: id, paid_minor: Number(row.decidedMinor ?? 0), actor: by },
        });
        return claimView(updated!);
      }),
    );
  }
}
