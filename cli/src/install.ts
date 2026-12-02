import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CliError } from './context.ts';

// The install folder: where it is, what is in it, and how its files are
// written. ~/.riskbound/ by default, ./riskbound/ with `init --here`.

export interface Layout {
  dir: string;
  compose: string;
  env: string;
  config: string;
  credentials: string;
  publicKey: string;
  gatewayConfig: string;
}

export function layoutOf(dir: string): Layout {
  return {
    dir,
    compose: join(dir, 'docker-compose.yml'),
    env: join(dir, '.env'),
    config: join(dir, 'config.json'),
    credentials: join(dir, 'credentials'),
    publicKey: join(dir, 'evidence-public.pem'),
    gatewayConfig: join(dir, 'gateway.json'),
  };
}

export function defaultDir(home: string): string {
  return join(home, '.riskbound');
}

// Which install a command works on. In order: --dir, RISKBOUND_HOME, a
// ./riskbound/ made with `init --here`, then ~/.riskbound/.
export function findDir(opts: {
  dirFlag?: string;
  env: Record<string, string | undefined>;
  cwd: string;
  home: string;
}): string {
  if (opts.dirFlag) return resolve(opts.cwd, opts.dirFlag);
  if (opts.env.RISKBOUND_HOME) return resolve(opts.cwd, opts.env.RISKBOUND_HOME);
  const here = join(opts.cwd, 'riskbound');
  if (existsSync(join(here, 'config.json'))) return here;
  return defaultDir(opts.home);
}

// Settings that are not secret. Kept in config.json and copied into .env,
// which is what docker compose reads.
export interface Config {
  version: 1;
  // Images are <registry>/<imageOwner>/riskbound-<part>:<imageTag>.
  registry: string;
  imageOwner: string;
  imageTag: string;
  // Keeps the containers and volumes of two installs apart.
  projectName: string;
  apiPort: number;
  dashboardPort: number;
  gatewayPort: number;
  // Start the MCP gateway too. Set by `riskbound up --gateway`.
  gateway: boolean;
  // Set on the first start. Before it, a database volume with this
  // project's name belongs to something else, and is not used.
  started: boolean;
}

export interface Secrets {
  POSTGRES_PASSWORD: string;
  POSTGRES_APP_PASSWORD: string;
  REDIS_PASSWORD: string;
  DASHBOARD_SESSION_SECRET: string;
  EVIDENCE_SIGNING_KEY: string;
}

const SECRET_NAMES: (keyof Secrets)[] = [
  'POSTGRES_PASSWORD',
  'POSTGRES_APP_PASSWORD',
  'REDIS_PASSWORD',
  'DASHBOARD_SESSION_SECRET',
  'EVIDENCE_SIGNING_KEY',
];

// The project name for an install. The default folder gets
// "riskbound-selfhost"; any other folder gets a name tied to its path, so two
// installs on one machine never share a database volume.
export function projectNameFor(dir: string, home: string): string {
  if (resolve(dir) === resolve(defaultDir(home))) return 'riskbound-selfhost';
  return `riskbound-${createHash('sha256').update(resolve(dir)).digest('hex').slice(0, 8)}`;
}

