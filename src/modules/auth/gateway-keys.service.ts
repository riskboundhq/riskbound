import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { Clock } from '../../common/clock';
import { ConflictError, InvalidInputError, NotFoundError } from '../../common/errors';
import { sha256 } from '../../common/hash';
import { agents, apiKeys, gatewayKeyAgents } from '../../db/schema';
import type { Db } from '../../db/types';
import type { EventLog } from '../decisions/event-log';

export const GATEWAY_KEYS = Symbol('GATEWAY_KEYS');

export interface GatewayKeyView {
  id: string;
  name: string;
  prefix: string;
  agents: string[];
  createdAt: string;
  revokedAt: string | null;
}

// Keys for Riskbound gateways. Only a gateway key can mark a decision as made
// through the gateway, and only for the agents it is bound to. The list of
// agents is fixed when the key is made: a change is a new key. Making and
// revoking a key are events, because they change what the evidence trusts.
// See docs/adr/0012.
export class GatewayKeysService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly eventLog: EventLog,
  ) {}

  // Returns the full key once. Only its hash is stored.
  async create(tenantId: string, input: { name: string; agents: string[] }) {
    const bound = [...new Set(input.agents)].sort();
    if (bound.length === 0) {
      throw new InvalidInputError('A gateway key must be bound to at least one agent');
    }
    const now = this.clock();
    const key = `rb_gateway_${randomBytes(24).toString('base64url')}`;

    return this.db.transaction(async (tx) => {
      // Only registered agents, so a typo cannot bind a key to nobody.
      const known = await tx
        .select({ key: agents.key })
        .from(agents)
        .where(and(eq(agents.tenantId, tenantId), inArray(agents.key, bound)));
      const missing = bound.filter((a) => !known.some((k) => k.key === a));
      if (missing.length > 0) {
        throw new InvalidInputError(`Not registered: ${missing.join(', ')}`);
      }

      const [row] = await tx
        .insert(apiKeys)
        .values({
          tenantId,
          name: input.name,
          role: 'gateway',
          prefix: key.slice(0, 14),
          keyHash: sha256(key),
          createdAt: now,
        })
        .returning({ id: apiKeys.id, prefix: apiKeys.prefix });
      await tx.insert(gatewayKeyAgents).values(
        bound.map((agentKey) => ({
          tenantId,
          apiKeyId: row!.id,
          agentKey,
          createdAt: now,
        })),
      );
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'gateway_key.created',
        decisionId: null,
        payload: {
          key_id: row!.id,
          prefix: row!.prefix,
          name: input.name,
          agents: bound,
        },
      });
      return { id: row!.id, prefix: row!.prefix, key, agents: bound };
    });
  }

  async list(tenantId: string): Promise<GatewayKeyView[]> {
    const keys = await this.db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.tenantId, tenantId), eq(apiKeys.role, 'gateway')))
      .orderBy(desc(apiKeys.createdAt));
    const bindings = await this.db
      .select({ keyId: gatewayKeyAgents.apiKeyId, agent: gatewayKeyAgents.agentKey })
      .from(gatewayKeyAgents)
      .where(eq(gatewayKeyAgents.tenantId, tenantId))
      .orderBy(asc(gatewayKeyAgents.agentKey));
    return keys.map((k) => ({
      id: k.id,
      name: k.name,
      prefix: k.prefix,
      agents: bindings.filter((b) => b.keyId === k.id).map((b) => b.agent),
      createdAt: k.createdAt.toISOString(),
      revokedAt: k.revokedAt?.toISOString() ?? null,
    }));
  }

  async revoke(tenantId: string, keyId: string, actor: string) {
    const now = this.clock();
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(apiKeys)
        .where(
          and(
            eq(apiKeys.tenantId, tenantId),
            eq(apiKeys.id, keyId),
            eq(apiKeys.role, 'gateway'),
          ),
        )
        // Only revoked_at changes, so NO KEY UPDATE is enough, and it does
        // not wait on decisions that reference this key.
        .for('no key update');
      if (!row) throw new NotFoundError('gateway key');
      if (row.revokedAt) throw new ConflictError('This gateway key is already revoked');
      await tx
        .update(apiKeys)
        .set({ revokedAt: now })
        .where(and(eq(apiKeys.tenantId, tenantId), eq(apiKeys.id, keyId)));
      await this.eventLog.append(tx, now, {
        tenantId,
        type: 'gateway_key.revoked',
        decisionId: null,
        payload: { key_id: keyId, prefix: row.prefix, actor },
      });
    });
  }
}
