// Starts and stops the real server stack for the tests.
//
// It does what the deploy workflow does on the server, on this machine:
// build the two images, write a .env next to a copy of
// deploy/docker-compose.deploy.yml, migrate, then up. Everything lives in
// e2e/.run, which plays the part of /opt/riskbound-<env> on the server.
//
// One file is added on top of the deploy compose file: compose.e2e.yml,
// which only mounts the stand-in tool server into the gateway container.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const E2E_DIR = resolve(__dirname, '..');
export const REPO_DIR = resolve(E2E_DIR, '..');
export const RUN_DIR = join(E2E_DIR, '.run');

// Host ports, away from the local dev ports (8200, 5440, 6390, 3210) and
// the server's (8000, 8310), so the suite can run next to both.
export const API_PORT = Number(process.env.E2E_API_PORT ?? 18000);
// Where the API hands a raised alert on a hosted service, so a receiver can
// email the organisation (docs/adr/0030). In the tests the receiver is a
// small server the alert test starts on this machine.
export const RECEIVER_PORT = Number(process.env.E2E_RECEIVER_PORT ?? 18990);
export const GATEWAY_PORT = Number(process.env.E2E_GATEWAY_PORT ?? 18310);
const PROJECT = process.env.E2E_COMPOSE_PROJECT ?? 'riskbound-e2e';

const API_IMAGE = 'riskbound-api';
const GATEWAY_IMAGE = 'riskbound-gateway';
const IMAGE_TAG = 'e2e';

export const PUBLIC_KEY_FILE = join(RUN_DIR, 'evidence-public.pem');

function run(
  command: string,
  args: string[],
  options: { cwd?: string; quiet?: boolean; input?: string } = {},
): SpawnSyncReturns<string> {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? REPO_DIR,
    encoding: 'utf8',
    input: options.input,
    stdio: options.quiet ? 'pipe' : ['pipe', 'inherit', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result;
}

function must(result: SpawnSyncReturns<string>, what: string): string {
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new Error(
      `${what} failed with exit code ${result.status}${detail ? `\n${detail}` : ''}`,
    );
  }
  return result.stdout ?? '';
}

// docker compose with the copied deploy file and the e2e override, from
// e2e/.run, which holds .env, gateway.json and gateway.env.
function compose(args: string[], options: { quiet?: boolean } = {}) {
  return run(
    'docker',
    ['compose', '-f', 'docker-compose.deploy.yml', '-f', 'compose.e2e.yml', ...args],
    { cwd: RUN_DIR, quiet: options.quiet },
  );
}

export function buildImages(): void {
  console.log('[e2e] Building the API image');
  must(
    run('docker', ['build', '-t', `${API_IMAGE}:${IMAGE_TAG}`, '.']),
    'API image build',
  );
  console.log('[e2e] Building the gateway image');
  must(
    run('docker', [
      'build',
      '-f',
      'deploy/gateway.Dockerfile',
      '-t',
      `${GATEWAY_IMAGE}:${IMAGE_TAG}`,
      '.',
    ]),
    'Gateway image build',
  );
}

const hex = () => randomBytes(32).toString('hex');

