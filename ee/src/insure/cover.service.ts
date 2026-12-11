import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../../src/common/clock';
import {
  ConflictError,
  InvalidInputError,
  NotFoundError,
} from '../../../src/common/errors';
import { canonicalJson, sha256 } from '../../../src/common/hash';
import { rowsOf } from '../../../src/db/rows';
import { agents, type DecisionStatus } from '../../../src/db/schema';
import type { Db } from '../../../src/db/types';
import type { EventLog } from '../../../src/modules/decisions/event-log';
import type { EventSigner } from '../../../src/modules/evidence/signer';
import { insureClaims, insureCovers, type CoverStatus } from '../db/schema';
import { signPack, type SignedPack } from './pack';

export const COVER = Symbol('COVER');

// Actions that ran: allowed with no person, or approved by one.
export const RAN: DecisionStatus[] = ['allowed', 'approved', 'executed', 'failed'];

export const STATEMENT_FORMAT = 'riskbound-cover-statement';
export const STATEMENT_VERSION = '1';

// Said wherever a cover or a claim is shown or exported.
export const COVER_DISCLAIMER =
  'Riskbound does not give this guarantee, does not carry risk and does not sell insurance. These are the terms a person recorded as agreed with the named provider. Riskbound has not checked that the provider exists, is licensed or agreed to them. The fee is worked out from the terms and the record. It is not an invoice.';

const minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const actor = z.string().trim().min(1).max(120).optional();
// A name or a number a person typed. It goes on the signed record, so it
// is kept short and to one line.
const label = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\r\n\t]+$/, 'one line only');

const termsShape = {
  name: label,
  provider: label,
  provider_reference: label.optional(),
  agent: z.string().min(1).max(120),
  tool: z.string().min(1).max(120),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3,8}$/),
  per_action_limit_minor: minor.min(1),
  term_limit_minor: minor.min(1),
  excess_minor: minor.default(0),
  fee_bps: z.number().int().min(0).max(10_000),
  requires_proven_agent: z.boolean().default(false),
  requires_gateway: z.boolean().default(false),
  claim_days: z.number().int().min(1).max(730).default(90),
  starts_at: z.string().datetime(),
  ends_at: z.string().datetime(),
};

export const createCoverSchema = z.object({ ...termsShape, actor });
export type CreateCover = z.infer<typeof createCoverSchema>;

export const activateCoverSchema = z.object({
  // The provider's own number for what was agreed. Needed to bring a cover
  // into force, so the record says what the person relied on.
  provider_reference: label.optional(),
  actor,
});
export type ActivateCover = z.infer<typeof activateCoverSchema>;

export const actorSchema = z.object({ actor });

export interface CoverView {
  id: string;
  name: string;
  provider: string;
  providerReference: string | null;
  agent: string;
  tool: string;
  currency: string;
  perActionLimitMinor: number;
  termLimitMinor: number;
  excessMinor: number;
  feeBps: number;
  requiresProvenAgent: boolean;
  requiresGateway: boolean;
  claimDays: number;
  startsAt: string;
  endsAt: string;
  status: CoverStatus;
  // When it is in force: from the later of the start and the moment it was
  // brought into force, to the earlier of the end and the moment it was
  // ended. Null for a draft.
  inForce: { from: string; to: string } | null;
  termsDigest: string | null;
  createdAt: string;
  createdBy: string;
  activatedAt: string | null;
  activatedBy: string | null;
  endedAt: string | null;
  endedBy: string | null;
  // What claims have taken from the term limit, and what is left.
  usedMinor: number;
  leftMinor: number;
}

type CoverRow = typeof insureCovers.$inferSelect;

// The period a cover is in force. A cover never reaches back before the
// moment a person brought it into force.
export function inForce(row: CoverRow): { from: Date; to: Date } | null {
  if (row.status === 'draft' || !row.activatedAt) return null;
  const from = new Date(Math.max(row.startsAt.getTime(), row.activatedAt.getTime()));
  const to = new Date(
    Math.min(row.endsAt.getTime(), row.endedAt?.getTime() ?? row.endsAt.getTime()),
  );
  return { from, to };
}

