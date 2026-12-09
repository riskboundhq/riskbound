import { createPublicKey } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { verifyExport } from '../scripts/verify-evidence';
import { verifyPack } from '../scripts/verify-standards-pack';
import {
  createRiskbound,
  RiskboundBlockedError,
  RiskboundRequestError,
} from '../sdk/src';
import { decisions, events, signingKeys, tenants } from '../src/db/schema';
import { runWithTenant } from '../src/db/tenant-scope';
import type { Db } from '../src/db/types';
import type { INestApplication } from '@nestjs/common';
import { AGENTS, type AgentsService } from '../src/modules/agents/agents.service';
import { ALERTS, type AlertsService } from '../src/modules/alerts/alerts.service';
import { API_KEYS, type ApiKeysService } from '../src/modules/auth/api-keys.service';
import { slackSignature } from '../src/modules/slack/slack-signature';
import { httpCall, REFUND, sdkFor, SLACK_SECRET, useApi } from './api-harness';
import { REFUND_POLICY } from './helpers';

// The whole API over real HTTP, with the real SDK as the client, in the
// Community edition: no ee/ code is loaded. The Enterprise routes are in
// ee/test/api.spec.ts. This is the contract test between the SDK and the
// backend.

const h = useApi({ edition: () => null });
const slackApi = h.slackApi;

let app: INestApplication;
let baseUrl: string;
let db: Db;
let agentKey: string;
let adminKey: string;
let tenantId: string;

beforeAll(() => {
  ({ app, baseUrl, db, agentKey, adminKey, tenantId } = h);
});

const http = (
  ...args: Parameters<typeof httpCall> extends [string, ...infer R] ? R : never
) => httpCall(baseUrl, ...args);

const sdk = (extra: Record<string, unknown> = {}) => sdkFor(h, extra);

describe('the Community edition', () => {
  it('says which edition it runs, without a key', async () => {
    expect(await http('GET', '/v1/edition')).toEqual({
      status: 200,
      body: { edition: 'community', features: [] },
    });
  });

  it('answers 402 with a clear message for Enterprise routes, before any key check', async () => {
    for (const [method, path] of [
      ['GET', '/v1/insure/exposure'],
      ['GET', '/v1/insure/pack'],
      ['GET', '/v1/sso'],
      ['PUT', '/v1/sso/settings'],
      ['POST', '/v1/sso/sign-in/start'],
    ] as const) {
      for (const key of [undefined, adminKey]) {
        const res = await http(method, path, {
          key,
          body: method === 'GET' ? undefined : {},
        });
        expect(res.status, `${method} ${path}`).toBe(402);
        expect(res.body.code).toBe('enterprise_feature');
        expect(res.body.message).toMatch(/part of Riskbound Enterprise/);
      }
    }
  });

  it('refuses to seal on demand with 402, and lists no seals', async () => {
    const seal = await http('POST', '/v1/events/seal', { key: adminKey });
    expect(seal.status).toBe(402);
    expect(seal.body.message).toMatch(/Sealing evidence .* part of Riskbound Enterprise/);
    expect((await http('GET', '/v1/events/seals', { key: adminKey })).body).toEqual({
      enabled: false,
      status: null,
      seals: [],
    });
    const verify = await http('GET', '/v1/events/verify', { key: adminKey });
    expect(verify.body.seals).toMatchObject({ enabled: false, count: 0, findings: [] });
  });
});

describe('health', () => {
  it('answers without a key', async () => {
    expect(await http('GET', '/health')).toEqual({ status: 200, body: { status: 'ok' } });
    expect(await http('GET', '/ready')).toEqual({
      status: 200,
      body: { status: 'ready' },
    });
  });
});

describe('authentication and roles', () => {
  it('refuses a request with no key or an unknown key', async () => {
    expect((await http('POST', '/v1/decisions', { body: {} })).status).toBe(401);
    expect(
      (await http('POST', '/v1/decisions', { key: 'rb_agent_nope', body: {} })).status,
    ).toBe(401);
  });

  it('refuses an agent key on every admin route', async () => {
    const adminRoutes: Array<['GET' | 'POST', string]> = [
      ['GET', '/v1/approvals'],
      ['GET', '/v1/approvals/email'],
      ['GET', '/v1/decisions'],
      ['GET', '/v1/tenant'],
      ['POST', '/v1/approvals/3f0c2f0a-5d0e-4a8e-9b1a-0d7c2b1f4e11/resolve'],
      ['GET', '/v1/agents'],
      ['POST', '/v1/agents'],
      ['POST', '/v1/agents/support-bot/status'],
      ['POST', '/v1/kill-switch'],
      ['GET', '/v1/keys/binding-rule'],
      ['POST', '/v1/runs/3f0c2f0a-5d0e-4a8e-9b1a-0d7c2b1f4e11/stop'],
      ['GET', '/v1/runs/3f0c2f0a-5d0e-4a8e-9b1a-0d7c2b1f4e11/control'],
      ['GET', '/v1/policies'],
      ['GET', '/v1/policies/1'],
      ['POST', '/v1/policies/simulate'],
      ['POST', '/v1/policies'],
      ['POST', '/v1/policies/1/activate'],
      ['GET', '/v1/events/verify'],
      ['GET', '/v1/events/export'],
      ['GET', '/v1/events/keys'],
      ['GET', '/v1/watch/inventory'],
      ['GET', '/v1/watch/agents/support-bot/score'],
      ['GET', '/v1/watch/agents/support-bot/scores'],
      ['POST', '/v1/watch/scores'],
      ['GET', '/v1/watch/failures'],
      ['GET', '/v1/standards'],
      ['GET', '/v1/standards/nist-ai-rmf'],
      ['GET', '/v1/standards/nist-ai-rmf/export'],
      ['GET', '/v1/standards/nist-ai-rmf/report'],
      ['GET', '/v1/slack'],
      ['POST', '/v1/slack/settings'],
      ['POST', '/v1/slack/approvers'],
      ['POST', '/v1/slack/approvers/U0X/remove'],
      ['GET', '/v1/keys'],
      ['POST', '/v1/keys'],
      ['POST', '/v1/keys/3f0c2f0a-5d0e-4a8e-9b1a-0d7c2b1f4e11/revoke'],
    ];
    for (const [method, path] of adminRoutes) {
      const res = await http(method, path, {
        key: agentKey,
        body: method === 'POST' ? {} : undefined,
      });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
  });
});

describe('keys over HTTP', () => {
  it('makes an agent key the SDK can use, lists it, and revokes it', async () => {
    const made = await http('POST', '/v1/keys', {
      key: adminKey,
      body: { name: 'sdk agent', actor: 'Ana' },
    });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ name: 'sdk agent', role: 'agent' });
    expect(made.body.key).toMatch(/^rb_agent_/);

    // An agent of its own, so this spend does not count against support-bot.
    await http('POST', '/v1/agents', {
      key: adminKey,
      body: { key: 'keys-bot', name: 'Keys bot' },
    });
    const riskbound = createRiskbound({
      apiKey: made.body.key,
      baseUrl,
      sleep: async () => undefined,
    });
    const ran = await riskbound.guard('refund', { agent: 'keys-bot' })(
      REFUND(1_000),
      async () => 'done',
    );
    expect(ran).toMatchObject({ ran: true, outcome: 'allow', value: 'done' });

    const list = await http('GET', '/v1/keys', { key: adminKey });
    expect(list.status).toBe(200);
    const listed = list.body.find((k: { id: string }) => k.id === made.body.id);
    expect(listed).toMatchObject({
      name: 'sdk agent',
      role: 'agent',
      prefix: made.body.prefix,
      agents: [],
      revokedAt: null,
    });
    // The key was used just now.
    expect(listed.lastUsedAt).not.toBeNull();
    expect(JSON.stringify(list.body)).not.toContain(made.body.key);

    const revoked = await http('POST', `/v1/keys/${made.body.id}/revoke`, {
      key: adminKey,
      body: {},
    });
    expect(revoked).toEqual({ status: 200, body: { revoked: true } });
    expect((await http('GET', '/v1/auth/key', { key: made.body.key })).status).toBe(401);

    const [event] = await db
      .select()
      .from(events)
      .where(and(eq(events.tenantId, tenantId), eq(events.type, 'api_key.revoked')))
      .orderBy(desc(events.createdAt))
      .limit(1);
    expect(event!.payload).toMatchObject({ key_id: made.body.id, role: 'agent' });
  });

  it('refuses a gateway role, a bad body and the caller own key', async () => {
    const gateway = await http('POST', '/v1/keys', {
      key: adminKey,
      body: { name: 'gw', role: 'gateway' },
    });
    expect(gateway.status).toBe(400);
    expect((await http('POST', '/v1/keys', { key: adminKey, body: {} })).status).toBe(
      400,
    );

    const own = (await http('GET', '/v1/auth/key', { key: adminKey })).body;
    expect(own.role).toBe('admin');
    const keys = (await http('GET', '/v1/keys', { key: adminKey })).body as Array<{
      id: string;
      prefix: string;
    }>;
    const mine = keys.find((k) => adminKey.startsWith(k.prefix))!;
    const self = await http('POST', `/v1/keys/${mine.id}/revoke`, {
      key: adminKey,
      body: {},
    });
    expect(self.status).toBe(409);
  });
});

