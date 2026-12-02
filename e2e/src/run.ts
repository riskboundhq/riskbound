// `npm run e2e`: build, start the stack, run every test, tear it all down.
//
//   npm run e2e                 the whole thing, against a local stack
//   npm run e2e -- --grep gate  extra arguments go to `playwright test`
//   npm run stack:up            start the stack and leave it running
//   npm run stack:down          stop it and delete its volumes
//
// With E2E_API_URL set (staging, later), no stack is started: the tests
// run against that URL with E2E_ADMIN_KEY. See README.md.
//
// Environment:
//   E2E_SKIP_BUILD=1   reuse the images from the last run
//   E2E_KEEP=1         leave the stack running after the tests
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { API_PORT, E2E_DIR, REPO_DIR, RUN_DIR, buildImages, down, logs, up, writeRunDir } from './stack';

function sh(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): number {
  const r = spawnSync(command, args, { cwd, stdio: 'inherit', env });
  if (r.error) throw r.error;
  return r.status ?? 1;
}

function mustSh(command: string, args: string[], cwd: string): void {
  const code = sh(command, args, cwd);
  if (code !== 0) throw new Error(`${command} ${args.join(' ')} failed in ${cwd} (exit ${code})`);
}

// The SDK the tests import, and the dashboard the browser tests sign in to.
function buildLocalPackages(): void {
  const sdk = join(REPO_DIR, 'sdk');
  if (!existsSync(join(sdk, 'node_modules'))) mustSh('npm', ['ci', '--no-audit', '--no-fund'], sdk);
  mustSh('npm', ['run', 'build'], sdk);

  if (process.env.E2E_DASHBOARD_URL) return;
  const dashboard = join(REPO_DIR, 'dashboard');
  if (!existsSync(join(dashboard, 'node_modules'))) {
    mustSh('npm', ['ci', '--no-audit', '--no-fund'], dashboard);
  }
  if (process.env.E2E_SKIP_BUILD !== '1' || !existsSync(join(dashboard, '.next', 'BUILD_ID'))) {
    console.log('[e2e] Building the dashboard');
    // With E2E_EE=0 the dashboard is the Community one too: no Enterprise
    // pages copied in from ee/dashboard (docs/adr/0018).
    if (process.env.E2E_EE === '0') process.env.RISKBOUND_DASHBOARD_EE = '0';
    mustSh('npm', ['run', 'build'], dashboard);
  }
}

function main(): number {
  const args = process.argv.slice(2);
  if (args[0] === '--down') {
    down();
    return 0;
  }
  const remote = Boolean(process.env.E2E_API_URL);
  const keep = process.env.E2E_KEEP === '1' || args[0] === '--up';

  if (remote) {
    if (!process.env.E2E_ADMIN_KEY) {
      console.error('E2E_API_URL is set, so E2E_ADMIN_KEY must be too');
      return 2;
    }
    console.log(`[e2e] Remote mode: ${process.env.E2E_API_URL}. No stack is started.`);
  }

  buildLocalPackages();

  let code = 1;
  try {
    if (!remote) {
      // A stack left over from an interrupted run would hold the ports.
      down();
      rmSync(RUN_DIR, { recursive: true, force: true });
      if (process.env.E2E_SKIP_BUILD !== '1') buildImages();
      writeRunDir();
      up();
      console.log(`[e2e] API ready on http://127.0.0.1:${API_PORT}`);
      if (args[0] === '--up') {
        console.log('[e2e] Left running. Stop it with: npm run stack:down');
        return 0;
      }
    }
    code = sh('npx', ['playwright', 'test', ...args], E2E_DIR);
    if (code !== 0 && !remote) {
      console.log('\n[e2e] Last API logs:\n' + logs('api', 80));
    }
    return code;
  } finally {
    if (!remote && !keep) down();
    else if (!remote) console.log('[e2e] E2E_KEEP=1: the stack is still running. npm run stack:down stops it.');
  }
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(`[e2e] ${(err as Error).message}`);
  process.exitCode = 1;
}
