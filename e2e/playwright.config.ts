import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { apiUrl } from './src/target';

// One worker, in order: the flows share one tenant and build on each other
// (a policy, then decisions, then the evidence of them). The setup project
// makes the tenant and its policy; the others need only that, so a failure
// in one does not hide the results of the rest.
const dashboardPort = Number(process.env.E2E_DASHBOARD_PORT ?? 13210);
const dashboardUrl = process.env.E2E_DASHBOARD_URL ?? `http://localhost:${dashboardPort}`;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: dashboardUrl,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /tenant\.setup\.ts/ },
    {
      name: 'core',
      testMatch: /core\.spec\.ts/,
      dependencies: ['setup'],
      use: { ...devices['Desktop Chrome'] },
    },
    { name: 'gateway', testMatch: /gateway\.spec\.ts/, dependencies: ['setup'] },
    { name: 'optional', testMatch: /optional\.spec\.ts/, dependencies: ['setup'] },
    // Takes the README's screenshots. Skips itself unless asked to run.
    {
      name: 'readme',
      testMatch: /readme-shots\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  // The real dashboard, built by src/run.ts, pointed at the API under test.
  // Skipped when E2E_DASHBOARD_URL names one that is already running.
  webServer: process.env.E2E_DASHBOARD_URL
    ? undefined
    : {
        command: `npx next start -p ${dashboardPort}`,
        cwd: resolve(__dirname, '../dashboard'),
        url: `${dashboardUrl}/login`,
        reuseExistingServer: false,
        timeout: 60_000,
        stdout: 'ignore',
        stderr: 'pipe',
        env: {
          NODE_ENV: 'production',
          RISKBOUND_API_URL: apiUrl,
          DASHBOARD_SESSION_SECRET: randomBytes(36).toString('base64'),
        },
      },
});
