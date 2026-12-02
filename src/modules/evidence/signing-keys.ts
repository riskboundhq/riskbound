import { createPublicKey } from 'node:crypto';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { signingKeys } from '../../db/schema';
import type { Db } from '../../db/types';
import type { SigningPublicKey } from './signer';
import type { KnownSigningKey } from './verify';

export const SIGNING_KEYS = Symbol('SIGNING_KEYS');

// Serializes registration. Servers starting at the same moment each retire
// the others' keys, and without one lock their updates deadlock.
const REGISTER_LOCK = 7_310_200_701;

// Keeps every public key that has signed evidence, so a key rotation does
// not leave older events unverifiable. Public keys only. See docs/adr/0007.
export class SigningKeyStore {
  constructor(private readonly db: Db) {}

  // Records the key this server signs with, and marks every other key as
  // retired. Called at startup, before the first signature. A key id that is
  // already known with a different public key stops the process: the
  // evidence would no longer say which key signed it.
  async register(key: SigningPublicKey, now: Date): Promise<void> {
    const pem = normalizePem(key.publicKeyPem);
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${REGISTER_LOCK})`);
      await tx
        .insert(signingKeys)
        .values({
          keyId: key.keyId,
          algorithm: key.algorithm,
          publicKeyPem: pem,
          firstUsedAt: now,
        })
        .onConflictDoNothing({ target: signingKeys.keyId });

      const [row] = await tx
        .select()
        .from(signingKeys)
        .where(eq(signingKeys.keyId, key.keyId));
      if (!row || row.algorithm !== key.algorithm || row.publicKeyPem !== pem) {
        throw new Error(
          `Signing key ${key.keyId} is already registered with a different public key`,
        );
      }

      // A key in use is not retired, even if an older server retired it.
      await tx
        .update(signingKeys)
        .set({ retiredAt: null })
        .where(eq(signingKeys.keyId, key.keyId));
      await tx
        .update(signingKeys)
        .set({ retiredAt: now })
        .where(and(ne(signingKeys.keyId, key.keyId), isNull(signingKeys.retiredAt)));
    });
  }

  // The public keys for these key ids, each with the period it was in use.
  // Ids with no key are left out, and the checker reports their events as
  // `unknown_key`.
  async find(keyIds: string[]): Promise<KnownSigningKey[]> {
    if (keyIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(signingKeys)
      .where(inArray(signingKeys.keyId, keyIds))
      .orderBy(signingKeys.firstUsedAt, signingKeys.keyId);
    return rows.map((r) => ({
      keyId: r.keyId,
      algorithm: r.algorithm,
      publicKeyPem: r.publicKeyPem,
      firstUsedAt: r.firstUsedAt.toISOString(),
      retiredAt: r.retiredAt?.toISOString() ?? null,
    }));
  }
}

// One PEM form for one key, so the same key always compares equal.
function normalizePem(pem: string): string {
  return createPublicKey(pem).export({ type: 'spki', format: 'pem' }).toString();
}
