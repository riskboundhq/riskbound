// Features a server under test may not have, such as the Enterprise ones
// on a Community server. Each test looks for its route first and skips,
// with the reason in the report, when the server does not have it.
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { api, hasFeature, hasRoute, serverEdition, type Api } from '../src/api';
import { REPO_DIR, RUN_DIR } from '../src/stack';
import { apiUrl, evidencePublicKeyFile, tenant, type Tenant } from '../src/target';

let t: Tenant;
let admin: Api;

test.beforeAll(() => {
  t = tenant();
  admin = api(t.adminKey);
});

// Runs one of the repo's standalone checkers, as an auditor would.
function runChecker(script: string, args: string[]) {
  return spawnSync(process.execPath, [join(REPO_DIR, 'scripts', script), ...args], {
    encoding: 'utf8',
  });
}

test('standards packs: list, report and a signed export that checks out', async () => {
  test.skip(!(await hasRoute(admin, '/v1/standards')), 'No /v1/standards on this server');

  const list = await admin.get('/v1/standards');
  const frameworks: Array<{ id: string }> = Array.isArray(list) ? list : (list.frameworks ?? []);
  expect(frameworks.length).toBeGreaterThan(0);
  const id = frameworks[0]!.id;

  const report = await admin.raw('GET', `/v1/standards/${encodeURIComponent(id)}`);
  expect(report.status).toBe(200);
  // An unknown framework is a 404, not an empty pass.
  expect((await admin.raw('GET', '/v1/standards/no-such-framework')).status).toBe(404);

  const exported = await admin.raw('GET', `/v1/standards/${encodeURIComponent(id)}/export`);
  expect(exported.status).toBe(200);
  const signed = exported.body as { pack?: unknown; signature?: unknown };
  expect(signed.pack).toBeTruthy();
  expect(signed.signature).toBeTruthy();

  // Check it with the repo's own checker, tied to a fresh evidence export.
  const keyFile = evidencePublicKeyFile();
  if (!keyFile) return;
  const packFile = join(RUN_DIR, `standards-${id}.json`);
  const evidenceFile = join(RUN_DIR, 'evidence-for-standards.jsonl');
  writeFileSync(packFile, exported.text);
  writeFileSync(evidenceFile, (await admin.raw('GET', '/v1/events/export')).text);
  const check = runChecker('verify-standards-pack.ts', [
    '--public-key',
    keyFile,
    '--evidence',
    evidenceFile,
    packFile,
  ]);
  expect(check.status, check.stdout + check.stderr).toBe(0);
});

test('insurer pack: exposure, an indicative price and a signed pack', async () => {
  test.skip(
    !(await hasFeature(admin, 'insure', '/v1/insure/exposure')),
    'Insure is Enterprise, and this server runs without it',
  );

  const exposure = await admin.raw('GET', '/v1/insure/exposure?window_days=30');
  expect(exposure.status).toBe(200);
  // The agent the earlier flows used shows up in the exposure.
  expect(exposure.text).toContain(t.agent);

  expect((await admin.raw('GET', '/v1/insure/price?window_days=30')).status).toBe(200);
  // Out-of-range windows are refused, not clamped.
  expect((await admin.raw('GET', '/v1/insure/exposure?window_days=0')).status).toBe(400);

  const pack = await admin.raw('GET', '/v1/insure/pack?download=1');
  expect(pack.status).toBe(200);
  const signed = pack.body as { pack?: unknown; signature?: { value?: string } | null };
  expect(signed.pack).toBeTruthy();
  // The server signs evidence, so the pack is signed too.
  expect(signed.signature?.value).toBeTruthy();
});

test('SSO: settings are readable and a sign-in for an unknown tenant fails closed', async () => {
  test.skip(
    !(await hasFeature(admin, 'sso', '/v1/sso')),
    'SSO is Enterprise, and this server runs without it',
  );

  const settings = await admin.raw('GET', '/v1/sso');
  expect(settings.status).toBe(200);

  // A well-formed sign-in for an organisation that does not exist: refused
  // because of who is asking, not because the request is malformed. The
  // redirect is not one this server allows, which it says first; either
  // way no session is opened.
  const opaque = () => randomBytes(32).toString('base64url');
  const start = await fetch(`${apiUrl}/v1/sso/sign-in/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-riskbound-client': 'dashboard' },
    body: JSON.stringify({
      organisation: `no-such-tenant-${t.runId}`,
      redirect_uri: 'https://dashboard.invalid/login/sso/callback',
      state: opaque(),
      nonce: opaque(),
      code_challenge: opaque(),
    }),
  });
  expect([400, 404]).toContain(start.status);
  const refusal = (await start.json()) as { message?: string };
  expect(refusal.message ?? '').toMatch(/redirect_uri|not found/);

  // The admin key still signs in to the dashboard while SSO is not
  // required. The core flow 4 already does this through the browser.
});

test('Community: Enterprise routes answer 402 with a clear message', async () => {
  const edition = await serverEdition();
  test.skip(edition?.edition !== 'community', 'Runs only against a Community server');

  for (const path of ['/v1/insure/exposure', '/v1/insure/pack', '/v1/sso']) {
    const res = await admin.raw('GET', path);
    expect(res.status, path).toBe(402);
    expect((res.body as { message?: string }).message).toMatch(/part of Riskbound Enterprise/);
  }
  const seal = await admin.raw('POST', '/v1/events/seal');
  expect(seal.status).toBe(402);
});

test('gateway keys: only a gateway key may claim a decision came through the gateway', async () => {
  test.skip(!(await hasRoute(admin, '/v1/gateway-keys')), 'No /v1/gateway-keys on this server');

  // The admin key says it is the gateway. It is not, so it is blocked and
  // recorded.
  const claimed = await admin.post('/v1/decisions', {
    agent: t.agent,
    tool: 'lookup_order',
    params: { order_id: `ord_${t.runId}_via` },
    via: 'gateway',
  });
  expect(claimed.outcome).toBe('block');
  expect(claimed.reasons).toContain('via_not_trusted');

  // A gateway key decides only for the agents it is bound to.
  const made = await admin.post('/v1/gateway-keys', {
    name: `e2e bound ${t.runId}`,
    agents: [t.agent],
  });
  const gateway = api(made.key);
  const ok = await gateway.post('/v1/decisions', {
    agent: t.agent,
    tool: 'lookup_order',
    params: { order_id: `ord_${t.runId}_via_ok` },
    via: 'gateway',
  });
  expect(ok.outcome).toBe('allow');
  const other = await gateway.raw('POST', '/v1/decisions', {
    agent: `someone-else-${t.runId}`,
    tool: 'lookup_order',
    params: {},
    via: 'gateway',
  });
  expect(other.status).toBe(403);

  // A gateway key is not an admin key.
  expect((await gateway.raw('GET', '/v1/approvals')).status).toBe(403);

  await admin.post(`/v1/gateway-keys/${made.id}/revoke`, { actor: 'E2E Security' });
  expect((await gateway.raw('GET', '/v1/auth/key')).status).toBe(401);
});

test('the evidence still verifies after every flow', async () => {
  const verify = await admin.get('/v1/events/verify');
  expect(verify).toMatchObject({ ok: true });
});
