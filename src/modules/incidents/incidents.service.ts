import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Clock } from '../../common/clock';
import { ConflictError, NotFoundError } from '../../common/errors';
import { canonicalJson } from '../../common/hash';
import { decisions, events, incidentItems, incidents, losses } from '../../db/schema';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';
import type { EventSigner } from '../evidence/signer';
import { exposureKindsOf } from '../exposure/exposure';

export const INCIDENTS = Symbol('INCIDENTS');

export const INCIDENT_PACK_FORMAT = 'riskbound-incident-pack';
export const INCIDENT_PACK_VERSION = '1';
export const SIGNED_MESSAGE =
  'the 32 bytes of the SHA-256 of the canonical JSON of the file without its signature (keys sorted at every level)';
export const PACK_NOTE =
  "This file says what the signed record shows about the actions in one incident, and what the organisation wrote down about it. The losses, the costs and the notes are the organisation's own account, and nobody has audited them. Each event carries its own signature: check it against its hash to see it is as it was signed. That does not prove no other event exists; for that, check the full evidence export.";

// The most things one incident can hold, and the most incidents one
// organisation can have open. Bounds, not plan limits.
export const MAX_ITEMS = 500;
export const MAX_OPEN = 200;

export const COST_KINDS = [
  'response',
  'remediation',
  'compensation',
  'legal',
  'other',
] as const;

const actor = z.string().trim().min(1).max(120).optional();
const words = z.string().trim().min(1).max(4000);

export const openIncidentSchema = z.object({
  title: z.string().trim().min(3).max(200),
  summary: words.optional(),
  // Decisions to start it from, such as the one an alert was about.
  decision_ids: z.array(z.string().uuid()).max(50).optional(),
  actor,
});
export type OpenIncident = z.infer<typeof openIncidentSchema>;

export const addItemSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('decision'), decision_id: z.string().uuid(), actor }),
  z.object({ kind: z.literal('loss'), loss_id: z.string().uuid(), actor }),
  z.object({
    kind: z.literal('cost'),
    cost_kind: z.enum(COST_KINDS),
    amount_minor: z.number().int().min(0).max(1_000_000_000_000),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3,8}$/),
    text: words.optional(),
    actor,
  }),
  z.object({ kind: z.literal('note'), text: words, actor }),
]);
export type AddItem = z.infer<typeof addItemSchema>;

