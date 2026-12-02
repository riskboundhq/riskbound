import { randomBytes } from 'node:crypto';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { systemClock, type Clock } from '../../common/clock';
import { sha256 } from '../../common/hash';
import { apiKeys, type ApiKeyRole } from '../../db/schema';
import { rowsOf } from '../../db/rows';
import type { Db } from '../../db/types';
import { personLabel, type Person } from './dashboard-sso';

export const API_KEYS = Symbol('API_KEYS');

// Who is calling. The tenant always comes from the key, never from the
// request body. A person signed in to the dashboard with SSO carries a
// session token instead of a key: keyId is then the session id, the role is
// admin, and `person` says who it is (docs/adr/0016).
export interface Principal {
  tenantId: string;
  keyId: string;
  role: ApiKeyRole;
  // For a gateway key: the agents it may decide for, and no others. Read
  // from the database with the key, never from the request (ADR 0012).
  // Empty for other roles.
  agents: readonly string[];
  person?: Person;
}

// Who a change is recorded as: the signed-in person when there is one,
// otherwise the name the caller gave.
export function actorOf(principal: Principal, given: string): string {
  return principal.person ? personLabel(principal.person) : given;
}

// How often a key's last-used time is written. Finer would cost a write on
// every request for a hint nobody reads to the second.
const LAST_USED_EVERY_MS = 60_000;

export class ApiKeysService {
  // When this process last wrote each key's last-used time.
  private readonly lastWritten = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly clock: Clock = systemClock,
  ) {}

  // Returns the full key once. Only its hash is stored, so it cannot be
  // shown again. A gateway key made here is bound to no agent: use
  // GatewayKeysService to make one that can act.
  async create(tenantId: string, name: string, role: ApiKeyRole) {
    const key = `rb_${role}_${randomBytes(24).toString('base64url')}`;
    const [row] = await this.db
      .insert(apiKeys)
      .values({ tenantId, name, role, prefix: key.slice(0, 14), keyHash: sha256(key) })
      .returning({ id: apiKeys.id, prefix: apiKeys.prefix });
    return { id: row!.id, prefix: row!.prefix, key };
  }

  async verify(rawKey: string): Promise<Principal | null> {
    if (!rawKey.startsWith('rb_')) return null;
    // The tenant is not known until the key is found, so this one lookup
    // goes through a function that may look across tenants. It returns only
    // the matching live key and, for a gateway key, the agents it is bound
    // to (migration 0009, docs/adr/0015).
    const result = await this.db.execute(
      sql`select id, tenant_id, role, agents from riskbound_find_api_key(${sha256(rawKey)})`,
    );
    const [row] = rowsOf<{
      id: string;
      tenant_id: string;
      role: ApiKeyRole;
      agents: string[] | null;
    }>(result);
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      keyId: row.id,
      role: row.role,
      agents: row.role === 'gateway' ? (row.agents ?? []) : [],
    };
  }

  // Records that a key was just used, at most once a minute per key. Runs
  // after the guard binds the tenant, so row-level security applies. Only
  // last_used_at changes, so the row lock is NO KEY UPDATE, which does not
  // wait on decisions that reference the key.
  async markUsed(principal: Principal): Promise<void> {
    if (principal.person) return;
    const now = this.clock();
    const last = this.lastWritten.get(principal.keyId);
    if (last !== undefined && now.getTime() - last < LAST_USED_EVERY_MS) return;
    // Bounded: a process that has seen very many keys starts over.
    if (this.lastWritten.size > 10_000) this.lastWritten.clear();
    this.lastWritten.set(principal.keyId, now.getTime());
    await this.db
      .update(apiKeys)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(apiKeys.tenantId, principal.tenantId),
          eq(apiKeys.id, principal.keyId),
          or(
            isNull(apiKeys.lastUsedAt),
            lt(apiKeys.lastUsedAt, new Date(now.getTime() - LAST_USED_EVERY_MS)),
          ),
        ),
      );
  }

  async revoke(tenantId: string, keyId: string) {
    await this.db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKeys.tenantId, tenantId), eq(apiKeys.id, keyId)));
  }
}