// The files the deploy workflow writes, with fresh secrets each run.
export function writeRunDir(): void {
  mkdirSync(RUN_DIR, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signingKey = privateKey
    .export({ type: 'pkcs8', format: 'der' })
    .toString('base64');
  writeFileSync(PUBLIC_KEY_FILE, publicKey.export({ type: 'spki', format: 'pem' }));

  const env = {
    COMPOSE_PROJECT_NAME: PROJECT,
    COMPOSE_PROFILES: '',
    API_IMAGE,
    GATEWAY_IMAGE,
    IMAGE_TAG,
    API_PORT: String(API_PORT),
    GATEWAY_PORT: String(GATEWAY_PORT),
    POSTGRES_PASSWORD: hex(),
    POSTGRES_APP_PASSWORD: hex(),
    REDIS_PASSWORD: hex(),
    EVIDENCE_SIGNER: 'local',
    EVIDENCE_SIGNING_KEY: signingKey,
    EVIDENCE_SEALER: 'none',
    SLACK_WEBHOOK_URL: '',
    SLACK_BOT_TOKEN: '',
    SLACK_SIGNING_SECRET: '',
    SSO_CLIENT_SECRETS: "''",
    SSO_REDIRECT_URIS: '',
    // Where the dashboard is, so people can sign in with a passkey
    // (docs/adr/0040).
    DASHBOARD_URL:
      process.env.E2E_DASHBOARD_URL ??
      `http://localhost:${Number(process.env.E2E_DASHBOARD_PORT ?? 13210)}`,
    // The Enterprise features in ee/ (docs/adr/0018). On unless E2E_EE=0,
    // which runs the same images as the Community edition. The images run
    // with NODE_ENV=production, so Enterprise needs a real licence
    // (docs/adr/0020): E2E_LICENSE, from the RISKBOUND_E2E_LICENSE secret.
    RISKBOUND_LICENSE: process.env.E2E_EE === '0' ? '' : e2eLicence(),
    // Makes this a server that hands alerts to a receiver, as the hosted
    // service is. The key is made for this run and opens nothing else.
    USAGE_ALERT_WEBHOOK_URL: `http://host.docker.internal:${RECEIVER_PORT}/notices`,
    RISKBOUND_OPERATOR_KEY: hex() + hex(),
    // Long enough that a slow browser step cannot let an approval expire.
    APPROVAL_TTL_SECONDS: '900',
  };
  writeFileSync(
    join(RUN_DIR, '.env'),
    Object.entries(env)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
  // The gateway starts later, from the gateway tests, once there is a
  // tenant and a key to put in its config. Compose still needs the files.
  writeFileSync(join(RUN_DIR, 'gateway.json'), '{}\n');
  writeFileSync(join(RUN_DIR, 'gateway.env'), '', { mode: 0o600 });

  copyFileSync(
    join(REPO_DIR, 'deploy', 'docker-compose.deploy.yml'),
    join(RUN_DIR, 'docker-compose.deploy.yml'),
  );
  copyFileSync(join(E2E_DIR, 'compose.e2e.yml'), join(RUN_DIR, 'compose.e2e.yml'));
  copyFileSync(
    join(E2E_DIR, 'tool-server', 'payments.mjs'),
    join(RUN_DIR, 'payments.mjs'),
  );
}

function e2eLicence(): string {
  const licence = process.env.E2E_LICENSE?.trim();
  if (!licence) {
    throw new Error(
      'The Enterprise e2e run needs an Enterprise licence in E2E_LICENSE (docs/adr/0020). Set E2E_EE=0 for Community only.',
    );
  }
  return licence;
}

export function up(): void {
  console.log('[e2e] Starting Postgres and Redis');
  must(
    compose(['up', '-d', '--wait', '--wait-timeout', '120', 'postgres', 'redis']),
    'compose up (data)',
  );
  // The `migrate` service runs as the table owner, as the deploy does.
  console.log('[e2e] Migrating');
  must(compose(['run', '--rm', '-T', 'migrate']), 'Migration');
  console.log('[e2e] Starting the API');
  must(
    compose(['up', '-d', '--wait', '--wait-timeout', '180', '--pull', 'never', 'api']),
    'compose up (api)',
  );
}

export function down(): void {
  if (!existsSync(join(RUN_DIR, 'docker-compose.deploy.yml'))) return;
  console.log('[e2e] Tearing the stack down');
  compose(['--profile', '*', 'down', '-v', '--remove-orphans', '--timeout', '5']);
}

export function logs(service: string, tail = 200): string {
  const r = compose(
    ['--profile', '*', 'logs', '--no-color', '--tail', String(tail), service],
    {
      quiet: true,
    },
  );
  return `${r.stdout ?? ''}${r.stderr ?? ''}`;
}

// The create-tenant command, run in the API image as docs/deployment.md
// says. Returns the exit code and output so tests can check refusals too.
export function createTenant(args: string[]): {
  code: number;
  stdout: string;
  stderr: string;
} {
  const r = compose(
    ['run', '--rm', '-T', 'api', 'node', 'cli/scripts/create-tenant.js', ...args],
    {
      quiet: true,
    },
  );
  return { code: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

// Writes the gateway's config and starts it, as the deploy does when
// GATEWAY_CONFIG_JSON is set.
export function startGateway(config: unknown, gatewayEnv: Record<string, string>): void {
  writeFileSync(join(RUN_DIR, 'gateway.json'), JSON.stringify(config, null, 2) + '\n');
  writeFileSync(
    join(RUN_DIR, 'gateway.env'),
    Object.entries(gatewayEnv)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
  must(
    compose([
      '--profile',
      'gateway',
      'up',
      '-d',
      '--wait',
      '--wait-timeout',
      '90',
      '--pull',
      'never',
      '--force-recreate',
      'gateway',
    ]),
    'compose up (gateway)',
  );
}

export function stopGateway(): void {
  compose(['--profile', 'gateway', 'rm', '-s', '-f', 'gateway'], { quiet: true });
}