export const listIncidentsSchema = z.object({
  status: z.enum(['open', 'closed']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListIncidents = z.infer<typeof listIncidentsSchema>;

type Incident = typeof incidents.$inferSelect;
type Item = typeof incidentItems.$inferSelect;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

const head = (row: Incident) => ({
  id: row.id,
  title: row.title,
  summary: row.summary,
  status: row.status,
  openedAt: row.openedAt.toISOString(),
  openedBy: row.openedBy,
  closedAt: iso(row.closedAt),
  closedBy: row.closedBy,
});

// Incidents (docs/adr/0050). When an agent's action goes wrong, the
// decisions involved, the losses, what it cost to put right and what
// people wrote down are kept together, and can be handed to someone
// outside as one signed file.
//
// An incident is a person's account. Riskbound adds what its own record
// shows about each decision, and says which is which.
export class IncidentsService {
  constructor(
    private readonly deps: {
      db: Db;
      clock: Clock;
      eventLog: EventLog;
      // Null on a server with no signing key. A pack is then made unsigned,
      // and says so.
      signer: EventSigner | null;
    },
  ) {}

  private async find(db: Db, tenantId: string, id: string): Promise<Incident> {
    const [row] = await db
      .select()
      .from(incidents)
      .where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, id)));
    if (!row) throw new NotFoundError('incident');
    return row;
  }

  async list(tenantId: string, query: ListIncidents) {
    const rows = await this.deps.db
      .select()
      .from(incidents)
      .where(
        and(
          eq(incidents.tenantId, tenantId),
          query.status ? eq(incidents.status, query.status) : undefined,
        ),
      )
      .orderBy(desc(incidents.openedAt))
      .limit(query.limit);
    const counts = rows.length
      ? await this.deps.db
          .select({
            incidentId: incidentItems.incidentId,
            kind: incidentItems.kind,
            n: sql<number>`count(*)::int`,
          })
          .from(incidentItems)
          .where(
            and(
              eq(incidentItems.tenantId, tenantId),
              inArray(
                incidentItems.incidentId,
                rows.map((r) => r.id),
              ),
            ),
          )
          .groupBy(incidentItems.incidentId, incidentItems.kind)
      : [];
    const of = (id: string, kind: Item['kind']) =>
      counts.find((c) => c.incidentId === id && c.kind === kind)?.n ?? 0;
    return {
      incidents: rows.map((r) => ({
        ...head(r),
        decisions: of(r.id, 'decision'),
        losses: of(r.id, 'loss'),
        costs: of(r.id, 'cost'),
        notes: of(r.id, 'note'),
      })),
    };
  }

  // Opens an incident, with the decisions it starts from.
  async open(tenantId: string, input: OpenIncident, by: string) {
    const { db, eventLog, clock } = this.deps;
    const now = clock();
    const ids = [...new Set(input.decision_ids ?? [])];
    const id = await db.transaction(async (tx) => {
      const [open] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(incidents)
        .where(and(eq(incidents.tenantId, tenantId), eq(incidents.status, 'open')));
      if ((open?.n ?? 0) >= MAX_OPEN) {
        throw new ConflictError(
          `An organisation can have at most ${MAX_OPEN} incidents open. Close one first`,
        );
      }
      if (ids.length > 0) {
        const found = await tx
          .select({ id: decisions.id })
          .from(decisions)
          .where(and(eq(decisions.tenantId, tenantId), inArray(decisions.id, ids)));
        if (found.length !== ids.length) throw new NotFoundError('decision');
      }
      const [row] = await tx
        .insert(incidents)
        .values({
          tenantId,
          title: input.title,
          summary: input.summary ?? null,
          openedAt: now,
          openedBy: by,
          updatedAt: now,
        })
        .returning();
      if (ids.length > 0) {
        await tx.insert(incidentItems).values(
          ids.map((decisionId) => ({
            tenantId,
            incidentId: row!.id,
            kind: 'decision' as const,
            decisionId,
            addedAt: now,
            addedBy: by,
          })),
        );
      }
      // The title and the summary are a person's words and stay out of the
      // signed record, as a loss's note does.
      await eventLog.append(tx, now, {
        tenantId,
        type: 'incident.opened',
        decisionId: null,
        payload: { incident_id: row!.id, decision_ids: ids, actor: by },
      });
      return row!.id;
    });
    return this.get(tenantId, id);
  }

  // Adds a decision, a recorded loss, a cost or a note.
  async add(tenantId: string, id: string, input: AddItem, by: string) {
    const { db, eventLog, clock } = this.deps;
    const now = clock();
    await db.transaction(async (tx) => {
      const incident = await this.find(tx, tenantId, id);
      if (incident.status !== 'open') {
        throw new ConflictError('This incident is closed. Reopen it to add to it');
      }
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(incidentItems)
        .where(
          and(eq(incidentItems.tenantId, tenantId), eq(incidentItems.incidentId, id)),
        );
      if ((count?.n ?? 0) >= MAX_ITEMS) {
        throw new ConflictError(`An incident can hold at most ${MAX_ITEMS} things`);
      }
      const base = { tenantId, incidentId: id, addedAt: now, addedBy: by };
      if (input.kind === 'decision') {
        const [d] = await tx
          .select({ id: decisions.id })
          .from(decisions)
          .where(
            and(eq(decisions.tenantId, tenantId), eq(decisions.id, input.decision_id)),
          );
        if (!d) throw new NotFoundError('decision');
        const [dup] = await tx
          .select({ id: incidentItems.id })
          .from(incidentItems)
          .where(
            and(
              eq(incidentItems.tenantId, tenantId),
              eq(incidentItems.incidentId, id),
              eq(incidentItems.decisionId, input.decision_id),
            ),
          );
        if (dup) throw new ConflictError('This decision is already in the incident');
        await tx
          .insert(incidentItems)
          .values({ ...base, kind: 'decision', decisionId: input.decision_id });
      } else if (input.kind === 'loss') {
        const [l] = await tx
          .select({ id: losses.id })
          .from(losses)
          .where(and(eq(losses.tenantId, tenantId), eq(losses.id, input.loss_id)));
        if (!l) throw new NotFoundError('loss');
        const [dup] = await tx
          .select({ id: incidentItems.id })
          .from(incidentItems)
          .where(
            and(
              eq(incidentItems.tenantId, tenantId),
              eq(incidentItems.incidentId, id),
              eq(incidentItems.lossId, input.loss_id),
            ),
          );
        if (dup) throw new ConflictError('This loss is already in the incident');
        await tx
          .insert(incidentItems)
          .values({ ...base, kind: 'loss', lossId: input.loss_id });
      } else if (input.kind === 'cost') {
        await tx.insert(incidentItems).values({
          ...base,
          kind: 'cost',
          costKind: input.cost_kind,
          amountMinor: input.amount_minor,
          currency: input.currency,
          text: input.text ?? null,
        });
      } else {
        await tx
          .insert(incidentItems)
          .values({ ...base, kind: 'note', text: input.text });
      }
      await tx
        .update(incidents)
        .set({ updatedAt: now })
        .where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, id)));
      // What was added, by kind and id. Never a person's words, and never
      // an amount: those are the organisation's own.
      await eventLog.append(tx, now, {
        tenantId,
        type: 'incident.item_added',
        decisionId: input.kind === 'decision' ? input.decision_id : null,
        payload: {
          incident_id: id,
          kind: input.kind,
          ...(input.kind === 'decision' ? { decision_id: input.decision_id } : {}),
          ...(input.kind === 'loss' ? { loss_id: input.loss_id } : {}),
          ...(input.kind === 'cost' ? { cost_kind: input.cost_kind } : {}),
          actor: by,
        },
      });
    });
    return this.get(tenantId, id);
  }

  async setStatus(tenantId: string, id: string, status: 'open' | 'closed', by: string) {
    const { db, eventLog, clock } = this.deps;
    const now = clock();
    await db.transaction(async (tx) => {
      const incident = await this.find(tx, tenantId, id);
      if (incident.status === status) return;
      await tx
        .update(incidents)
        .set(
          status === 'closed'
            ? { status, closedAt: now, closedBy: by, updatedAt: now }
            : { status, closedAt: null, closedBy: null, updatedAt: now },
        )
        .where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, id)));
      await eventLog.append(tx, now, {
        tenantId,
        type: status === 'closed' ? 'incident.closed' : 'incident.reopened',
        decisionId: null,
        payload: { incident_id: id, actor: by },
      });
    });
    return this.get(tenantId, id);
  }

  // The incident with everything in it, in the order it was added, and
  // what it adds up to.
  async get(tenantId: string, id: string) {
    const { db } = this.deps;
    const incident = await this.find(db, tenantId, id);
    const items = await db
      .select()
      .from(incidentItems)
      .where(and(eq(incidentItems.tenantId, tenantId), eq(incidentItems.incidentId, id)))
      .orderBy(asc(incidentItems.addedAt), asc(incidentItems.id));
    const decisionIds = items.flatMap((i) => (i.decisionId ? [i.decisionId] : []));
    const lossIds = items.flatMap((i) => (i.lossId ? [i.lossId] : []));
    const [decided, lost] = await Promise.all([
      decisionIds.length
        ? db
            .select()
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
    ]);

    const timeline = items.map((i) => {
      const base = {
        id: i.id,
        kind: i.kind,
        addedAt: i.addedAt.toISOString(),
        addedBy: i.addedBy,
      };
      if (i.kind === 'decision') {
        const d = decided.find((x) => x.id === i.decisionId);
        return {
          ...base,
          decision: d
            ? {
                id: d.id,
                agent: d.agentKey,
                tool: d.tool,
                outcome: d.outcome,
                status: d.status,
                reasons: d.reasons,
                amountMinor: d.amountMinor,
                currency: d.currency,
                exposure: exposureKindsOf(d.exposure),
                createdAt: d.createdAt.toISOString(),
              }
            : null,
        };
      }
      if (i.kind === 'loss') {
        const l = lost.find((x) => x.id === i.lossId);
        return {
          ...base,
          loss: l
            ? {
                id: l.id,
                kind: l.kind,
                agent: l.agentKey,
                amountMinor: Number(l.amountMinor),
                recoveredMinor: Number(l.recoveredMinor),
                currency: l.currency,
                status: l.status,
              }
            : null,
        };
      }
      if (i.kind === 'cost') {
        return {
          ...base,
          cost: {
            kind: i.costKind,
            amountMinor: Number(i.amountMinor ?? 0),
            currency: i.currency,
            text: i.text,
          },
        };
      }
      return { ...base, text: i.text };
    });

    // Totals by currency. Nothing is converted.
    const totals = new Map<
      string,
      { lostMinor: number; recoveredMinor: number; costMinor: number }
    >();
    const of = (currency: string) => {
      const have = totals.get(currency) ?? {
        lostMinor: 0,
        recoveredMinor: 0,
        costMinor: 0,
      };
      totals.set(currency, have);
      return have;
    };
    for (const l of lost) {
      of(l.currency).lostMinor += Number(l.amountMinor);
      of(l.currency).recoveredMinor += Number(l.recoveredMinor);
    }
    for (const i of items) {
      if (i.kind === 'cost' && i.currency)
        of(i.currency).costMinor += Number(i.amountMinor ?? 0);
    }

    return {
      ...head(incident),
      timeline,
      totals: [...totals.entries()].map(([currency, t]) => ({ currency, ...t })),
    };
  }

  // One file about the incident, for a lawyer, an insurer or a customer:
  // what the organisation wrote down, and every signed event about each
  // decision in it. Signed whole when this server signs.
  async pack(tenantId: string, id: string) {
    const { db, signer, clock } = this.deps;
    const incident = await this.get(tenantId, id);
    const decisionIds = incident.timeline.flatMap((t) =>
      'decision' in t && t.decision ? [t.decision.id] : [],
    );
    const rows = decisionIds.length
      ? await db
          .select()
          .from(events)
          .where(
            and(eq(events.tenantId, tenantId), inArray(events.decisionId, decisionIds)),
          )
          .orderBy(asc(events.seq))
      : [];
    const body = {
      format: INCIDENT_PACK_FORMAT,
      version: INCIDENT_PACK_VERSION,
      generated_at: clock().toISOString(),
      note: PACK_NOTE,
      incident,
      // The signed record about the decisions in the incident.
      events: rows.map((e) => ({
        seq: e.seq,
        type: e.type,
        decision_id: e.decisionId,
        payload: e.payload,
        prev_hash: e.prevHash,
        hash: e.hash,
        created_at: e.createdAt.toISOString(),
        signature: e.signature,
        signing_key_id: e.signingKeyId,
        signature_alg: e.signatureAlg,
      })),
    };
    if (!signer) return { ...body, signature: null };
    const digest = createHash('sha256').update(canonicalJson(body), 'utf8').digest();
    const [signed, key] = await Promise.all([signer.sign(digest), signer.publicKey()]);
    return {
      ...body,
      signature: {
        signedMessage: SIGNED_MESSAGE,
        digestSha256: digest.toString('hex'),
        algorithm: signed.algorithm,
        keyId: signed.keyId,
        signature: signed.signature,
        publicKeyPem: key.publicKeyPem,
      },
    };
  }
}