// The terms as they are hashed and written to the record.
export function termsOf(row: CoverRow) {
  return {
    name: row.name,
    provider: row.provider,
    provider_reference: row.providerReference,
    agent: row.agentKey,
    tool: row.tool,
    currency: row.currency,
    per_action_limit_minor: row.perActionLimitMinor,
    term_limit_minor: row.termLimitMinor,
    excess_minor: row.excessMinor,
    fee_bps: row.feeBps,
    requires_proven_agent: row.requiresProvenAgent,
    requires_gateway: row.requiresGateway,
    claim_days: row.claimDays,
    starts_at: row.startsAt.toISOString(),
    ends_at: row.endsAt.toISOString(),
  };
}

export const feeOf = (guaranteedMinor: number, feeBps: number) =>
  Math.round((guaranteedMinor * feeBps) / 10_000);

export interface StatementMonth {
  // The first day of the month, UTC.
  month: string;
  actions: number;
  moved_minor: number;
  // Each action counts up to the per-action limit.
  guaranteed_minor: number;
  fee_minor: number;
}

export interface CoverStatement {
  format: typeof STATEMENT_FORMAT;
  version: typeof STATEMENT_VERSION;
  generated_at: string;
  tenant_id: string;
  disclaimer: string;
  cover: ReturnType<typeof termsOf> & {
    id: string;
    status: CoverStatus;
    terms_digest: string | null;
    in_force: { from: string; to: string } | null;
  };
  // What is counted: actions of this agent and tool, in this currency, that
  // ran while the cover was in force and met its conditions.
  counted: string;
  months: StatementMonth[];
  totals: Omit<StatementMonth, 'month'>;
  claims: {
    open: number;
    submitted: number;
    accepted: number;
    declined: number;
    paid: number;
    withdrawn: number;
    agreed_minor: number;
    paid_minor: number;
    term_limit_used_minor: number;
    term_limit_left_minor: number;
  };
}

// Cover (docs/adr/0044): the terms of one guarantee on one action of one
// agent, and what the record says was guaranteed under them.
//
// A draft can be thrown away by leaving it. Once in force, the terms do
// not change: a cover is ended and another is written. Coming into force
// and ending are events; the terms go on the record whole, with their hash.
export class CoverService {
  constructor(
    private readonly deps: {
      db: Db;
      clock: Clock;
      eventLog: EventLog;
      signer: EventSigner | null;
    },
  ) {}

