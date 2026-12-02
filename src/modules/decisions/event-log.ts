import { desc, eq } from 'drizzle-orm';
import { EvidenceUnavailableError } from '../../common/errors';
import { canonicalJson, sha256 } from '../../common/hash';
import { events, tenants, type EventType } from '../../db/schema';
import type { Db } from '../../db/types';
import type { EventSignature, EventSigner } from '../evidence/signer';
import { GENESIS_HASH } from '../evidence/verify';

// The evidence log. See docs/adr/0004 for the chain and 0007 for signing.

export { GENESIS_HASH };

export const EVENT_LOG = Symbol('EVENT_LOG');

export interface NewEvent {
  tenantId: string;
  type: EventType;
  decisionId: string | null;
  payload: Record<string, unknown>;
}

interface HashedFields extends NewEvent {
  seq: number;
  prevHash: string;
  createdAt: Date;
}

// Unchanged since ADR 0004. Signing adds columns next to the hash and never
// changes what is hashed, so old and new events check the same way.
export function hashEvent(e: HashedFields): string {
  return sha256(
    canonicalJson({
      tenant_id: e.tenantId,
      seq: e.seq,
      type: e.type,
      decision_id: e.decisionId,
      payload: e.payload,
      prev_hash: e.prevHash,
      created_at: e.createdAt.toISOString(),
    }),
  );
}

export class EventLog {
  // Without a signer, events are written unsigned. Config only allows that
  // outside production.
  constructor(private readonly signer: EventSigner | null) {}

  // Appends one event to the tenant's chain. Must run inside the transaction
  // that makes the change the event describes: the lock on the tenant row
  // makes sure two writers cannot take the same sequence number, and if
  // signing fails the whole transaction rolls back.
  async append(tx: Db, now: Date, event: NewEvent) {
    // NO KEY UPDATE, not UPDATE. Writers still take turns, but the lock does
    // not clash with the key-share lock Postgres takes on the tenant row when
    // the same transaction inserts a row that references it (a decision, an
    // approval). With UPDATE, two transactions each holding that key-share
    // lock and each asking to upgrade deadlocked under concurrent decisions.
    await tx
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.id, event.tenantId))
      .for('no key update');

    const [last] = await tx
      .select({ seq: events.seq, hash: events.hash })
      .from(events)
      .where(eq(events.tenantId, event.tenantId))
      .orderBy(desc(events.seq))
      .limit(1);

    const seq = (last?.seq ?? 0) + 1;
    const prevHash = last?.hash ?? GENESIS_HASH;
    // Postgres keeps microseconds and JavaScript keeps milliseconds. Both
    // agree at millisecond precision, which is what gets hashed.
    const createdAt = new Date(now.getTime());
    const hash = hashEvent({ ...event, seq, prevHash, createdAt });
    const signed = await this.sign(hash);

    const [row] = await tx
      .insert(events)
      .values({
        ...event,
        seq,
        prevHash,
        hash,
        createdAt,
        signature: signed?.signature ?? null,
        signingKeyId: signed?.keyId ?? null,
        signatureAlg: signed?.algorithm ?? null,
      })
      .returning();
    return row!;
  }

  // Fails closed: an event that should be signed and cannot be is not
  // written, and neither is the change it describes. See docs/adr/0007.
  private async sign(hash: string): Promise<EventSignature | null> {
    if (!this.signer) return null;
    try {
      return await this.signer.sign(Buffer.from(hash, 'hex'));
    } catch (err) {
      console.error('evidence signing failed', err);
      throw new EvidenceUnavailableError();
    }
  }
}