describe('setup state over HTTP', () => {
  it('answers without a key, and a multi-tenant server says nothing more', async () => {
    expect(await http('GET', '/v1/setup')).toEqual({
      status: 200,
      body: { mode: 'multi_tenant' },
    });
  });
});

describe('the waitlist over HTTP', () => {
  it('is not there unless it is turned on', async () => {
    const res = await http('POST', '/v1/waitlist', {
      body: { email: 'a@example.com', company: 'Acme' },
    });
    expect(res.status).toBe(404);
  });

  it('has no operator or invite routes unless they are turned on', async () => {
    expect((await http('GET', '/v1/operator/waitlist', { key: adminKey })).status).toBe(
      404,
    );
    expect((await http('GET', '/v1/invites/rbi_anything')).status).toBe(404);
  });
});

describe('usage over HTTP', () => {
  it('reports the count and no limit when the server sets no allowance', async () => {
    const res = await http('GET', '/v1/usage', { key: adminKey });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ included: null, remaining: null });
    expect(typeof res.body.checked_actions).toBe('number');
  });
});

describe('key check', () => {
  it('confirms a live key with its tenant and role, and nothing else', async () => {
    const agent = await http('GET', '/v1/auth/key', { key: agentKey });
    expect(agent.status).toBe(200);
    expect(agent.body).toEqual({ tenantId, role: 'agent' });

    const admin = await http('GET', '/v1/auth/key', { key: adminKey });
    expect(admin.status).toBe(200);
    expect(admin.body).toEqual({ tenantId, role: 'admin' });
  });

  it('refuses no key, an unknown key and a revoked key with 401', async () => {
    expect((await http('GET', '/v1/auth/key')).status).toBe(401);
    expect((await http('GET', '/v1/auth/key', { key: 'rb_agent_nope' })).status).toBe(
      401,
    );

    const keys = app.get<ApiKeysService>(API_KEYS);
    const doomed = await runWithTenant(tenantId, () =>
      keys.create(tenantId, 'doomed', 'agent'),
    );
    expect((await http('GET', '/v1/auth/key', { key: doomed.key })).status).toBe(200);
    await runWithTenant(tenantId, () => keys.revoke(tenantId, doomed.id));
    expect((await http('GET', '/v1/auth/key', { key: doomed.key })).status).toBe(401);
  });
});

describe('agent keys bound to an agent, over HTTP', () => {
  const decide = (key: string, agent: string) =>
    http('POST', '/v1/decisions', {
      key,
      body: { agent, tool: 'refund', params: REFUND(100) },
    });

  it('makes a bound key, holds it to its agent, and says so when asked', async () => {
    for (const key of ['bound-bot', 'second-bot']) {
      await http('POST', '/v1/agents', { key: adminKey, body: { key, name: key } });
    }
    const made = await http('POST', '/v1/keys', {
      key: adminKey,
      body: { name: 'bound-bot', role: 'agent', agents: ['bound-bot'], actor: 'Ana' },
    });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ role: 'agent', agents: ['bound-bot'] });
    const bound: string = made.body.key;

    // The key says which agent it is for. An unbound key says nothing more.
    expect((await http('GET', '/v1/auth/key', { key: bound })).body).toEqual({
      tenantId,
      role: 'agent',
      agents: ['bound-bot'],
    });

    const own = await decide(bound, 'bound-bot');
    expect(own.status).toBe(200);
    expect(own.body.outcome).toBe('allow');

    const other = await decide(bound, 'second-bot');
    expect(other.status).toBe(403);
    expect(other.body.code).toBe('agent_not_bound');

    // Another agent's decision does not exist to it: not to read, not to
    // report on.
    const theirs = await decide(agentKey, 'second-bot');
    expect(theirs.status).toBe(200);
    expect(
      (await http('GET', `/v1/decisions/${theirs.body.id}`, { key: bound })).status,
    ).toBe(404);
    expect(
      (
        await http('POST', `/v1/decisions/${theirs.body.id}/result`, {
          key: bound,
          body: { status: 'failed' },
        })
      ).status,
    ).toBe(404);
    expect(
      (await http('GET', `/v1/decisions/${own.body.id}`, { key: bound })).status,
    ).toBe(200);

    // The list shows the binding, and an unbound key with none.
    const keys: Array<{ id: string; agents: string[] }> = (
      await http('GET', '/v1/keys', { key: adminKey })
    ).body;
    expect(keys.find((k) => k.id === made.body.id)!.agents).toEqual(['bound-bot']);
  });

  it('refuses a key for an agent nobody registered, and agents on an admin key', async () => {
    const typo = await http('POST', '/v1/keys', {
      key: adminKey,
      body: { name: 'typo', role: 'agent', agents: ['bound-bto'] },
    });
    expect(typo.status).toBe(400);
    expect(typo.body.message).toContain('bound-bto');
    expect(
      (
        await http('POST', '/v1/keys', {
          key: adminKey,
          body: { name: 'ops', role: 'admin', agents: ['bound-bot'] },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await http('POST', '/v1/keys', {
          key: adminKey,
          body: { name: 'bad', role: 'agent', agents: ['Not A Name'] },
        })
      ).status,
    ).toBe(400);
  });

  it('with the rule on, an unbound key does nothing and none can be made', async () => {
    const boundKey: string = (
      await http('POST', '/v1/keys', {
        key: adminKey,
        body: { name: 'bound-bot 2', role: 'agent', agents: ['bound-bot'] },
      })
    ).body.key;

    const rule = await http('GET', '/v1/keys/binding-rule', { key: adminKey });
    expect(rule.status).toBe(200);
    expect(rule.body.boundOnly).toBe(false);
    expect(rule.body.unboundKeys).toBeGreaterThan(0);
    // Not for an agent key to read or change.
    expect((await http('GET', '/v1/keys/binding-rule', { key: agentKey })).status).toBe(
      403,
    );
    expect(
      (
        await http('PUT', '/v1/keys/binding-rule', {
          key: agentKey,
          body: { bound_only: true },
        })
      ).status,
    ).toBe(403);

    try {
      const on = await http('PUT', '/v1/keys/binding-rule', {
        key: adminKey,
        body: { bound_only: true, actor: 'Ana' },
      });
      expect(on.status).toBe(200);
      expect(on.body.boundOnly).toBe(true);

      // The unbound key is refused on every route it could use.
      for (const [method, path, body] of [
        [
          'POST',
          '/v1/decisions',
          { agent: 'bound-bot', tool: 'refund', params: REFUND(100) },
        ],
        ['GET', '/v1/auth/key', undefined],
        ['POST', '/v1/runs/steps', {}],
      ] as const) {
        const res = await http(method, path, { key: agentKey, body });
        expect(res.status, `${method} ${path}`).toBe(403);
        expect(res.body.code).toBe('key_not_bound');
      }
      // A bound key and an admin key work as before.
      expect((await decide(boundKey, 'bound-bot')).status).toBe(200);
      expect((await http('GET', '/v1/agents', { key: adminKey })).status).toBe(200);

      const unbound = await http('POST', '/v1/keys', {
        key: adminKey,
        body: { name: 'no agent', role: 'agent' },
      });
      expect(unbound.status).toBe(400);
      expect(unbound.body.message).toContain('agents');
    } finally {
      // Off again, for the tests that follow.
      await http('PUT', '/v1/keys/binding-rule', {
        key: adminKey,
        body: { bound_only: false, actor: 'Ana' },
      });
    }
    expect((await decide(agentKey, 'bound-bot')).status).toBe(200);

    const changes = await db
      .select()
      .from(events)
      .where(
        and(
          eq(events.tenantId, tenantId),
          eq(events.type, 'tenant.bound_keys_only_changed'),
        ),
      );
    expect(changes.map((e) => (e.payload as { on: boolean }).on)).toEqual([true, false]);
  });
});

