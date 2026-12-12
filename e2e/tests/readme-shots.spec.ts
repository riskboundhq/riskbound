// Takes the dashboard screenshots the README shows, with demo data in a
// tenant of its own. Not a test of anything: it runs only when
// E2E_README_SHOTS names a folder to write to.
//
//   cd e2e && npm run stack:up
//   E2E_README_SHOTS=/some/folder npx playwright test --project=readme
//   npm run stack:down
//
// Then turn each PNG into the .webp under docs/assets/.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { api } from '../src/api';
import { createTenant } from '../src/stack';
import { isLocal } from '../src/target';

const OUT = process.env.E2E_README_SHOTS;

// Refunds as in docs/use-case-refunds.md, credits with lower limits, each
// agent held to its own tool, and the screening template.
const POLICY = `
@id("refund-small")
permit (principal == Agent::"support-bot", action == Action::"act", resource == Tool::"refund")
when { context.amount_minor <= 10000 };

@id("refund-needs-approval")
permit (principal == Agent::"support-bot", action == Action::"act_with_approval", resource == Tool::"refund")
when { context.amount_minor <= 50000 };

@id("refund-hard-cap")
forbid (principal, action, resource == Tool::"refund")
when { context.amount_minor > 50000 };

@id("credit-small")
permit (principal == Agent::"billing-bot", action == Action::"act", resource == Tool::"credit")
when { context.amount_minor <= 5000 };

@id("credit-needs-approval")
permit (principal == Agent::"billing-bot", action == Action::"act_with_approval", resource == Tool::"credit")
when { context.amount_minor <= 25000 };

@id("credit-hard-cap")
forbid (principal, action, resource == Tool::"credit")
when { context.amount_minor > 25000 };

${readFileSync(join(__dirname, '..', '..', 'policies', 'screening', 'screening.cedar'), 'utf8')}
`;

test('README screenshots of the dashboard, with demo data', async ({ browser }) => {
  test.skip(!OUT, 'Set E2E_README_SHOTS to a folder to take the screenshots');
  test.skip(!isLocal, 'Needs a stack on this machine, to make a tenant of its own');

  // The plain name on a fresh stack. On one that already has it, a new one.
  let made = createTenant(['Acme Support']);
  if (made.code === 3)
    made = createTenant([`Acme Support ${Date.now().toString(36).slice(-4)}`]);
  expect(made.code, made.stderr).toBe(0);
  const adminKey = /Admin key: (\S+)/.exec(made.stdout)![1]!;
  const admin = api(adminKey);

  const stored = await admin.post('/v1/policies', {
    source: POLICY,
    note: 'Demo policy',
  });
  await admin.post(`/v1/policies/${stored.version}/activate`, { actor: 'Demo Admin' });

  // Two agents, each with limits, a run budget and a key of its own.
  const keys: Record<string, string> = {};
  for (const [key, name, cap] of [
    ['support-bot', 'Support bot', 200_000],
    ['billing-bot', 'Billing bot', 100_000],
  ] as const) {
    await admin.post('/v1/agents', {
      key,
      name,
      daily_spend_cap_minor: cap,
      rate_per_minute: 300,
    });
    await admin.raw('PUT', `/v1/agents/${key}/run-budget`, {
      max_actions: 200,
      max_spend_minor: cap,
      max_minutes: 60,
      actor: 'Demo Admin',
    });
    keys[key] = (
      await admin.post('/v1/keys', {
        name: `${key} key`,
        role: 'agent',
        agents: [key],
        actor: 'Demo Admin',
      })
    ).key;
  }
  await admin.raw('PUT', '/v1/keys/binding-rule', {
    bound_only: true,
    actor: 'Demo Admin',
  });

  // A day's work: most actions are routine, a few wait, a few are refused.
  const ask = async (agent: string, tool: string, amount: number, order: string) => {
    const decision = await api(keys[agent]!).post('/v1/decisions', {
      agent,
      tool,
      params: { order_id: order, amount_minor: amount, currency: 'USD' },
    });
    if (decision.outcome === 'allow') {
      await api(keys[agent]!).post(`/v1/decisions/${decision.id}/result`, {
        status: 'executed',
      });
    }
    return decision;
  };
  const small = [1800, 2400, 4000, 950, 6200, 3100, 7800, 1250, 5600, 8900, 2000, 4700];
  for (const [i, amount] of small.entries()) {
    await ask('support-bot', 'refund', amount, `ord_${4100 + i}`);
  }
  for (const [i, amount] of [1200, 3000, 800, 4500, 2500, 1900].entries()) {
    await ask('billing-bot', 'credit', amount, `acct_${880 + i}`);
  }
  await ask('support-bot', 'refund', 90_000, 'ord_4190');
  await ask('billing-bot', 'credit', 40_000, 'acct_901');
  // One approval a person already answered, and two still waiting.
  const answered = await ask('billing-bot', 'credit', 12_000, 'acct_902');
  const waiting: Array<{ id: string; decisionId: string }> =
    await admin.get('/v1/approvals');
  const first = waiting.find((a) => a.decisionId === answered.id);
  if (first) {
    await admin.post(`/v1/approvals/${first.id}/resolve`, {
      approve: true,
      resolved_by: 'Demo Admin',
      note: 'Checked with the account owner.',
    });
  }
  await ask('support-bot', 'refund', 48_000, 'ord_4203');
  await ask('support-bot', 'refund', 32_000, 'ord_4207');

  await admin.post('/v1/attack-tests', { actor: 'Demo Admin' });
  await admin.post('/v1/watch/scores', {});

  // 1440 by 900 at 1.25 gives the 1800 by 1125 the README images use.
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1.25,
    colorScheme: 'dark',
  });
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByText('Sign in with an admin API key').click();
  await page.getByLabel('Your name').fill('Demo Admin');
  await page.getByLabel('Admin API key').fill(adminKey);
  await page.getByRole('button', { name: 'Sign in with the key' }).click();
  await expect(page).not.toHaveURL(/\/login/);

  for (const [path, file] of [
    ['/', 'dashboard-overview'],
    ['/approvals', 'dashboard-approvals'],
    ['/watch/support-bot', 'dashboard-risk'],
  ] as const) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: join(OUT!, `${file}.png`) });
  }
  await context.close();
});