  async create(tenantId: string, input: CreateCover, by: string): Promise<CoverView> {
    const { db, clock } = this.deps;
    const now = clock();
    const startsAt = new Date(input.starts_at);
    const endsAt = new Date(input.ends_at);
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new InvalidInputError('ends_at must be after starts_at');
    }
    if (input.term_limit_minor < input.per_action_limit_minor) {
      throw new InvalidInputError(
        'term_limit_minor cannot be less than per_action_limit_minor',
      );
    }
    const [known] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.key, input.agent)));
    if (!known) throw new NotFoundError('agent');
    const [row] = await db
      .insert(insureCovers)
      .values({
        tenantId,
        name: input.name,
        provider: input.provider,
        providerReference: input.provider_reference ?? null,
        agentKey: input.agent,
        tool: input.tool,
        currency: input.currency,
        perActionLimitMinor: input.per_action_limit_minor,
        termLimitMinor: input.term_limit_minor,
        excessMinor: input.excess_minor,
        feeBps: input.fee_bps,
        requiresProvenAgent: input.requires_proven_agent,
        requiresGateway: input.requires_gateway,
        claimDays: input.claim_days,
        startsAt,
        endsAt,
        createdAt: now,
        createdBy: by,
        updatedAt: now,
      })
      .returning();
    return this.view(tenantId, row!);
  }

  // Brings a draft into force. A person says the provider agreed to it, and
  // gives the provider's number for it. No two covers may be in force for
  // the same action at the same time, or a claim would have two homes.
  async activate(
    tenantId: string,
    id: string,
    input: ActivateCover,
    by: string,
  ): Promise<CoverView> {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    const row = await db.transaction(async (tx) => {
      const [cover] = await tx
        .select()
        .from(insureCovers)
        .where(and(eq(insureCovers.tenantId, tenantId), eq(insureCovers.id, id)))
        .for('update');
      if (!cover) throw new NotFoundError('cover');
      if (cover.status !== 'draft') {
        throw new ConflictError(`This cover is already ${cover.status}`);
      }
      const reference = input.provider_reference ?? cover.providerReference;
      if (!reference) {
        throw new InvalidInputError(
          "Give provider_reference: the provider's own number for these terms",
        );
      }
      if (cover.endsAt.getTime() <= now.getTime()) {
        throw new ConflictError('These terms have already ended');
      }
      const from = Math.max(cover.startsAt.getTime(), now.getTime());
      const others = await tx
        .select()
        .from(insureCovers)
        .where(
          and(
            eq(insureCovers.tenantId, tenantId),
            eq(insureCovers.agentKey, cover.agentKey),
            eq(insureCovers.tool, cover.tool),
            eq(insureCovers.currency, cover.currency),
            inArray(insureCovers.status, ['active', 'ended']),
          ),
        );
      const clash = others.find((o) => {
        const p = inForce(o);
        return p && p.from.getTime() < cover.endsAt.getTime() && p.to.getTime() > from;
      });
      if (clash) {
        throw new ConflictError(
          `"${clash.name}" is in force for the same action in that period. End it first, or change the dates`,
        );
      }
      const [next] = await tx
        .update(insureCovers)
        .set({
          status: 'active',
          providerReference: reference,
          activatedAt: now,
          activatedBy: by,
          updatedAt: now,
        })
        .where(and(eq(insureCovers.tenantId, tenantId), eq(insureCovers.id, id)))
        .returning();
      const terms = termsOf(next!);
      const digest = sha256(canonicalJson(terms));
      const [stamped] = await tx
        .update(insureCovers)
        .set({ termsDigest: digest })
        .where(and(eq(insureCovers.tenantId, tenantId), eq(insureCovers.id, id)))
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'cover.activated',
        decisionId: null,
        payload: { cover_id: id, terms, terms_digest: digest, actor: by },
      });
      return stamped!;
    });
    return this.view(tenantId, row);
  }

  // Ends a cover from now. Actions that ran while it was in force can still
  // be claimed for, inside its claim period.
  async end(tenantId: string, id: string, by: string): Promise<CoverView> {
    const { db, clock, eventLog } = this.deps;
    const now = clock();
    const row = await db.transaction(async (tx) => {
      const [cover] = await tx
        .select()
        .from(insureCovers)
        .where(and(eq(insureCovers.tenantId, tenantId), eq(insureCovers.id, id)))
        .for('update');
      if (!cover) throw new NotFoundError('cover');
      if (cover.status !== 'active') {
        throw new ConflictError(
          cover.status === 'draft'
            ? 'This cover never came into force'
            : 'This cover has already ended',
        );
      }
      const [next] = await tx
        .update(insureCovers)
        .set({ status: 'ended', endedAt: now, endedBy: by, updatedAt: now })
        .where(and(eq(insureCovers.tenantId, tenantId), eq(insureCovers.id, id)))
        .returning();
      await eventLog.append(tx, now, {
        tenantId,
        type: 'cover.ended',
        decisionId: null,
        payload: {
          cover_id: id,
          terms_digest: cover.termsDigest,
          ended_at: now.toISOString(),
          actor: by,
        },
      });
      return next!;
    });
    return this.view(tenantId, row);
  }

  async list(tenantId: string): Promise<{ covers: CoverView[]; disclaimer: string }> {
    const rows = await this.deps.db
      .select()
      .from(insureCovers)
      .where(eq(insureCovers.tenantId, tenantId))
      .orderBy(desc(insureCovers.createdAt));
    const used = await this.usedByCover(tenantId);
    return {
      covers: rows.map((r) => toView(r, used.get(r.id) ?? 0)),
      disclaimer: COVER_DISCLAIMER,
    };
  }

  async get(tenantId: string, id: string): Promise<CoverView> {
    return this.view(tenantId, await this.row(tenantId, id));
  }

  async row(tenantId: string, id: string): Promise<CoverRow> {
    const [row] = await this.deps.db
      .select()
      .from(insureCovers)
      .where(and(eq(insureCovers.tenantId, tenantId), eq(insureCovers.id, id)));
    if (!row) throw new NotFoundError('cover');
    return row;
  }

  // What claims have taken from each cover's term limit: what was agreed
  // for a claim the provider accepted, and what is asked for one still with
  // them.
  async usedByCover(
    tenantId: string,
    exceptClaimId?: string,
    // The transaction to read in, when the caller holds one.
    db: Db = this.deps.db,
  ): Promise<Map<string, number>> {
    const rows = await db
      .select({
        id: insureClaims.id,
        coverId: insureClaims.coverId,
        status: insureClaims.status,
        claimedMinor: insureClaims.claimedMinor,
        agreedMinor: insureClaims.agreedMinor,
      })
      .from(insureClaims)
      .where(
        and(
          eq(insureClaims.tenantId, tenantId),
          inArray(insureClaims.status, ['submitted', 'accepted', 'paid']),
        ),
      );
    const out = new Map<string, number>();
    for (const r of rows) {
      if (r.id === exceptClaimId) continue;
      const taken = r.status === 'submitted' ? r.claimedMinor : (r.agreedMinor ?? 0);
      out.set(r.coverId, (out.get(r.coverId) ?? 0) + taken);
    }
    return out;
  }

  // What the record says was guaranteed under a cover, month by month, and
  // the fee the terms put on it. Signed, so it can be handed over.
  async statement(tenantId: string, id: string): Promise<SignedPack<CoverStatement>> {
    const { db, clock, signer } = this.deps;
    const cover = await this.row(tenantId, id);
    const period = inForce(cover);
    const now = clock();
    const months: StatementMonth[] = [];
    if (period) {
      const until = new Date(Math.min(period.to.getTime(), now.getTime()));
      const rows = rowsOf<{
        month: string;
        actions: number;
        moved: string;
        guaranteed: string;
      }>(
        await db.execute(sql`
          select to_char(date_trunc('month', d.created_at at time zone 'UTC'), 'YYYY-MM-DD') as month,
                 count(*)::int as actions,
                 coalesce(sum(d.amount_minor), 0) as moved,
                 coalesce(sum(least(d.amount_minor, ${cover.perActionLimitMinor})), 0) as guaranteed
          from decisions d
          where d.tenant_id = ${tenantId}
            and d.agent_key = ${cover.agentKey}
            and d.tool = ${cover.tool}
            and d.currency = ${cover.currency}
            and d.amount_minor is not null
            and d.status in ('allowed', 'approved', 'executed', 'failed')
            and d.created_at >= ${period.from.toISOString()}::timestamptz
            and d.created_at < ${until.toISOString()}::timestamptz
            and (${!cover.requiresGateway} or d.via = 'gateway')
            and (${!cover.requiresProvenAgent} or exists (
              select 1 from events e
              where e.tenant_id = d.tenant_id and e.decision_id = d.id
                and e.type = 'decision.made'
                and e.payload->>'key_bound' = 'true'))
          group by 1 order by 1`),
      );
      for (const r of rows) {
        const guaranteed = Number(r.guaranteed);
        months.push({
          month: r.month,
          actions: r.actions,
          moved_minor: Number(r.moved),
          guaranteed_minor: guaranteed,
          fee_minor: feeOf(guaranteed, cover.feeBps),
        });
      }
    }
    const totals = months.reduce(
      (t, m) => ({
        actions: t.actions + m.actions,
        moved_minor: t.moved_minor + m.moved_minor,
        guaranteed_minor: t.guaranteed_minor + m.guaranteed_minor,
        fee_minor: t.fee_minor + m.fee_minor,
      }),
      { actions: 0, moved_minor: 0, guaranteed_minor: 0, fee_minor: 0 },
    );
    const claimRows = await db
      .select({
        status: insureClaims.status,
        agreedMinor: insureClaims.agreedMinor,
        paidMinor: insureClaims.paidMinor,
      })
      .from(insureClaims)
      .where(and(eq(insureClaims.tenantId, tenantId), eq(insureClaims.coverId, id)));
    const count = (s: string) => claimRows.filter((c) => c.status === s).length;
    const used = (await this.usedByCover(tenantId)).get(id) ?? 0;
    const conditions = [
      cover.requiresProvenAgent ? "the agent's name was proven by its key" : null,
      cover.requiresGateway ? 'the action came through the gateway' : null,
    ].filter(Boolean);
    const statement: CoverStatement = {
      format: STATEMENT_FORMAT,
      version: STATEMENT_VERSION,
      generated_at: now.toISOString(),
      tenant_id: tenantId,
      disclaimer: COVER_DISCLAIMER,
      cover: {
        id: cover.id,
        status: cover.status,
        ...termsOf(cover),
        terms_digest: cover.termsDigest,
        in_force: period
          ? { from: period.from.toISOString(), to: period.to.toISOString() }
          : null,
      },
      counted:
        'Actions of this agent and tool, in this currency, that Riskbound cleared and that ran while the cover was in force' +
        (conditions.length > 0 ? `, where ${conditions.join(' and ')}` : '') +
        '. Each counts up to the per-action limit. An action that named no amount is not counted.',
      months,
      totals,
      claims: {
        open: count('open'),
        submitted: count('submitted'),
        accepted: count('accepted'),
        declined: count('declined'),
        paid: count('paid'),
        withdrawn: count('withdrawn'),
        agreed_minor: claimRows.reduce(
          (n, c) =>
            n +
            (c.status === 'accepted' || c.status === 'paid' ? (c.agreedMinor ?? 0) : 0),
          0,
        ),
        paid_minor: claimRows.reduce((n, c) => n + (c.paidMinor ?? 0), 0),
        term_limit_used_minor: used,
        term_limit_left_minor: Math.max(0, cover.termLimitMinor - used),
      },
    };
    return signPack(statement, signer);
  }

  private async view(tenantId: string, row: CoverRow): Promise<CoverView> {
    const used = (await this.usedByCover(tenantId)).get(row.id) ?? 0;
    return toView(row, used);
  }
}

function toView(row: CoverRow, usedMinor: number): CoverView {
  const period = inForce(row);
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    providerReference: row.providerReference,
    agent: row.agentKey,
    tool: row.tool,
    currency: row.currency,
    perActionLimitMinor: row.perActionLimitMinor,
    termLimitMinor: row.termLimitMinor,
    excessMinor: row.excessMinor,
    feeBps: row.feeBps,
    requiresProvenAgent: row.requiresProvenAgent,
    requiresGateway: row.requiresGateway,
    claimDays: row.claimDays,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    status: row.status,
    inForce: period
      ? { from: period.from.toISOString(), to: period.to.toISOString() }
      : null,
    termsDigest: row.termsDigest,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    activatedAt: row.activatedAt?.toISOString() ?? null,
    activatedBy: row.activatedBy,
    endedAt: row.endedAt?.toISOString() ?? null,
    endedBy: row.endedBy,
    usedMinor,
    leftMinor: Math.max(0, row.termLimitMinor - usedMinor),
  };
}