describe('gateway keys over HTTP', () => {
  let gatewayKey: string;
  let gatewayKeyId: string;

  beforeAll(async () => {
    await runWithTenant(tenantId, () =>
      app.get<AgentsService>(AGENTS).register(tenantId, {
        key: 'other-bot',
        name: 'Other bot',
      }),
    );
    const res = await http('POST', '/v1/gateway-keys', {
      key: adminKey,
      body: { name: 'edge', agents: ['support-bot'] },
    });
    expect(res.status).toBe(201);
    expect(res.body.key).toMatch(/^rb_gateway_/);
    expect(res.body.agents).toEqual(['support-bot']);
    gatewayKey = res.body.key;
    gatewayKeyId = res.body.id;
  });

  it('lets only an admin make, list or revoke gateway keys', async () => {
    for (const key of [agentKey, gatewayKey]) {
      expect((await http('GET', '/v1/gateway-keys', { key })).status).toBe(403);
      expect(
        (
          await http('POST', '/v1/gateway-keys', {
            key,
            body: { name: 'x', agents: ['support-bot'] },
          })
        ).status,
      ).toBe(403);
    }
    const listed = await http('GET', '/v1/gateway-keys', { key: adminKey });
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual([
      expect.objectContaining({ id: gatewayKeyId, agents: ['support-bot'] }),
    ]);
    const unknownAgent = await http('POST', '/v1/gateway-keys', {
      key: adminKey,
      body: { name: 'x', agents: ['nobody'] },
    });
    expect(unknownAgent.status).toBe(400);
  });

  it('refuses a gateway key on admin routes', async () => {
    for (const [method, path] of [
      ['GET', '/v1/decisions'],
      ['GET', '/v1/agents'],
      ['GET', '/v1/watch/inventory'],
      ['GET', '/v1/events/verify'],
      ['GET', '/v1/approvals'],
    ] as const) {
      expect((await http(method, path, { key: gatewayKey })).status, path).toBe(403);
    }
  });

  it('tells a gateway key which agents it is bound to', async () => {
    const res = await http('GET', '/v1/auth/key', { key: gatewayKey });
    expect(res.body).toEqual({ tenantId, role: 'gateway', agents: ['support-bot'] });
  });

  it('decides through the gateway with a gateway key and the SDK', async () => {
    const gateway = createRiskbound({
      apiKey: gatewayKey,
      baseUrl,
      via: 'gateway',
      sleep: async () => undefined,
    });
    const result = await gateway.guard('refund', { agent: 'support-bot' })(
      REFUND(1_500),
      async () => 'refunded',
    );
    expect(result.outcome).toBe('allow');
    const [row] = await db
      .select({ via: decisions.via, gatewayKeyId: decisions.gatewayKeyId })
      .from(decisions)
      .where(eq(decisions.id, result.decisionId!));
    expect(row).toEqual({ via: 'gateway', gatewayKeyId });
  });

  it('refuses a gateway key acting for an agent it is not bound to', async () => {
    const res = await http('POST', '/v1/decisions', {
      key: gatewayKey,
      body: { agent: 'other-bot', tool: 'refund', params: REFUND(100), via: 'gateway' },
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('agent_not_bound');
  });

  it('blocks an agent key that claims to be the gateway', async () => {
    const liar = sdk({ via: 'gateway' });
    const err = await liar
      .guard('refund', { agent: 'support-bot' })(REFUND(100), async () => 'refunded')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RiskboundBlockedError);
    expect((err as RiskboundBlockedError).reasons).toEqual(['via_not_trusted']);
  });

  it('revokes a gateway key over HTTP', async () => {
    const extra = await http('POST', '/v1/gateway-keys', {
      key: adminKey,
      body: { name: 'short-lived', agents: ['support-bot'] },
    });
    const revoked = await http('POST', `/v1/gateway-keys/${extra.body.id}/revoke`, {
      key: adminKey,
      body: { actor: 'ops' },
    });
    expect(revoked).toEqual({ status: 200, body: { revoked: true } });
    expect((await http('GET', '/v1/auth/key', { key: extra.body.key })).status).toBe(401);
  });
});

describe('input validation', () => {
  it('says which field is wrong', async () => {
    const res = await http('POST', '/v1/decisions', {
      key: agentKey,
      body: { tool: 'refund' },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_input');
    expect(res.body.issues).toEqual([{ path: 'agent', message: 'Required' }]);
  });

  it('rejects a fractional amount and a malformed id', async () => {
    const fractional = await http('POST', '/v1/decisions', {
      key: agentKey,
      body: { agent: 'support-bot', tool: 'refund', params: { amount_minor: 48.5 } },
    });
    expect(fractional.status).toBe(400);
    expect(fractional.body.message).toMatch(/minor units/);

    expect(
      (await http('GET', '/v1/decisions/not-a-uuid', { key: agentKey })).status,
    ).toBe(400);
  });
});

describe('the SDK against the real API', () => {
  it('allow: the action runs and the decision ends as executed', async () => {
    const refund = sdk().guard('refund', { agent: 'support-bot' });
    const result = await refund(REFUND(4_000), async () => 'refunded');

    expect(result).toMatchObject({ ran: true, outcome: 'allow', value: 'refunded' });
    const stored = await http('GET', `/v1/decisions/${result.decisionId}`, {
      key: agentKey,
    });
    expect(stored.body).toMatchObject({ status: 'executed', reasons: ['refund-small'] });
  });

  it('block: the SDK throws with the policy id and the action never runs', async () => {
    const refund = sdk().guard('refund', { agent: 'support-bot' });
    const action = vi.fn();

    const error = await refund(REFUND(90_000), action).catch((e) => e);

    expect(error).toBeInstanceOf(RiskboundBlockedError);
    expect(error.reasons).toEqual(['refund-hard-cap']);
    expect(action).not.toHaveBeenCalled();
  });

  it('ask a human: waits, an admin approves over HTTP, then the action runs', async () => {
    // The SDK calls sleep between polls. Approving inside it stands in for a
    // person answering while the agent waits.
    let approved = false;
    const approveWhileWaiting = async () => {
      if (approved) return;
      const pending = await http('GET', '/v1/approvals', { key: adminKey });
      const res = await http('POST', `/v1/approvals/${pending.body[0].id}/resolve`, {
        key: adminKey,
        body: { approve: true, resolved_by: 'dana@finance' },
      });
      expect(res.body.status).toBe('approved');
      approved = true;
    };
    const refund = sdk({ sleep: approveWhileWaiting }).guard('refund', {
      agent: 'support-bot',
    });

    const result = await refund(REFUND(48_000), async () => 'refunded');

    expect(result).toMatchObject({ ran: true, outcome: 'ask_human', value: 'refunded' });
    const stored = await http('GET', `/v1/decisions/${result.decisionId}`, {
      key: agentKey,
    });
    expect(stored.body.status).toBe('executed');
  });

  it('ask a human: a rejection stops the action', async () => {
    const rejectWhileWaiting = async () => {
      const pending = await http('GET', '/v1/approvals', { key: adminKey });
      if (pending.body.length === 0) return;
      await http('POST', `/v1/approvals/${pending.body[0].id}/resolve`, {
        key: adminKey,
        body: { approve: false, resolved_by: 'dana@finance', note: 'duplicate' },
      });
    };
    const refund = sdk({ sleep: rejectWhileWaiting }).guard('refund', {
      agent: 'support-bot',
    });
    const action = vi.fn();

    const error = await refund(REFUND(30_000), action).catch((e) => e);

    expect(error).toBeInstanceOf(RiskboundBlockedError);
    expect(error.reasons).toEqual(['approval_rejected']);
    expect(action).not.toHaveBeenCalled();
  });

  it('a revoked or wrong key is a request error, even with fail-open', async () => {
    const refund = sdk({ apiKey: 'rb_agent_wrong' }).guard('refund', {
      agent: 'support-bot',
      failMode: 'open',
    });
    const action = vi.fn();

    const error = await refund(REFUND(100), action).catch((e) => e);

    expect(error).toBeInstanceOf(RiskboundRequestError);
    expect(error.status).toBe(401);
    expect(action).not.toHaveBeenCalled();
  });

  it('the same idempotency key returns the same decision', async () => {
    const refund = sdk().guard('refund', { agent: 'support-bot' });
    const options = { idempotencyKey: 'ord_77-refund-1' };
    const first = await refund(REFUND(1_000), async () => 1, options);
    // A retry with the same key gets the first decision back. Nothing is
    // decided twice, so a retried agent cannot refund twice.
    const second = await http('POST', '/v1/decisions', {
      key: agentKey,
      body: {
        agent: 'support-bot',
        tool: 'refund',
        params: REFUND(1_000),
        idempotency_key: 'ord_77-refund-1',
      },
    });
    expect(second.body.id).toBe(first.decisionId);
  });
});

describe('content screening over HTTP', () => {
  it('screens text the SDK sends, and stores what it found without the text', async () => {
    const token = `ghp_${'a'.repeat(36)}`;
    const refund = sdk().guard('refund', { agent: 'support-bot' });
    const result = await refund(REFUND(1_200), async () => 'refunded', {
      screen: { output: `the token is ${token}` },
    });
    expect(result.outcome).toBe('allow');

    const [row] = await db
      .select()
      .from(decisions)
      .where(eq(decisions.id, result.decisionId!));
    expect(row!.screening).toMatchObject({
      findings: [{ code: 'secret_api_token', where: 'text.output', count: 1 }],
      texts: [{ name: 'output' }],
    });
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it('refuses a badly named text, too many texts and one that is too long', async () => {
    const ask = (screen: Record<string, string>) =>
      http('POST', '/v1/decisions', {
        key: agentKey,
        body: { agent: 'support-bot', tool: 'refund', params: REFUND(100), screen },
      });
    expect((await ask({ 'Bad Name': 'x' })).status).toBe(400);
    expect(
      (await ask(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`t${i}`, 'x']))))
        .status,
    ).toBe(400);
    expect((await ask({ output: 'x'.repeat(50_001) })).status).toBe(400);
    expect((await ask({ output: 'fine' })).status).toBe(200);
  });
});

describe('admin routes', () => {
  it('refuses a policy that does not parse, and a version that does not exist', async () => {
    const bad = await http('POST', '/v1/policies', {
      key: adminKey,
      body: { source: 'permit (principal, action, resource) when { ;' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('invalid_input');

    const missing = await http('POST', '/v1/policies/999/activate', {
      key: adminKey,
      body: { actor: 'dana' },
    });
    expect(missing.status).toBe(404);
  });

  it('stores a new policy version without making it live', async () => {
    const created = await http('POST', '/v1/policies', {
      key: adminKey,
      body: { source: REFUND_POLICY, note: 'same rules, new version' },
    });
    expect(created.status).toBe(201);
    expect(created.body.version).toBe(2);

    const list = await http('GET', '/v1/policies', { key: adminKey });
    const active = list.body.filter((p: { active: boolean }) => p.active);
    expect(active.map((p: { version: number }) => p.version)).toEqual([1]);
  });

  it('simulates a draft over HTTP, and rejects a draft that does not parse', async () => {
    const ok = await http('POST', '/v1/policies/simulate', {
      key: adminKey,
      body: {
        source: REFUND_POLICY,
        agent: 'support-bot',
        tool: 'refund',
        params: REFUND(48_000),
      },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.draft).toEqual({
      outcome: 'ask_human',
      reasons: ['refund-needs-approval'],
    });
    expect(ok.body.live.version).toBe(1);

    const bad = await http('POST', '/v1/policies/simulate', {
      key: adminKey,
      body: { source: 'permit (', agent: 'support-bot', tool: 'refund' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('invalid_input');
  });

  it('returns one policy version with its text', async () => {
    const res = await http('GET', '/v1/policies/1', { key: adminKey });
    expect(res.body).toMatchObject({ version: 1, active: true, source: REFUND_POLICY });
    expect((await http('GET', '/v1/policies/99', { key: adminKey })).status).toBe(404);
  });

  it('refuses to register the same agent twice', async () => {
    const res = await http('POST', '/v1/agents', {
      key: adminKey,
      body: { key: 'support-bot', name: 'Again' },
    });
    expect(res.status).toBe(409);
  });

  it('the kill switch blocks every decision until it is released', async () => {
    const decide = () =>
      http('POST', '/v1/decisions', {
        key: agentKey,
        body: { agent: 'support-bot', tool: 'refund', params: REFUND(100) },
      });

    await http('POST', '/v1/kill-switch', {
      key: adminKey,
      body: { on: true, actor: 'on-call', reason: 'drill' },
    });
    expect((await decide()).body).toMatchObject({
      outcome: 'block',
      reasons: ['kill_switch'],
    });

    await http('POST', '/v1/kill-switch', {
      key: adminKey,
      body: { on: false, actor: 'on-call' },
    });
    expect((await decide()).body.outcome).toBe('allow');
  });

  it('gives one run a budget and stops another, and leaves the agent running', async () => {
    // Its own agent, so the tests that follow find the support bot as it was.
    await http('POST', '/v1/agents', {
      key: adminKey,
      body: { key: 'run-bot', name: 'Run bot' },
    });
    const inRun = (run: string) =>
      http('POST', '/v1/decisions', {
        key: agentKey,
        body: { agent: 'run-bot', tool: 'refund', params: REFUND(100), run_id: run },
      });
    const budget = (body: Record<string, unknown>) =>
      http('PUT', '/v1/agents/run-bot/run-budget', { key: adminKey, body });

    // Every field is asked for, and a budget of nothing is refused.
    expect((await budget({ max_actions: 2, actor: 'on-call' })).status).toBe(400);
    expect(
      (
        await budget({
          max_actions: 0,
          max_spend_minor: null,
          max_minutes: null,
          actor: 'on-call',
        })
      ).status,
    ).toBe(400);
    const set = await budget({
      max_actions: 2,
      max_spend_minor: null,
      max_minutes: null,
      actor: 'on-call',
    });
    expect(set.status).toBe(200);
    expect(set.body.runBudget).toEqual({
      max_actions: 2,
      max_spend_minor: null,
      max_minutes: null,
    });

    const first = '0b5c1e0e-6f0a-4f3e-8a57-2f0f1d6f3a01';
    expect((await inRun(first)).body.outcome).toBe('allow');
    expect((await inRun(first)).body.outcome).toBe('allow');
    expect((await inRun(first)).body).toMatchObject({
      outcome: 'block',
      reasons: ['run_action_cap'],
    });

    const second = '0b5c1e0e-6f0a-4f3e-8a57-2f0f1d6f3a02';
    expect((await inRun(second)).body.outcome).toBe('allow');
    const stopped = await http('POST', `/v1/runs/${second}/stop`, {
      key: adminKey,
      body: { actor: 'on-call', reason: 'looping' },
    });
    expect(stopped.status).toBe(200);
    expect(stopped.body.stopped).toMatchObject({ reason: 'looping' });
    expect((await inRun(second)).body).toMatchObject({
      outcome: 'block',
      reasons: ['run_stopped'],
    });

    const control = await http('GET', `/v1/runs/${second}/control`, { key: adminKey });
    expect(control.body.agents).toMatchObject([
      { agent: 'run-bot', actions: 2, budget: { maxActions: 2 } },
    ]);
    expect(
      (
        await http('POST', '/v1/runs/not-a-run/stop', {
          key: adminKey,
          body: { actor: 'x' },
        })
      ).status,
    ).toBe(400);
  });

  it('reports the evidence chain as intact after all of the above', async () => {
    const res = await http('GET', '/v1/events/verify', { key: adminKey });
    expect(res.body.ok).toBe(true);
    expect(res.body.checked).toBeGreaterThan(10);
  });
});

describe('dashboard reads', () => {
  it('lists the decision log newest first, filters by outcome, and pages', async () => {
    const all = await http('GET', '/v1/decisions?limit=200', { key: adminKey });
    expect(all.status).toBe(200);
    expect(all.body.length).toBeGreaterThan(5);
    const times = all.body.map((d: { createdAt: string }) => d.createdAt);
    expect([...times].sort().reverse()).toEqual(times);

    const blocked = await http('GET', '/v1/decisions?outcome=block', { key: adminKey });
    expect(blocked.body.length).toBeGreaterThan(0);
    expect(blocked.body.every((d: { outcome: string }) => d.outcome === 'block')).toBe(
      true,
    );

    const firstPage = await http('GET', '/v1/decisions?limit=2', { key: adminKey });
    const next = await http(
      'GET',
      `/v1/decisions?limit=2&before=${encodeURIComponent(firstPage.body[1].createdAt)}`,
      { key: adminKey },
    );
    expect(next.body[0].createdAt < firstPage.body[1].createdAt).toBe(true);

    expect(
      (await http('GET', '/v1/decisions?outcome=maybe', { key: adminKey })).status,
    ).toBe(400);
  });

  it('reports the tenant and its kill switch state', async () => {
    const res = await http('GET', '/v1/tenant', { key: adminKey });
    expect(res.body).toMatchObject({ name: 'API test', killSwitch: false });
  });
});

describe('watch over HTTP', () => {
  it('shows the inventory, with SDK traffic labelled as such', async () => {
    const res = await http('GET', '/v1/watch/inventory', { key: adminKey });
    expect(res.status).toBe(200);
    const bot = res.body.find((a: { key: string }) => a.key === 'support-bot');
    expect(bot.registered).toBe(true);
    expect(bot.requests).toBeGreaterThan(0);
    expect(bot.via.sdk).toBeGreaterThan(0);
    expect(bot.tools.map((t: { tool: string }) => t.tool)).toContain('refund');
  });

  it('scores an agent, saves the score and groups failures', async () => {
    const score = await http('GET', '/v1/watch/agents/support-bot/score?window_days=7', {
      key: adminKey,
    });
    expect(score.status).toBe(200);
    expect(score.body.method).toBe('v1');
    expect(score.body.parts).toHaveLength(5);
    expect(score.body.window.days).toBe(7);

    const saved = await http('POST', '/v1/watch/scores', { key: adminKey });
    expect(saved.status).toBe(200);
    const history = await http('GET', '/v1/watch/agents/support-bot/scores', {
      key: adminKey,
    });
    expect(history.body.length).toBeGreaterThan(0);

    const failures = await http('GET', '/v1/watch/failures', { key: adminKey });
    expect(failures.status).toBe(200);
    expect(failures.body.grouper).toBe('deterministic');
    expect(failures.body.groups.length).toBeGreaterThan(0);

    expect(
      (await http('GET', '/v1/watch/agents/nobody/score', { key: adminKey })).status,
    ).toBe(404);
    expect(
      (await http('GET', '/v1/watch/failures?window_days=0', { key: adminKey })).status,
    ).toBe(400);
  });
});

describe('standards packs over HTTP', () => {
  it('serves the report as a download that a browser may not script', async () => {
    const res = await fetch(`${baseUrl}/v1/standards/eu-ai-act/report?window_days=30`, {
      headers: { authorization: `Bearer ${adminKey}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-disposition')).toMatch(
      /^attachment; filename="riskbound-eu-ai-act-report-\d{4}-\d{2}-\d{2}\.html"$/,
    );
    const html = await res.text();
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('SHA-256 of the pack');

    const missing = await http('GET', '/v1/standards/no-such/report', { key: adminKey });
    expect(missing.status).toBe(404);
  });

  it('lists frameworks and shows coverage with live evidence', async () => {
    const list = await http('GET', '/v1/standards', { key: adminKey });
    expect(list.status).toBe(200);
    expect(list.body.frameworks).toHaveLength(6);

    const res = await http('GET', '/v1/standards/eu-ai-act?window_days=7', {
      key: adminKey,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      format: 'riskbound-standards-pack-v1',
      tenantId,
      window: { days: 7 },
      evidenceLog: { ok: true },
    });
    const log = res.body.controls.find(
      (c: { control: string }) => c.control === 'decision-log',
    );
    expect(log.status).toBe('in_use');

    expect((await http('GET', '/v1/standards/soc-2', { key: adminKey })).status).toBe(
      404,
    );
    expect(
      (await http('GET', '/v1/standards/eu-ai-act?window_days=0', { key: adminKey }))
        .status,
    ).toBe(400);
  });

  it('downloads a signed pack that the standalone checker accepts', async () => {
    const res = await fetch(`${baseUrl}/v1/standards/mitre-atlas/export`, {
      headers: { authorization: `Bearer ${adminKey}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(
      /^attachment; filename="riskbound-mitre-atlas-pack-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    const text = await res.text();
    const { signature } = JSON.parse(text);
    const exported = await fetch(`${baseUrl}/v1/events/export`, {
      headers: { authorization: `Bearer ${adminKey}` },
    });
    const result = verifyPack(text, [createPublicKey(signature.publicKeyPem)], {
      evidence: await exported.text(),
    });
    expect(result).toMatchObject({ ok: true, tenantId, framework: 'mitre-atlas' });
  });
});

describe('Slack approval buttons over HTTP', () => {
  const pressBody = (approvalId: string, user = 'U0DANA') =>
    new URLSearchParams({
      payload: JSON.stringify({
        type: 'block_actions',
        user: { id: user },
        team: { id: 'T0TEAM' },
        response_url: 'https://hooks.slack.com/actions/x',
        actions: [
          {
            action_id: 'riskbound_approve',
            value: JSON.stringify({ tenant_id: tenantId, approval_id: approvalId }),
          },
        ],
      }),
    }).toString();

  const send = (body: string, secret = SLACK_SECRET) => {
    const ts = String(Math.floor(Date.now() / 1000));
    return fetch(`${baseUrl}/v1/slack/interactions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-slack-request-timestamp': ts,
        'x-slack-signature': slackSignature(secret, ts, body),
      },
      body,
    });
  };

  it('posts buttons, and a signed press from a named approver approves', async () => {
    const admin = { key: adminKey };
    await http('POST', '/v1/slack/settings', {
      ...admin,
      body: { team_id: 'T0TEAM', channel_id: 'C0APPROVALS', actor: 'admin' },
    });
    await http('POST', '/v1/slack/approvers', {
      ...admin,
      body: { slack_user_id: 'U0DANA', approver: 'dana@finance', actor: 'admin' },
    });
    const status = await http('GET', '/v1/slack', admin);
    expect(status.body).toMatchObject({
      enabled: true,
      approvers: [{ slackUserId: 'U0DANA', approver: 'dana@finance' }],
    });

    const decision = await http('POST', '/v1/decisions', {
      key: agentKey,
      body: { agent: 'support-bot', tool: 'refund', params: REFUND(48_000) },
    });
    expect(decision.body.status).toBe('pending_approval');
    expect(slackApi.posted.at(-1)!.channel).toBe('C0APPROVALS');

    // A press signed with the wrong secret is refused.
    const forged = await send(pressBody(decision.body.approval.id), 'wrong');
    expect(forged.status).toBe(401);

    const res = await send(pressBody(decision.body.approval.id));
    expect(res.status).toBe(200);
    const after = await http('GET', `/v1/decisions/${decision.body.id}`, {
      key: agentKey,
    });
    expect(after.body.status).toBe('approved');
    expect(slackApi.responses.at(-1)!.response.text).toMatch(
      /Approved\* by dana@finance/,
    );
  });

  it('a press from someone who is not an approver changes nothing', async () => {
    const decision = await http('POST', '/v1/decisions', {
      key: agentKey,
      body: { agent: 'support-bot', tool: 'refund', params: REFUND(48_000) },
    });
    const res = await send(pressBody(decision.body.approval.id, 'U0MALLORY'));
    expect(res.status).toBe(200);
    const after = await http('GET', `/v1/decisions/${decision.body.id}`, {
      key: agentKey,
    });
    expect(after.body.status).toBe('pending_approval');
  });
});

describe('tenant separation over HTTP', () => {
  it('another tenant cannot read a decision or see an approval', async () => {
    const [other] = await db.insert(tenants).values({ name: 'Other' }).returning();
    const keys = app.get<ApiKeysService>(API_KEYS);
    const otherAdmin = (
      await runWithTenant(other!.id, () => keys.create(other!.id, 'admin', 'admin'))
    ).key;

    const mine = await http('POST', '/v1/decisions', {
      key: agentKey,
      body: { agent: 'support-bot', tool: 'refund', params: REFUND(48_000) },
    });
    expect(mine.body.status).toBe('pending_approval');

    expect(
      (await http('GET', `/v1/decisions/${mine.body.id}`, { key: otherAdmin })).status,
    ).toBe(404);
    expect((await http('GET', '/v1/approvals', { key: otherAdmin })).body).toEqual([]);
    expect((await http('GET', '/v1/decisions', { key: otherAdmin })).body).toEqual([]);
    const resolve = await http('POST', `/v1/approvals/${mine.body.approval.id}/resolve`, {
      key: otherAdmin,
      body: { approve: true, resolved_by: 'intruder' },
    });
    expect(resolve.status).toBe(404);
  });
});

// Last in the file: the final test edits the evidence log on purpose.
describe('signed evidence over HTTP', () => {
  const exportLog = async () => {
    const res = await fetch(`${baseUrl}/v1/events/export`, {
      headers: { authorization: `Bearer ${adminKey}` },
    });
    return { res, text: await res.text() };
  };

  it('exports the log as JSON lines that the standalone verifier accepts', async () => {
    const { res, text } = await exportLog();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');

    const [header] = text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(header).toMatchObject({ kind: 'header', tenant_id: tenantId });
    expect(header.keys).toHaveLength(1);
    // The app registered its key at startup, before it signed anything.
    const registered = await db.select().from(signingKeys);
    expect(registered.map((k) => [k.keyId, k.retiredAt])).toEqual([
      [header.keys[0].key_id, null],
    ]);

    const publicKey = createPublicKey(header.keys[0].public_key_pem);
    const result = verifyExport(text, [publicKey]);
    expect(result).toMatchObject({ ok: true, unsigned: 0, invalid: 0 });
    expect(result.signed).toBe(header.event_count);

    const verify = await http('GET', '/v1/events/verify', { key: adminKey });
    expect(verify.body).toMatchObject({ ok: true, fullySigned: true });
    expect(verify.body.signatures.signed).toBe(header.event_count);

    const keys = await http('GET', '/v1/events/keys', { key: adminKey });
    expect(keys.status).toBe(200);
    expect(keys.body.keys).toMatchObject([
      { keyId: header.keys[0].key_id, current: true, events: header.event_count },
    ]);
  });

  it('reports a forged signature from the endpoint and the verifier', async () => {
    const { text: before } = await exportLog();
    const header = JSON.parse(before.split('\n')[0]!);
    const [row] = await db
      .select()
      .from(events)
      .where(and(eq(events.tenantId, tenantId), eq(events.seq, 2)));
    const forged = Buffer.from(row!.signature!, 'base64');
    forged[0] = forged[0]! ^ 0xff;
    await db
      .update(events)
      .set({ signature: forged.toString('base64') })
      .where(and(eq(events.tenantId, tenantId), eq(events.seq, 2)));

    const verify = await http('GET', '/v1/events/verify', { key: adminKey });
    expect(verify.body).toMatchObject({
      ok: false,
      brokenAtSeq: 2,
      problem: 'bad_signature',
      chain: { ok: true },
    });

    const { text } = await exportLog();
    const result = verifyExport(text, [createPublicKey(header.keys[0].public_key_pem)]);
    expect(result).toMatchObject({ ok: false, brokenAtSeq: 2, problem: 'bad_signature' });
  });
});

describe('traces over HTTP', () => {
  it('records a run through the SDK, ties its decision to it, and seals it', async () => {
    const run = sdk().run({ agent: 'support-bot', name: 'ticket-1' });
    await run.step('retrieval', 'kb_search', (s) => {
      s.set({ doc_count: 2 });
      s.io({ query: 'where is my refund' });
    });
    // By this point in the file the agent may be over its daily cap. The
    // decision is tied to the run whichever way it goes.
    await run
      .guard('refund')(REFUND(1_100), async () => 'refunded')
      .catch((err) => {
        if (!(err instanceof RiskboundBlockedError)) throw err;
      });
    const { digest } = await run.end();
    expect(digest).toMatch(/^[0-9a-f]{64}$/);

    const view = (await http('GET', `/v1/runs/${run.id}`, { key: adminKey })).body;
    expect(view.run).toMatchObject({
      agent: 'support-bot',
      status: 'ok',
      steps: 2,
      digest,
    });
    expect(view.steps.map((s: { name: string }) => s.name)).toEqual([
      'kb_search',
      'refund',
    ]);
    expect(view.steps[0].io).toMatchObject([{ name: 'query', chars: 18 }]);
    expect(view.decisions).toMatchObject([{ tool: 'refund', stepId: view.steps[1].id }]);

    const verified = (await http('GET', `/v1/runs/${run.id}/verify`, { key: adminKey }))
      .body;
    expect(verified).toMatchObject({ sealed: true, ok: true });
    const list = (await http('GET', '/v1/runs?limit=5', { key: adminKey })).body;
    expect(list[0]).toMatchObject({ id: run.id, steps: 2 });
    expect(Object.values(list[0].decisions)).toEqual([1]);
  });

  it('drops attributes it does not know, and keeps reading for admins', async () => {
    const body = {
      run: {
        id: crypto.randomUUID(),
        agent: 'support-bot',
        started_at: new Date().toISOString(),
      },
      steps: [
        {
          id: '00000000000000b1',
          seq: 1,
          kind: 'model',
          name: 'draft',
          status: 'ok',
          started_at: new Date().toISOString(),
          ended_at: new Date().toISOString(),
          attrs: { model: 'm', prompt: 'the whole prompt' },
        },
      ],
    };
    const ok = await http('POST', '/v1/runs/steps', { key: agentKey, body });
    expect(ok.status).toBe(202);
    expect(ok.body).toMatchObject({ accepted: 1, droppedAttributes: 1 });

    const withText = structuredClone(body) as typeof body & {
      steps: Array<Record<string, unknown>>;
    };
    withText.steps[0]!.io = [{ name: 'input', text: 'hello' }];
    expect(
      (await http('POST', '/v1/runs/steps', { key: agentKey, body: withText })).status,
    ).toBe(400);

    for (const path of [
      '/v1/runs',
      `/v1/runs/${body.run.id}`,
      `/v1/runs/${body.run.id}/verify`,
    ]) {
      expect((await http('GET', path, { key: agentKey })).status).toBe(403);
    }
    const stored = (await http('GET', `/v1/runs/${body.run.id}`, { key: adminKey })).body;
    expect(JSON.stringify(stored)).not.toContain('the whole prompt');
  });

  it('keeps text only after an admin turns storing on, and deletes it when turned off', async () => {
    const draft = 'your refund is on its way';
    const trace = async () => {
      const run = sdk().run({ agent: 'support-bot', content: 'store' });
      await run.step('model', 'draft_reply', (s) => s.io({ output: draft }));
      await run.end();
      return run.id;
    };

    // Off by default: asked to store, nothing is kept.
    const before = await trace();
    expect(
      (await http('GET', `/v1/runs/${before}/content`, { key: adminKey })).body,
    ).toEqual([]);

    // Only an admin may change or read the setting, or read text.
    const on = { content_mode: 'store', content_retention_days: 3, actor: 'dana' };
    expect(
      (await http('PUT', '/v1/runs/settings', { key: agentKey, body: on })).status,
    ).toBe(403);
    expect((await http('GET', '/v1/runs/settings', { key: agentKey })).status).toBe(403);
    expect(
      (await http('GET', `/v1/runs/${before}/content`, { key: agentKey })).status,
    ).toBe(403);
    expect(
      (
        await http('PUT', '/v1/runs/settings', {
          key: adminKey,
          body: { ...on, content_retention_days: 31 },
        })
      ).status,
    ).toBe(400);
    expect(
      (await http('PUT', '/v1/runs/settings', { key: adminKey, body: on })).body,
    ).toEqual({
      contentMode: 'store',
      contentRetentionDays: 3,
      deleted: 0,
    });
    expect((await http('GET', '/v1/runs/settings', { key: adminKey })).body).toEqual({
      contentMode: 'store',
      contentRetentionDays: 3,
    });

    const after = await trace();
    const kept = (await http('GET', `/v1/runs/${after}/content`, { key: adminKey })).body;
    expect(kept).toMatchObject([{ name: 'output', text: draft, truncated: false }]);
    const view = (await http('GET', `/v1/runs/${after}`, { key: adminKey })).body;
    expect(view.steps[0].io[0]).toMatchObject({ name: 'output', stored: true });
    expect(JSON.stringify(view)).not.toContain(draft);

    // Reading the text left a record of who read it, and none of the text.
    const reads = (await db.select().from(events))
      .filter((e) => e.type === 'run.content_read')
      .map((e) => e.payload);
    expect(reads).toMatchObject([{ run_id: after, texts: 1 }]);
    expect(String(reads[0]!.reader)).toMatch(/^admin key /);
    expect(JSON.stringify(reads)).not.toContain(draft);

    const off = await http('PUT', '/v1/runs/settings', {
      key: adminKey,
      body: { content_mode: 'none', actor: 'dana' },
    });
    expect(off.body).toMatchObject({ contentMode: 'none', deleted: 1 });
    expect(
      (await http('GET', `/v1/runs/${after}/content`, { key: adminKey })).body,
    ).toEqual([]);
  });

  it('answers 413, not 500, to a request that is too large', async () => {
    const res = await http('POST', '/v1/runs/steps', {
      key: agentKey,
      body: { run: {}, padding: 'x'.repeat(1_100_000) },
    });
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ code: 'request_too_large' });
  });
});

describe('approval email over HTTP', () => {
  it('reads and sets who is emailed about a held action, and refuses a bad address', async () => {
    expect((await http('GET', '/v1/approvals/email', { key: agentKey })).status).toBe(
      403,
    );
    expect((await http('GET', '/v1/approvals/email')).status).toBe(401);

    const before = await http('GET', '/v1/approvals/email', { key: adminKey });
    expect(before.status).toBe(200);
    // This server has no receiver that sends email.
    expect(before.body).toEqual({
      available: false,
      enabled: true,
      addresses: [],
      default_address: null,
    });

    const set = await http('PUT', '/v1/approvals/email', {
      key: adminKey,
      body: { enabled: false, addresses: ['Finance@Example.com '], actor: 'dana' },
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({
      enabled: false,
      addresses: ['finance@example.com'],
    });

    for (const bad of [
      { enabled: true, addresses: ['not an address'], actor: 'dana' },
      { enabled: true, addresses: Array(6).fill('a@example.com'), actor: 'dana' },
      { enabled: 'yes', addresses: [], actor: 'dana' },
      { enabled: true, addresses: [], actor: 'dana', colour: 'red' },
      { enabled: true, addresses: [] },
    ]) {
      expect(
        (await http('PUT', '/v1/approvals/email', { key: adminKey, body: bad })).status,
      ).toBe(400);
    }
    // The route is not mistaken for an approval's id, and the list still works.
    expect((await http('GET', '/v1/approvals', { key: adminKey })).status).toBe(200);
    // Put back, so the other tests see the default.
    await http('PUT', '/v1/approvals/email', {
      key: adminKey,
      body: { enabled: true, addresses: [], actor: 'dana' },
    });
  });
});

describe('alerts over HTTP', () => {
  it('reads and sets where alert emails go, and refuses a bad address', async () => {
    expect((await http('GET', '/v1/alerts/email', { key: agentKey })).status).toBe(403);
    expect((await http('GET', '/v1/alerts/email')).status).toBe(401);

    const before = await http('GET', '/v1/alerts/email', { key: adminKey });
    expect(before.status).toBe(200);
    // This server has no receiver that sends email.
    expect(before.body).toEqual({
      available: false,
      enabled: true,
      addresses: [],
      default_address: null,
    });

    const set = await http('PUT', '/v1/alerts/email', {
      key: adminKey,
      body: { enabled: false, addresses: ['Ops@Example.com '], actor: 'dana' },
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ enabled: false, addresses: ['ops@example.com'] });

    for (const bad of [
      { enabled: true, addresses: ['not an address'], actor: 'dana' },
      { enabled: true, addresses: Array(6).fill('a@example.com'), actor: 'dana' },
      { enabled: 'yes', addresses: [], actor: 'dana' },
      { enabled: true, addresses: [], actor: 'dana', colour: 'red' },
      { enabled: true, addresses: [] },
    ]) {
      expect(
        (await http('PUT', '/v1/alerts/email', { key: adminKey, body: bad })).status,
      ).toBe(400);
    }
    // Put back, so the other tests see the default.
    await http('PUT', '/v1/alerts/email', {
      key: adminKey,
      body: { enabled: true, addresses: [], actor: 'dana' },
    });
  });

  it('lists, tunes and resolves alerts with an admin key, and nothing with an agent key', async () => {
    for (const [method, path] of [
      ['GET', '/v1/alerts'],
      ['GET', '/v1/alerts/rules'],
    ] as const) {
      expect((await http(method, path, { key: agentKey })).status).toBe(403);
      expect((await http(method, path)).status).toBe(401);
    }

    const rules = await http('GET', '/v1/alerts/rules', { key: adminKey });
    expect(rules.status).toBe(200);
    expect(rules.body.rules).toMatchObject({
      blocked_repeatedly: { enabled: true, threshold: 5, window_minutes: 10 },
      secret_found: { enabled: true },
      unusual_action: { enabled: true, threshold: 80 },
    });
    expect(rules.body.rules.secret_found).toEqual({ enabled: true });

    // Tighter, so two blocks are enough.
    const tuned = await http('PUT', '/v1/alerts/rules', {
      key: adminKey,
      body: {
        rules: { blocked_repeatedly: { enabled: true, threshold: 2, window_minutes: 5 } },
        actor: 'dana',
      },
    });
    expect(tuned.status).toBe(200);
    expect(tuned.body.rules.blocked_repeatedly).toEqual({
      enabled: true,
      threshold: 2,
      window_minutes: 5,
    });

    // Out of range, an unknown kind and an unknown field are all refused.
    for (const bad of [
      { blocked_repeatedly: { enabled: true, threshold: 1 } },
      { made_up: { enabled: true } },
      { secret_found: { enabled: true, colour: 'red' } },
      { secret_found: { enabled: 'yes' } },
    ]) {
      const res = await http('PUT', '/v1/alerts/rules', {
        key: adminKey,
        body: { rules: bad, actor: 'dana' },
      });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }

    const riskbound = sdk();
    const refund = riskbound.guard('refund', { agent: 'support-bot' });
    for (let i = 0; i < 2; i++) {
      await expect(refund(REFUND(90_000), () => 'no')).rejects.toBeInstanceOf(
        RiskboundBlockedError,
      );
    }
    await app.get<AlertsService>(ALERTS).settled();

    const listed = await http('GET', '/v1/alerts?status=open', { key: adminKey });
    expect(listed.status).toBe(200);
    const mine = listed.body.alerts.filter(
      (a: { kind: string }) => a.kind === 'blocked_repeatedly',
    );
    expect(mine).toMatchObject([
      { agent: 'support-bot', status: 'open', detail: { threshold: 2 } },
    ]);
    expect(listed.body.open).toBeGreaterThanOrEqual(1);
    // Counts and codes only: the amount and the order are not in an alert.
    expect(JSON.stringify(mine)).not.toContain('90000');
    expect(JSON.stringify(mine)).not.toContain('ord_1');

    const id: string = mine[0].id;
    expect(
      (
        await http('POST', `/v1/alerts/${id}/resolve`, {
          key: agentKey,
          body: { actor: 'x' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await http('POST', '/v1/alerts/not-an-id/resolve', {
          key: adminKey,
          body: { actor: 'x' },
        })
      ).status,
    ).toBe(400);
    const resolved = await http('POST', `/v1/alerts/${id}/resolve`, {
      key: adminKey,
      body: { actor: 'dana' },
    });
    expect(resolved.status).toBe(200);
    expect(resolved.body).toMatchObject({ id, status: 'resolved', resolvedBy: 'dana' });

    // Back to the defaults for the tests that follow.
    await http('PUT', '/v1/alerts/rules', {
      key: adminKey,
      body: { rules: {}, actor: 'dana' },
    });
  });
});

describe('policy replay over HTTP', () => {
  it('replays a draft and a stored version, and refuses bad requests', async () => {
    // Its own agent, with no daily cap, so the tests before this one
    // cannot have spent it.
    await http('POST', '/v1/agents', {
      key: adminKey,
      body: { key: 'replay-bot', name: 'Replay bot' },
    });
    const riskbound = sdk();
    const refund = riskbound.guard('refund', { agent: 'replay-bot' });
    await refund({ ...REFUND(7000), order_id: 'ord_replay' }, () => 'done');

    const tighter = REFUND_POLICY.replace(
      'context.amount_minor <= 10000',
      'context.amount_minor <= 5000',
    );
    const draft = await http('POST', '/v1/policies/replay', {
      key: adminKey,
      body: { source: tighter, days: 1, tool: 'refund', agent: 'replay-bot' },
    });
    expect(draft.status).toBe(200);
    expect(draft.body.candidate).toEqual({ kind: 'draft' });
    expect(draft.body.changed).toBeGreaterThanOrEqual(1);
    expect(draft.body.transitions).toContainEqual({
      from: 'allow',
      to: 'ask_human',
      count: expect.any(Number),
    });
    // Ids and amounts, not the params of the action.
    expect(JSON.stringify(draft.body)).not.toContain('ord_replay');

    const stored = await http('POST', '/v1/policies', {
      key: adminKey,
      body: { source: tighter, note: 'replay test' },
    });
    const byVersion = await http('POST', '/v1/policies/replay', {
      key: adminKey,
      body: { version: stored.body.version },
    });
    expect(byVersion.status).toBe(200);
    expect(byVersion.body.candidate).toEqual({
      kind: 'version',
      version: stored.body.version,
    });
    expect(byVersion.body.window.days).toBe(7);

    for (const [body, status] of [
      [{ days: 7 }, 400],
      [{ source: tighter, version: 1 }, 400],
      [{ source: tighter, days: 0 }, 400],
      [{ source: tighter, days: 91 }, 400],
      [{ source: 'permit (principal, action' }, 400],
      [{ version: 9999 }, 404],
    ] as const) {
      const res = await http('POST', '/v1/policies/replay', { key: adminKey, body });
      expect(res.status, JSON.stringify(body)).toBe(status);
    }
    expect(
      (
        await http('POST', '/v1/policies/replay', {
          key: agentKey,
          body: { source: tighter },
        })
      ).status,
    ).toBe(403);
  });
});
