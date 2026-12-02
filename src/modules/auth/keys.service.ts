import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { ConflictError, NotFoundError } from '../../common/errors';
import { sha256 } from '../../common/hash';
import { apiKeys, gatewayKeyAgents, type ApiKeyRole } from '../../db/schema';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';
import { SsoRequiredError } from './dashboard-sso';
import type { Principal } from './api-keys.service';

export const KEYS = Symbol('KEYS');

// The roles this service makes. A gateway key needs its agents, so
// GatewayKeysService makes those (ADR 0012).
export type PlainKeyRole = Extract<ApiKeyRole, 'agent' | 'admin'>;

export interface KeyView {
  id: string;
  name: string;
  role: ApiKeyRole;
  prefix: string;
  // For a gateway key, the agents it may act for. Empty for other roles.
  agents: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

// Whether a tenant requires SSO. The DashboardSso port answers it in the
// app: always no in Community, the tenant's SSO settings in Enterprise.
export interface SsoRule {
  requiresSso(tenantId: string): Promise<boolean>;
}

// Agent and admin keys made, listed and revoked by an admin through the API
// (docs/adr/0017). The full key is returned once and only its hash is kept,
// as for every key. Making and revoking a key are events, because a key
// decides who can act and who can change the rules.
export class KeysService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly eventLog: EventLog,
    private readonly sso: SsoRule,
  ) {}

  // When a tenant requires SSO, only a person signed in with SSO can make
  // keys. An admin key cannot make more keys, so a leaked key cannot copy
  // itself. Revoking stays open to keys: it only takes access away.
  async assertMayMakeKeys(principal: Principal): Promise<void> {
    if (principal.person) return;
    if (await this.sso.requiresSso(principal.tenantId)) {
      throw new SsoRequiredError(
        'This organisation requires SSO. Only a person signed in with SSO can make keys',
      );
    }
  }

  async create(
    principal: Principal,
    input: { name: string; role: PlainKeyRole },
    actor: string,
  ) {
    await this.assertMayMakeKeys(principal);
    const tenantId = principal.tenantId;
    const now = this.clock();
    const key = `rb_${input.role}_${randomBytes(24).toString('base64url')}`;

    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(apiKeys)
        .values({
          tenantId,
          name: input.name,
          role: input.role,
          prefix: key.slice(0, 14),
          keyHash: sha256(key),
          createdAt: now,
        })
        .returning({ id: apiKeys.id, prefix: apiKeys.prefix });
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'api_key.created',
        decisionId: null,
        payload: {
          key_id: row!.id,
          prefix: row!.prefix,
          name: input.name,
          role: input.role,
          actor,
        },
      });
      return {
        id: row!.id,
        name: input.name,
        role: input.role,
        prefix: row!.prefix,
        createdAt: now.toISOString(),
        key,
      };
    });
  }

  // Every key of the tenant, newest first, revoked ones included.
  async list(tenantId: string): Promise<KeyView[]> {
    const keys = await this.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.tenantId, tenantId))
      .orderBy(desc(apiKeys.createdAt), asc(apiKeys.id));
    const bindings = await this.db
      .select({ keyId: gatewayKeyAgents.apiKeyId, agent: gatewayKeyAgents.agentKey })
      .from(gatewayKeyAgents)
      .where(eq(gatewayKeyAgents.tenantId, tenantId))
      .orderBy(asc(gatewayKeyAgents.agentKey));
    return keys.map((k) => ({
      id: k.id,
      name: k.name,
      role: k.role,
      prefix: k.prefix,
      agents:
        k.role === 'gateway'
          ? bindings.filter((b) => b.keyId === k.id).map((b) => b.agent)
          : [],
      createdAt: k.createdAt.toISOString(),
      lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
      revokedAt: k.revokedAt?.toISOString() ?? null,
    }));
  }

  // Revokes any key of the tenant. A gateway key's revocation is recorded
  // as gateway_key.revoked, as GatewayKeysService does, so the evidence
  // reads the same whichever route was used.
  async revoke(principal: Principal, keyId: string, actor: string) {
    const tenantId = principal.tenantId;
    // A caller cannot lock itself out with its own key. Another admin key
    // or an SSO session can revoke it.
    if (!principal.person && principal.keyId === keyId) {
      throw new ConflictError(
        'This is the key you are using. Revoke it with another one',
      );
    }
    const now = this.clock();
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(apiKeys)
        .where(and(eq(apiKeys.tenantId, tenantId), eq(apiKeys.id, keyId)))
        // Only revoked_at changes, so NO KEY UPDATE is enough, and it does
        // not wait on decisions that reference this key.
        .for('no key update');
      if (!row) throw new NotFoundError('key');
      if (row.revokedAt) throw new ConflictError('This key is already revoked');
      await tx
        .update(apiKeys)
        .set({ revokedAt: now })
        .where(and(eq(apiKeys.tenantId, tenantId), eq(apiKeys.id, keyId)));
      await this.eventLog.append(
        tx,
        now,
        row.role === 'gateway'
          ? {
              tenantId,
              type: 'gateway_key.revoked',
              decisionId: null,
              payload: { key_id: keyId, prefix: row.prefix, actor },
            }
          : {
              tenantId,
              type: 'api_key.revoked',
              decisionId: null,
              payload: { key_id: keyId, prefix: row.prefix, role: row.role, actor },
            },
      );
    });
  }
}
