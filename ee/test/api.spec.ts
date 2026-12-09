import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { events, tenants } from '../../src/db/schema';
import { runWithTenant } from '../../src/db/tenant-scope';
import type { Db } from '../../src/db/types';
import { EnvEditionGate } from '../../src/edition/edition-gate';
import { loadEdition } from '../../src/edition/load-edition';
import { AGENTS, type AgentsService } from '../../src/modules/agents/agents.service';
import { API_KEYS, type ApiKeysService } from '../../src/modules/auth/api-keys.service';
import { POLICY_STORE, type PolicyStore } from '../../src/modules/policy/policy.store';
import { httpCall, REFUND, sdkFor, useApi } from '../../test/api-harness';
import { REFUND_POLICY } from '../../test/helpers';
import { MockOidcProvider } from '../scripts/mock-oidc-provider';
import { MockSamlProvider } from '../scripts/mock-saml-idp';
import { verifyPack as verifyInsurerPack } from '../src/insure/pack';

// The Enterprise routes over real HTTP: Insure, sealing and SSO. The app
// loads ee/ the way main.ts does, through the edition gate with
// RISKBOUND_EE=1. The Community routes are tested in test/api.spec.ts.

const SEAL_DIR = mkdtempSync(path.join(tmpdir(), 'riskbound-seals-'));

const h = useApi({
  edition: () => loadEdition(new EnvEditionGate({ RISKBOUND_EE: '1' })),
  env: {
    // Sealed to a fresh local directory. No schedule: the test seals on demand.
    EVIDENCE_SEALER: 'local',
    EVIDENCE_SEAL_DIR: SEAL_DIR,
    // SSO against a local mock provider (see the SSO tests at the end).
    SSO_CLIENT_SECRETS: JSON.stringify({ 'sso-co': 'api-test-sso-secret' }),
    SSO_REDIRECT_URIS: [
      'https://dashboard.test/login/sso/callback',
      'https://dashboard.test/login/sso/saml',
    ],
  },
});

let app: INestApplication;
let baseUrl: string;
let db: Db;
let agentKey: string;
let adminKey: string;

beforeAll(async () => {
  ({ app, baseUrl, db, agentKey, adminKey } = h);
  // One refund, so Insure has an action to price.
  await sdk().guard('refund', { agent: 'support-bot' })(
    REFUND(1_000),
    async () => 'done',
  );
});

const http = (
  ...args: Parameters<typeof httpCall> extends [string, ...infer R] ? R : never
) => httpCall(baseUrl, ...args);

const sdk = (extra: Record<string, unknown> = {}) => sdkFor(h, extra);

describe('the Enterprise edition', () => {
  it('says which edition it runs and its features', async () => {
    expect(await http('GET', '/v1/edition')).toEqual({
      status: 200,
      body: {
        edition: 'enterprise',
        features: ['sso', 'kms_signing', 'evidence_sealing', 'insure'],
      },
    });
  });
});

