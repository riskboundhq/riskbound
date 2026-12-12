// Features a server under test may not have, such as the Enterprise ones
// on a Community server. Each test looks for its route first and skips,
// with the reason in the report, when the server does not have it.
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { api, hasFeature, hasRoute, serverEdition, type Api } from '../src/api';
import { createRiskbound } from '@riskbound/sdk';
import { createTenant, REPO_DIR, RUN_DIR } from '../src/stack';
import {
  apiUrl,
  evidencePublicKeyFile,
  isLocal,
  tenant,
  type Tenant,
} from '../src/target';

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
  const frameworks: Array<{ id: string }> = Array.isArray(list)
    ? list
    : (list.frameworks ?? []);
  expect(frameworks.length).toBeGreaterThan(0);
  const id = frameworks[0]!.id;

  const report = await admin.raw('GET', `/v1/standards/${encodeURIComponent(id)}`);
  expect(report.status).toBe(200);
  // An unknown framework is a 404, not an empty pass.
  expect((await admin.raw('GET', '/v1/standards/no-such-framework')).status).toBe(404);

  const exported = await admin.raw(
    'GET',
    `/v1/standards/${encodeURIComponent(id)}/export`,
  );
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

test('first run: a new organisation gets from nothing to a checked action in the dashboard', async ({
  page,
}) => {
  test.skip(!isLocal, "Making an organisation is a person's job on a shared server");
  // A new organisation with nothing in it: no agent, no key, no policy.
  const name = `E2E First Run ${t.runId}`;
  const made = createTenant([name]);
  expect(made.code, made.stderr).toBe(0);
  const adminKey = /Admin key: (\S+)/.exec(made.stdout)![1]!;
  const fresh = api(adminKey);
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByText('Sign in with an admin API key').click();
  await page.getByLabel('Your name').fill('E2E Newcomer');
  await page.getByLabel('Admin API key').fill(adminKey);
  await page.getByRole('button', { name: 'Sign in with the key' }).click();
  await expect(page).not.toHaveURL(/\/login/);

  // The Overview says what to do, and nothing is done yet.
  const box = page.getByTestId('get-started');
  await expect(box).toBeVisible();
  await expect(page.getByTestId('first-run-1')).toContainText('to do');
  await expect(page.getByTestId('first-run-2')).toContainText('to do');

  // Step 1: the agent and its key, shown once.
  await page
    .getByTestId('first-run-1')
    .getByRole('button', { name: 'Make agent key' })
    .click();
  const agentKey = (await page.getByTestId('new-key').textContent())!.trim();
  expect(agentKey).toMatch(/^rb_agent_/);
  const agents: Array<{ key: string }> = await fresh.get('/v1/agents');
  expect(agents.map((a) => a.key)).toEqual(['support-bot']);

  // Step 2: the starter policy, live, and what it answers for three samples.
  await page
    .getByTestId('first-run-2')
    .getByRole('button', { name: 'Load starter policy' })
    .click();
  await expect(page.getByTestId('first-run-2')).toContainText('done');
  await page.getByRole('button', { name: 'Try three sample refunds' }).click();
  const samples = page.getByTestId('sample-checks');
  await expect(samples).toContainText('refund-small');
  await expect(samples).toContainText('refund-needs-approval');
  await expect(samples).toContainText('refund-hard-cap');
  // The samples were only tried: nothing was recorded.
  expect(await fresh.get('/v1/decisions?limit=5')).toEqual([]);

  // Step 3 names the address agent code should use.
  await expect(page.getByTestId('first-run-exports')).toContainText(
    `RISKBOUND_URL=${apiUrl}`,
  );
  if (process.env.E2E_SHOTS) {
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/first-run.png`,
      fullPage: true,
    });
  }

  // The agent's own code, with the key from step 1.
  const refund = createRiskbound({ apiKey: agentKey, baseUrl: apiUrl }).guard('refund', {
    agent: 'support-bot',
  });
  const result = await refund(
    { order_id: 'first', amount_minor: 4000, currency: 'USD' },
    () => 'done',
  );
  expect(result).toMatchObject({ ran: true, outcome: 'allow' });

  // With one action checked, the box is gone and the decision is listed.
  await page.reload();
  await expect(page.getByText('refund-small').first()).toBeVisible();
  await expect(page.getByTestId('get-started')).toHaveCount(0);

  // A second agent, from the Agents page.
  await page.goto('/agents');
  await page.getByTestId('add-agent').getByRole('button', { name: 'Add agent' }).click();
  await page.getByLabel('Name in code').fill('billing-bot');
  await page.getByLabel('Daily spending cap (USD)').fill('250');
  await page.getByLabel('Actions a minute').fill('20');
  await page.getByRole('button', { name: 'Add agent' }).last().click();
  await expect(page.getByTestId('agent-added')).toContainText('billing-bot');
  const after: Array<{
    key: string;
    dailySpendCapMinor: number | null;
    ratePerMinute: number | null;
  }> = await fresh.get('/v1/agents');
  expect(after.find((a) => a.key === 'billing-bot')).toMatchObject({
    dailySpendCapMinor: 25_000,
    ratePerMinute: 20,
  });
  if (process.env.E2E_SHOTS) {
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/agents-add.png`,
      fullPage: true,
    });
  }
});