// Fresh secrets. The passwords are hex so they go into connection URLs
// without escaping. The evidence key is an Ed25519 private key, base64
// PKCS#8 DER, which the API accepts as EVIDENCE_SIGNING_KEY. Its public half
// is what `riskbound verify` checks exports against.
export function generateSecrets(): { secrets: Secrets; publicKeyPem: string } {
  const hex = () => randomBytes(32).toString('hex');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    secrets: {
      POSTGRES_PASSWORD: hex(),
      POSTGRES_APP_PASSWORD: hex(),
      REDIS_PASSWORD: hex(),
      DASHBOARD_SESSION_SECRET: hex(),
      EVIDENCE_SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    },
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

export function renderEnv(config: Config, secrets: Secrets): string {
  const lines = [
    '# Written by `riskbound`. Settings come from config.json; edit that and',
    '# run `riskbound upgrade` to apply. The secrets below were made by',
    '# `riskbound init`. Do not share this file.',
    `COMPOSE_PROJECT_NAME=${config.projectName}`,
    `RISKBOUND_REGISTRY=${config.registry}`,
    `RISKBOUND_IMAGE_OWNER=${config.imageOwner}`,
    `RISKBOUND_VERSION=${config.imageTag}`,
    `API_PORT=${config.apiPort}`,
    `DASHBOARD_PORT=${config.dashboardPort}`,
    `GATEWAY_PORT=${config.gatewayPort}`,
    '',
    ...SECRET_NAMES.map((name) => `${name}=${secrets[name]}`),
  ];
  return `${lines.join('\n')}\n`;
}

// Reads KEY=value lines. Enough for the files this CLI writes: no quotes,
// no multi-line values.
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    out[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return out;
}

export function secretsFromEnv(text: string): Secrets {
  const env = parseEnv(text);
  const missing = SECRET_NAMES.filter((n) => !env[n]);
  if (missing.length) {
    throw new CliError(`The .env file is missing ${missing.join(', ')}. It may have been edited by hand.`);
  }
  return Object.fromEntries(SECRET_NAMES.map((n) => [n, env[n]!])) as unknown as Secrets;
}

export function parseConfig(text: string, path: string): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new CliError(`${path} is not valid JSON.`);
  }
  const c = raw as Partial<Config>;
  const str = (v: unknown) => typeof v === 'string' && v.length > 0;
  const port = (v: unknown) => Number.isInteger(v) && (v as number) > 0 && (v as number) < 65536;
  if (
    c.version !== 1 ||
    !str(c.registry) ||
    !str(c.imageOwner) ||
    !str(c.imageTag) ||
    !str(c.projectName) ||
    !port(c.apiPort) ||
    !port(c.dashboardPort) ||
    !port(c.gatewayPort)
  ) {
    throw new CliError(`${path} is missing a setting or has a bad value.`);
  }
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(c.imageOwner!)) {
    throw new CliError(`imageOwner in ${path} must be a lowercase GitHub user or organisation name.`);
  }
  return { ...(c as Config), gateway: c.gateway === true, started: c.started === true };
}

// Writes a file only its owner can read, also when it already existed.
function writePrivate(path: string, text: string): void {
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export interface Install {
  layout: Layout;
  config: Config;
  secrets: Secrets;
}

export function loadInstall(dir: string): Install {
  const layout = layoutOf(dir);
  if (!existsSync(layout.config)) {
    throw new CliError(`Riskbound is not set up in ${dir}. Run \`riskbound init\` first.`);
  }
  if (!existsSync(layout.env)) {
    throw new CliError(`${layout.env} is missing. Run \`riskbound uninstall\`, then \`riskbound init\`.`);
  }
  return {
    layout,
    config: parseConfig(readFileSync(layout.config, 'utf8'), layout.config),
    secrets: secretsFromEnv(readFileSync(layout.env, 'utf8')),
  };
}

export function saveConfig(install: Install): void {
  writeFileSync(install.layout.config, `${JSON.stringify(install.config, null, 2)}\n`);
}

// Writes config.json, .env and the compose file. Secrets are kept as they are.
export function saveInstall(install: Install, composeText: string): void {
  mkdirSync(install.layout.dir, { recursive: true, mode: 0o700 });
  saveConfig(install);
  writePrivate(install.layout.env, renderEnv(install.config, install.secrets));
  writeFileSync(install.layout.compose, composeText);
}

// The admin key, saved once from the API's first start.
export interface Credentials {
  adminKey: string;
  savedAt: string;
}

export function readCredentials(layout: Layout): Credentials | null {
  if (!existsSync(layout.credentials)) return null;
  const env = parseEnv(readFileSync(layout.credentials, 'utf8'));
  const key = env.RISKBOUND_ADMIN_KEY;
  return key ? { adminKey: key, savedAt: env.SAVED_AT ?? '' } : null;
}

// KEY=value, so the file can also be sourced by a shell:
//   set -a; . ~/.riskbound/credentials; set +a
export function writeCredentials(layout: Layout, creds: Credentials): void {
  writePrivate(
    layout.credentials,
    [
      '# The first admin key of this Riskbound install. Keep it secret.',
      `RISKBOUND_ADMIN_KEY=${creds.adminKey}`,
      `SAVED_AT=${creds.savedAt}`,
      '',
    ].join('\n'),
  );
}
