import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { ConflictError, InvalidInputError, NotFoundError } from '../../common/errors';
import { sha256 } from '../../common/hash';
import {
  agents,
  apiKeys,
  gatewayKeyAgents,
  tenants,
  type ApiKeyRole,
} from '../../db/schema';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';
import { personRequired } from './dashboard-sso';
import type { Principal } from './api-keys.service';

export const KEYS = Symbol('KEYS');

// The roles this service makes. A gateway key needs its agents, so
// GatewayKeysService makes those (ADR 0012).
export type PlainKeyRole = Extract<ApiKeyRole, 'agent' | 'admin' | 'feed'>;

export interface KeyView {
  id: string;
  name: string;
  role: ApiKeyRole;
  prefix: string;
  // The agents the key may act for: a gateway key's, and an agent key's
  // when it is bound. Empty for an admin key and for an agent key that may
  // name any agent (docs/adr/0034).
  agents: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

// Whether a tenant makes people sign in as themselves, and how
// (SIGN_IN_RULE in the app).
export interface SsoRule {
  required(tenantId: string): Promise<'sso' | 'people' | null>;
}

// Agent and admin keys made, listed and revoked by an admin through the API
// (docs/adr/0017). The full key is returned once and only its hash is kept,
// as for every key. Making and revoking a key are events, because a key
// decides who can act and who can change the rules.
//
// An agent key can be bound to the agents it may act for (docs/adr/0034).
// The list is fixed when the key is made: a change is a new key. A key made
// with no agents may name any agent, as every agent key could before, unless
// the organisation has said it only accepts bound keys.
export class KeysService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly eventLog: EventLog,
    private readonly sso: SsoRule,
  ) {}

  // When a tenant makes people sign in as themselves, only a signed-in
  // person can make keys. An admin key cannot make more keys, so a leaked
  // key cannot copy itself. Revoking stays open to keys: it only takes
  // access away.
  async assertMayMakeKeys(principal: Principal): Promise<void> {
    if (principal.person) return;
    const rule = await this.sso.required(principal.tenantId);
    if (rule) {
      throw personRequired(rule, {
        sso: 'This organisation requires SSO. Only a person signed in with SSO can make keys',
        people:
          'This organisation signs people in with a passkey. Only a signed-in person can make keys',
      });
    }
  }

  async create(
    principal: Principal,
    input: { name: string; role: PlainKeyRole; agents?: string[] },
    actor: string,
  ) {
    await this.assertMayMakeKeys(principal);
    const tenantId = principal.tenantId;
    const now = this.clock();
    const key = `rb_${input.role}_${randomBytes(24).toString('base64url')}`;
    const bound = [...new Set(input.agents ?? [])].sort();
    if (input.role !== 'agent' && bound.length > 0) {
      throw new InvalidInputError('Only an agent key can be bound to agents');
    }

    return this.db.transaction(async (tx) => {
      if (input.role === 'agent' && bound.length === 0) {
        const [tenant] = await tx
          .select({ boundKeysOnly: tenants.boundKeysOnly })
          .from(tenants)
          .where(eq(tenants.id, tenantId));
        if (tenant?.boundKeysOnly) {
          throw new InvalidInputError(
            'This organisation only accepts agent keys that are bound to an agent. Send the agent it is for, as agents: ["<agent>"]',
          );
        }
      }
      if (bound.length > 0) {
        // Only registered agents, so a typo cannot bind a key to nobody.
        const known = await tx
          .select({ key: agents.key })
          .from(agents)
          .where(and(eq(agents.tenantId, tenantId), inArray(agents.key, bound)));
        const missing = bound.filter((a) => !known.some((k) => k.key === a));
        if (missing.length > 0) {
          throw new InvalidInputError(`Not registered: ${missing.join(', ')}`);
        }
      }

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
      if (bound.length > 0) {
        await tx.insert(gatewayKeyAgents).values(
          bound.map((agentKey) => ({
            tenantId,
            apiKeyId: row!.id,
            agentKey,
            createdAt: now,
          })),
        );
      }
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'api_key.created',
        decisionId: null,
        payload: {
          key_id: row!.id,
          prefix: row!.prefix,
          name: input.name,
          role: input.role,
          // For an agent key: the agents it is bound to. Empty means it may
          // name any agent.
          ...(input.role === 'agent' ? { agents: bound } : {}),
          actor,
        },
      });
      return {
        id: row!.id,
        name: input.name,
        role: input.role,
        prefix: row!.prefix,
        agents: bound,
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
      agents: bindings.filter((b) => b.keyId === k.id).map((b) => b.agent),
      createdAt: k.createdAt.toISOString(),
      lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
      revokedAt: k.revokedAt?.toISOString() ?? null,
    }));
  }

  // Whether the organisation refuses agent keys bound to no agent, and how
  // many live agent keys that would stop.
  async bindingRule(
    tenantId: string,
  ): Promise<{ boundOnly: boolean; unboundKeys: number }> {
    const [tenant] = await this.db
      .select({ boundKeysOnly: tenants.boundKeysOnly })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!tenant) throw new NotFoundError('tenant');
    return {
      boundOnly: tenant.boundKeysOnly,
      unboundKeys: await this.unboundKeys(this.db, tenantId),
    };
  }

  // Turns the rule on or off. On, every agent key that is bound to no agent
  // stops working at once, so the count of those is recorded with the change.
  async setBoundOnly(tenantId: string, on: boolean, actor: string) {
    const now = this.clock();
    return this.db.transaction(async (tx) => {
      const [tenant] = await tx
        .select({ boundKeysOnly: tenants.boundKeysOnly })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        // The same lock the evidence log takes (see EventLog.append).
        .for('no key update');
      if (!tenant) throw new NotFoundError('tenant');
      const unboundKeys = await this.unboundKeys(tx, tenantId);
      if (tenant.boundKeysOnly !== on) {
        await tx
          .update(tenants)
          .set({ boundKeysOnly: on })
          .where(eq(tenants.id, tenantId));
        await this.eventLog.append(tx, now, {
          tenantId,
          type: 'tenant.bound_keys_only_changed',
          decisionId: null,
          payload: { on, unbound_keys: unboundKeys, actor },
        });
      }
      return { boundOnly: on, unboundKeys };
    });
  }

  // Live agent keys that are bound to no agent.
  private async unboundKeys(db: Db, tenantId: string): Promise<number> {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.tenantId, tenantId),
          eq(apiKeys.role, 'agent'),
          isNull(apiKeys.revokedAt),
          sql`not exists (select 1 from ${gatewayKeyAgents} where ${gatewayKeyAgents.apiKeyId} = ${apiKeys.id})`,
        ),
      );
    return row?.n ?? 0;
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