test('SSO: an admin sets up sign-in on the settings page', async ({ page }) => {
  test.skip(
    !(await hasFeature(admin, 'sso', '/v1/sso')),
    'SSO is Enterprise, and this server runs without it',
  );

  await page.goto('/login');
  await page.getByText('Sign in with an admin API key').click();
  await page.getByLabel('Your name').fill('E2E Admin');
  await page.getByLabel('Admin API key').fill(t.adminKey);
  await page.getByRole('button', { name: 'Sign in with the key' }).click();
  await expect(page).not.toHaveURL(/\/login/);

  // The link is offered to an admin on a server that runs SSO.
  await page.getByRole('link', { name: 'Single sign-on' }).click();
  await expect(page).toHaveURL(/\/settings\/sign-in/);

  const loginName = `e2e-${t.runId}`.toLowerCase();
  // A directory name holds commas. It is one group, not three.
  const adminGroup = 'CN=Riskbound Admins,OU=Groups,DC=example';
  await page.locator('#sso-login-name').fill(loginName);
  await page.locator('#sso-oidc-issuer').fill('https://idp.example.com');
  await page.locator('#sso-oidc-client').fill('riskbound-e2e');

  // With no admin group the page warns, and asks before it saves.
  await expect(page.getByTestId('sso-no-admin')).toBeVisible();
  await page.locator('#sso-role-admin').fill(adminGroup);
  await expect(page.getByTestId('sso-no-admin')).toHaveCount(0);
  await page.locator('#sso-role-viewer').fill('viewers\nreaders');
  await page.locator('#sso-domains').fill('example.com');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('sso-saved')).toContainText(loginName);

  const saved = (await admin.raw('GET', '/v1/sso')).body as {
    configured: boolean;
    loginName: string;
    requireSso: boolean;
    roleMap: Record<string, string[]>;
    allowedDomains: string[];
  };
  expect(saved.configured).toBe(true);
  expect(saved.loginName).toBe(loginName);
  expect(saved.roleMap.admin).toEqual([adminGroup]);
  expect(saved.roleMap.viewer).toEqual(['viewers', 'readers']);
  expect(saved.allowedDomains).toEqual(['example.com']);
  // Saving never requires SSO: that is its own switch, and it asks first.
  expect(saved.requireSso).toBe(false);
  await expect(page.getByTestId('sso-require-state')).toBeVisible();

  // The saved groups come back one on each line after a reload.
  await page.reload();
  await expect(page.locator('#sso-role-admin')).toHaveValue(adminGroup);
});

test('Community: Enterprise routes answer 402 with a clear message', async () => {
  const edition = await serverEdition();
  test.skip(edition?.edition !== 'community', 'Runs only against a Community server');

  for (const path of ['/v1/insure/exposure', '/v1/insure/pack', '/v1/sso']) {
    const res = await admin.raw('GET', path);
    expect(res.status, path).toBe(402);
    expect((res.body as { message?: string }).message).toMatch(
      /part of Riskbound Enterprise/,
    );
  }
  const seal = await admin.raw('POST', '/v1/events/seal');
  expect(seal.status).toBe(402);
});

test('gateway keys: only a gateway key may claim a decision came through the gateway', async () => {
  test.skip(
    !(await hasRoute(admin, '/v1/gateway-keys')),
    'No /v1/gateway-keys on this server',
  );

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