describe('insure over HTTP', () => {
  it('prices the tenant and hands out a signed pack', async () => {
    const exposure = await http('GET', '/v1/insure/exposure', { key: adminKey });
    expect(exposure.status).toBe(200);
    expect(exposure.body.window.days).toBe(90);
    const bot = exposure.body.agents.find(
      (a: { key: string }) => a.key === 'support-bot',
    );
    expect(bot.tools.map((t: { tool: string }) => t.tool)).toContain('refund');

    const price = await http('GET', '/v1/insure/price?window_days=30', { key: adminKey });
    expect(price.status).toBe(200);
    expect(price.body.price.method).toBe('factor-v1');
    expect(price.body.price.baseRates.placeholder).toBe(true);
    expect(price.body.disclaimer).toMatch(/not a quote/);

    const res = await fetch(`${baseUrl}/v1/insure/pack?download=1`, {
      headers: { authorization: `Bearer ${adminKey}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('riskbound-insurer-pack');
    const signed = JSON.parse(await res.text());
    expect(signed.pack).toMatchObject({ format: 'riskbound-insurer-pack', version: '1' });
    expect(signed.pack.evidence.ok).toBe(true);
    // Checked with the key the server lists, not the one inside the pack.
    const keys = await http('GET', '/v1/events/keys', { key: adminKey });
    const current = keys.body.keys.find((k: { current: boolean }) => k.current);
    expect(verifyInsurerPack(signed, current.publicKeyPem)).toMatchObject({ ok: true });

    expect((await http('GET', '/v1/insure/price', { key: agentKey })).status).toBe(403);
    expect(
      (await http('GET', '/v1/insure/pack?window_days=0', { key: adminKey })).status,
    ).toBe(400);
  });
});

describe('sealing over HTTP', () => {
  it('seals on demand for an admin, lists the seals and verifies against them', async () => {
    expect((await http('POST', '/v1/events/seal', { key: agentKey })).status).toBe(403);

    const before = await http('GET', '/v1/events/verify', { key: adminKey });
    expect(before.body.seals).toMatchObject({ enabled: true, count: 0, findings: [] });
    const total = before.body.checked as number;

    const sealed = await http('POST', '/v1/events/seal', { key: adminKey });
    expect(sealed.status).toBe(200);
    expect(sealed.body).toMatchObject({
      ran: true,
      sealed: [{ firstSeq: 1, lastSeq: total, store: 'local' }],
    });
    // The local store wrote the object once and made it read-only.
    const file = path.join(SEAL_DIR, sealed.body.sealed[0].objectKey);
    expect(statSync(file).mode & 0o222).toBe(0);

    const list = await http('GET', '/v1/events/seals', { key: adminKey });
    expect(list.body).toMatchObject({
      enabled: true,
      store: 'local',
      status: { failures: 0, lastError: null },
      seals: [{ firstSeq: 1, lastSeq: total }],
    });

    await sdk().guard('refund', { agent: 'support-bot' })(
      REFUND(1_000),
      async () => 'done',
    );
    const after = await http('GET', '/v1/events/verify', { key: adminKey });
    expect(after.body).toMatchObject({
      ok: true,
      seals: {
        count: 1,
        sealedThroughSeq: total,
        unsealed: { fromSeq: total + 1 },
        store: { checked: true, objects: 1 },
      },
    });
  });
});

describe('SSO over HTTP', () => {
  const REDIRECT = 'https://dashboard.test/login/sso/callback';
  const DASHBOARD = { 'x-riskbound-client': 'dashboard' };
  let provider: MockOidcProvider;
  let ssoAdmin: string;
  let ssoAgent: string;

  // A tenant of its own, so turning SSO on changes nothing for the others.
  beforeAll(async () => {
    provider = await new MockOidcProvider({
      clientId: 'riskbound-dashboard',
      clientSecret: 'api-test-sso-secret',
      users: [
        { sub: 'u-dana', email: 'dana@example.com', name: 'Dana Reviewer' },
        { sub: 'u-ann', email: 'ann@example.com', name: 'Ann', groups: ['approvers'] },
        { sub: 'u-vic', email: 'vic@example.com', name: 'Vic', groups: ['staff'] },
      ],
    }).start();
    const [tenant] = await db.insert(tenants).values({ name: 'SSO Co' }).returning();
    const id = tenant!.id;
    await runWithTenant(id, async () => {
      const keys = app.get<ApiKeysService>(API_KEYS);
      ssoAdmin = (await keys.create(id, 'admin', 'admin')).key;
      ssoAgent = (await keys.create(id, 'agent', 'agent')).key;
      await app
        .get<AgentsService>(AGENTS)
        .register(id, { key: 'support-bot', name: 'Bot' });
      const policies = app.get<PolicyStore>(POLICY_STORE);
      const policy = await policies.create(id, REFUND_POLICY);
      await policies.activate(id, policy.version, 'test');
    });
  });

  afterAll(async () => {
    await provider.stop();
  });

  const settings = (requireSso: boolean) =>
    http('PUT', '/v1/sso/settings', {
      key: ssoAdmin,
      body: {
        login_name: 'sso-co',
        issuer: provider.issuer,
        client_id: 'riskbound-dashboard',
        client_secret_name: 'sso-co',
        require_sso: requireSso,
        // Dana has no group, and is an admin by the default.
        role_map: { approver: ['approvers'], viewer: ['staff'] },
        default_role: 'admin',
        actor: 'setup',
      },
    });

  // The dashboard's side of the round trip, with the browser step done by
  // the mock provider.
  async function signIn(sub = 'u-dana'): Promise<string> {
    const opaque = () => randomBytes(32).toString('base64url');
    const state = opaque();
    const nonce = opaque();
    const verifier = opaque();
    const start = await http('POST', '/v1/sso/sign-in/start', {
      body: {
        organisation: 'SSO-Co',
        redirect_uri: REDIRECT,
        state,
        nonce,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      },
    });
    expect(start.status).toBe(200);
    const back = provider.approve(start.body.authorizationUrl, sub);
    expect(back.searchParams.get('state')).toBe(state);
    const finish = await http('POST', '/v1/sso/sign-in/finish', {
      body: {
        organisation: 'sso-co',
        code: back.searchParams.get('code'),
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        nonce,
      },
    });
    expect(finish.status).toBe(200);
    expect(finish.body.person.subject).toBe(sub);
    return finish.body.token as string;
  }

  async function pendingApproval(): Promise<string> {
    const decision = await http('POST', '/v1/decisions', {
      key: ssoAgent,
      body: { agent: 'support-bot', tool: 'refund', params: REFUND(48_000) },
    });
    expect(decision.body.status).toBe('pending_approval');
    return decision.body.approval.id as string;
  }

  it('signs a person in, and their approval names them in the log', async () => {
    expect((await settings(false)).status).toBe(200);
    const token = await signIn();
    expect((await http('GET', '/v1/auth/key', { key: token })).body).toMatchObject({
      role: 'admin',
    });

    const approvalId = await pendingApproval();
    const resolved = await http('POST', `/v1/approvals/${approvalId}/resolve`, {
      key: token,
      // What the body claims does not matter for a signed-in person.
      body: { approve: true, resolved_by: 'someone else' },
    });
    expect(resolved.status).toBe(200);
    const [event] = await db
      .select()
      .from(events)
      .where(eq(events.type, 'approval.resolved'))
      .orderBy(desc(events.createdAt))
      .limit(1);
    expect(event!.payload).toMatchObject({
      approval_id: approvalId,
      resolved_by: 'Dana Reviewer <dana@example.com>',
      person: { issuer: provider.issuer, subject: 'u-dana', email: 'dana@example.com' },
    });
  });

  it('when required, turns off admin-key sign-in for people but not for machines', async () => {
    expect((await settings(true)).status).toBe(200);

    // The dashboard with an admin key: refused.
    const dashboard = await http('GET', '/v1/tenant', {
      key: ssoAdmin,
      headers: DASHBOARD,
    });
    expect(dashboard).toMatchObject({ status: 403, body: { code: 'sso_required' } });
    // A machine with the same key: still works.
    expect((await http('GET', '/v1/tenant', { key: ssoAdmin })).status).toBe(200);
    // A key cannot answer an approval, since that must name a person.
    const approvalId = await pendingApproval();
    const byKey = await http('POST', `/v1/approvals/${approvalId}/resolve`, {
      key: ssoAdmin,
      body: { approve: true, resolved_by: 'a script' },
    });
    expect(byKey).toMatchObject({ status: 403, body: { code: 'sso_required' } });

    const token = await signIn();
    expect(
      (await http('GET', '/v1/tenant', { key: token, headers: DASHBOARD })).status,
    ).toBe(200);
    const byPerson = await http('POST', `/v1/approvals/${approvalId}/resolve`, {
      key: token,
      body: { approve: false, resolved_by: 'ignored' },
    });
    expect(byPerson.status).toBe(200);
  });

  it('when required, lets only a signed-in person make keys', async () => {
    expect((await settings(true)).status).toBe(200);
    const byKey = await http('POST', '/v1/keys', {
      key: ssoAdmin,
      body: { name: 'bot' },
    });
    expect(byKey).toMatchObject({ status: 403, body: { code: 'sso_required' } });
    const gatewayByKey = await http('POST', '/v1/gateway-keys', {
      key: ssoAdmin,
      body: { name: 'gw', agents: ['support-bot'] },
    });
    expect(gatewayByKey).toMatchObject({ status: 403, body: { code: 'sso_required' } });

    const token = await signIn();
    const byPerson = await http('POST', '/v1/keys', {
      key: token,
      headers: DASHBOARD,
      body: { name: 'bot', actor: 'ignored' },
    });
    expect(byPerson.status).toBe(201);
    const [event] = await db
      .select()
      .from(events)
      .where(eq(events.type, 'api_key.created'))
      .orderBy(desc(events.createdAt))
      .limit(1);
    expect(event!.payload).toMatchObject({
      key_id: byPerson.body.id,
      actor: 'Dana Reviewer <dana@example.com>',
    });

    // A key may still revoke: that only takes access away.
    const revoked = await http('POST', `/v1/keys/${byPerson.body.id}/revoke`, {
      key: ssoAdmin,
      body: {},
    });
    expect(revoked.status).toBe(200);
  });

  it('ends the session at sign-out', async () => {
    const token = await signIn();
    expect((await http('POST', '/v1/sso/sign-out', { key: token })).body).toEqual({
      signedOut: true,
    });
    expect((await http('GET', '/v1/auth/key', { key: token })).status).toBe(401);
  });

  it('holds each person to their role, on every route', async () => {
    expect((await settings(false)).status).toBe(200);
    const viewer = await signIn('u-vic');
    const approver = await signIn('u-ann');
    const admin = await signIn('u-dana');
    const whoAmI = async (key: string) =>
      (await http('GET', '/v1/auth/key', { key })).body.person.role;
    expect([await whoAmI(viewer), await whoAmI(approver), await whoAmI(admin)]).toEqual([
      'viewer',
      'approver',
      'admin',
    ]);

    // A viewer reads, and may run a simulation, which records nothing.
    for (const path of [
      '/v1/tenant',
      '/v1/decisions',
      '/v1/approvals',
      '/v1/approvals/email',
      '/v1/policies',
      '/v1/agents',
      '/v1/runs',
      '/v1/standards',
      '/v1/events/verify',
      '/v1/sso',
    ]) {
      expect((await http('GET', path, { key: viewer })).status, path).toBe(200);
    }
    const simulate = {
      agent: 'support-bot',
      tool: 'refund',
      params: REFUND(100),
    };
    expect(
      (await http('POST', '/v1/policies/simulate', { key: viewer, body: simulate }))
        .status,
    ).toBe(200);

    // A viewer changes nothing, and does not see keys.
    const refused = async (
      key: string,
      method: 'GET' | 'POST' | 'PUT',
      path: string,
      body?: unknown,
    ) => {
      const res = await http(method, path, { key, body });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.body.code, `${method} ${path}`).toBe('role_required');
    };
    const approval = await pendingApproval();
    const changes: Array<['POST' | 'PUT' | 'GET', string, unknown?]> = [
      ['POST', `/v1/approvals/${approval}/resolve`, { approve: true, resolved_by: 'x' }],
      ['POST', '/v1/policies', { source: REFUND_POLICY }],
      ['POST', '/v1/policies/1/activate', { actor: 'x' }],
      ['POST', '/v1/kill-switch', { on: true, actor: 'x', reason: 'x' }],
      ['POST', '/v1/agents/support-bot/status', { status: 'paused', actor: 'x' }],
      ['POST', '/v1/keys', { name: 'k', role: 'agent' }],
      ['GET', '/v1/keys'],
      ['GET', '/v1/gateway-keys'],
      ['PUT', '/v1/runs/settings', { content_mode: 'store', actor: 'x' }],
      ['PUT', '/v1/alerts/rules', { rules: {}, actor: 'x' }],
      ['PUT', '/v1/alerts/email', { enabled: false, addresses: [], actor: 'x' }],
      ['PUT', '/v1/approvals/email', { enabled: false, addresses: [], actor: 'x' }],
      [
        'PUT',
        '/v1/sso/settings',
        { login_name: 'x', issuer: 'https://x.test', client_id: 'x', actor: 'x' },
      ],
      [
        'POST',
        '/v1/decisions',
        { agent: 'support-bot', tool: 'refund', params: REFUND(1) },
      ],
    ];
    for (const [method, path, body] of changes) await refused(viewer, method, path, body);

    // An approver answers the request, and is named. Nothing else changes.
    for (const [method, path, body] of changes.slice(1)) {
      await refused(approver, method, path, body);
    }
    const resolved = await http('POST', `/v1/approvals/${approval}/resolve`, {
      key: approver,
      body: { approve: true, resolved_by: 'someone else' },
    });
    expect(resolved.status).toBe(200);
    const [answered] = (await db.select().from(events))
      .filter((e) => e.type === 'approval.resolved' && e.payload.approval_id === approval)
      .map((e) => e.payload);
    expect(answered).toMatchObject({ resolved_by: 'Ann <ann@example.com>' });

    // An admin may do all of it. Reading keys stands for the rest.
    expect((await http('GET', '/v1/keys', { key: admin })).status).toBe(200);
    expect(
      (
        await http('POST', '/v1/policies', {
          key: admin,
          body: { source: REFUND_POLICY },
        })
      ).status,
    ).toBe(201);

    // The kill switch is still off, and anyone may sign out.
    expect((await http('GET', '/v1/tenant', { key: admin })).body.killSwitch).toBe(false);
    expect((await http('POST', '/v1/sso/sign-out', { key: viewer })).body).toEqual({
      signedOut: true,
    });
    expect((await http('GET', '/v1/tenant', { key: viewer })).status).toBe(401);
  });

  it('leaves admin keys as they were: no role applies to a key', async () => {
    expect((await http('GET', '/v1/keys', { key: ssoAdmin })).status).toBe(200);
    expect(
      (await http('GET', '/v1/auth/key', { key: ssoAdmin })).body,
    ).not.toHaveProperty('person');
  });

  it('signs a person in with SAML over HTTP, and refuses a forged answer', async () => {
    const saml = new MockSamlProvider({ users: [] });
    const ACS = 'https://dashboard.test/login/sso/saml';
    const SP = 'https://riskbound.test/saml/sso-co';
    const [tenant] = await db.insert(tenants).values({ name: 'SAML Co' }).returning();
    const samlAdmin = await runWithTenant(
      tenant!.id,
      async () =>
        (await app.get<ApiKeysService>(API_KEYS).create(tenant!.id, 'admin', 'admin'))
          .key,
    );
    const saved = await http('PUT', '/v1/sso/settings', {
      key: samlAdmin,
      body: {
        login_name: 'saml-co',
        protocol: 'saml',
        issuer: saml.entityId,
        client_id: SP,
        saml_entry_point: 'https://idp.test/sso',
        saml_idp_cert: saml.publicKeyPem,
        role_claim: 'groups',
        role_map: { viewer: ['staff'] },
        actor: 'setup',
      },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ protocol: 'saml', defaultRole: null });

    const opaque = () => randomBytes(32).toString('base64url');
    const start = async () =>
      (
        await http('POST', '/v1/sso/sign-in/start', {
          body: {
            organisation: 'saml-co',
            redirect_uri: REDIRECT,
            saml_redirect_uri: ACS,
            state: opaque(),
            nonce: opaque(),
            code_challenge: opaque(),
          },
        })
      ).body as { protocol: string; requestId: string; authorizationUrl: string };
    const finish = (samlResponse: string, requestId: string) =>
      http('POST', '/v1/sso/sign-in/saml/finish', {
        body: {
          organisation: 'saml-co',
          saml_response: samlResponse,
          request_id: requestId,
          redirect_uri: ACS,
        },
      });
    const user = { nameId: 'vic@example.com', attributes: { groups: ['staff'] } };

    const started = await start();
    expect(started.protocol).toBe('saml');
    const answer = saml.response({
      user,
      requestId: started.requestId,
      acsUrl: ACS,
      audience: SP,
    });
    const done = await finish(answer, started.requestId);
    expect(done.status).toBe(200);
    expect(done.body.person).toMatchObject({ email: 'vic@example.com', role: 'viewer' });

    // The session is a viewer's: it reads, and changes nothing.
    const token = done.body.token as string;
    expect((await http('GET', '/v1/tenant', { key: token })).status).toBe(200);
    const change = await http('POST', '/v1/kill-switch', {
      key: token,
      body: { on: true, actor: 'x', reason: 'x' },
    });
    expect(change.body).toMatchObject({ code: 'role_required' });

    // The same answer again, and one altered after signing: both refused.
    expect((await finish(answer, started.requestId)).status).toBe(401);
    const again = await start();
    const forged = saml.response({
      user,
      requestId: again.requestId,
      acsUrl: ACS,
      audience: SP,
      tamper: (xml) => xml.replace('>staff<', '>admins<'),
    });
    expect((await finish(forged, again.requestId)).status).toBe(401);
  });

  it('shows the settings, but never the secret', async () => {
    const res = await http('GET', '/v1/sso', { key: ssoAdmin });
    expect(res.body).toMatchObject({ configured: true, clientSecretFound: true });
    expect(JSON.stringify(res.body)).not.toContain('api-test-sso-secret');
  });
});
