import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import composeText from '../../../deploy/local/docker-compose.yml';
import { findAdminKey } from '../api.ts';
import { CliError, type Context } from '../context.ts';
import { checkDocker, Compose, parsePs, SERVICES } from '../docker.ts';
import {
  defaultDir,
  generateSecrets,
  layoutOf,
  loadInstall,
  projectNameFor,
  readCredentials,
  saveConfig,
  saveInstall,
  writeCredentials,
  type Config,
  type Install,
} from '../install.ts';

// init, up, down, status, logs, upgrade and uninstall: the commands that
// manage the install folder and the containers.

export const COMPOSE_TEXT: string = composeText;

// The GitHub organisation that publishes the images. Change it
// per install with `init --owner`, or in config.json.
const DEFAULT_IMAGE_OWNER = 'riskboundhq';

export interface InitOptions {
  here?: boolean;
  dir?: string;
  owner?: string;
  registry?: string;
  imageTag?: string;
  apiPort?: number;
  dashboardPort?: number;
  gatewayPort?: number;
}

export async function init(ctx: Context, opts: InitOptions): Promise<Install> {
  const dir = opts.dir
    ? resolve(ctx.cwd, opts.dir)
    : opts.here
      ? join(ctx.cwd, 'riskbound')
      : ctx.env.RISKBOUND_HOME
        ? resolve(ctx.cwd, ctx.env.RISKBOUND_HOME)
        : defaultDir(ctx.home);
  const layout = layoutOf(dir);
  if (existsSync(layout.config) || existsSync(layout.env)) {
    throw new CliError(
      [
        `Riskbound is already set up in ${dir}.`,
        'Run `riskbound up` to start it. To start over with new secrets and no data,',
        'run `riskbound uninstall` first.',
      ].join('\n'),
    );
  }
  const config: Config = {
    version: 1,
    registry: opts.registry ?? ctx.env.RISKBOUND_REGISTRY ?? 'ghcr.io',
    imageOwner: (opts.owner ?? ctx.env.RISKBOUND_IMAGE_OWNER ?? DEFAULT_IMAGE_OWNER).toLowerCase(),
    imageTag: opts.imageTag ?? ctx.env.RISKBOUND_VERSION ?? ctx.version,
    projectName: projectNameFor(dir, ctx.home),
    // The port every SDK sample and guide uses. An install made before 0.13
    // keeps the port in its config.json (8000).
    apiPort: opts.apiPort ?? 8200,
    dashboardPort: opts.dashboardPort ?? 3210,
    gatewayPort: opts.gatewayPort ?? 8310,
    gateway: false,
    started: false,
  };
  const { secrets, publicKeyPem } = generateSecrets();
  const install: Install = { layout, config, secrets };
  saveInstall(install, COMPOSE_TEXT);
  writeFileSync(layout.publicKey, publicKeyPem);

  ctx.io.out(`Set up Riskbound in ${dir}`);
  ctx.io.out(`  docker-compose.yml   the stack`);
  ctx.io.out(`  .env                 generated passwords and the evidence signing key (mode 600)`);
  ctx.io.out(`  config.json          images ${config.registry}/${config.imageOwner}/riskbound-*:${config.imageTag}, ports`);
  ctx.io.out(`  evidence-public.pem  the public key that \`riskbound verify\` checks exports with`);
  ctx.io.out('');
  ctx.io.out('Next: riskbound up');
  return install;
}

export interface UpOptions {
  dir: string;
  gateway?: boolean;
  pull?: boolean;
}

export async function up(ctx: Context, opts: UpOptions): Promise<void> {
  const install = loadInstall(opts.dir);
  if (opts.gateway && !install.config.gateway) {
    if (!existsSync(install.layout.gatewayConfig)) {
      throw new CliError(
        [
          `The gateway needs ${install.layout.gatewayConfig}, and there is none.`,
          'Write one for your tool server (see gateway/README.md in the Riskbound repository).',
          'Use http://api:8000 as riskbound.baseUrl and listen on 0.0.0.0, port 8310.',
        ].join('\n'),
      );
    }
    install.config.gateway = true;
    // Keep the compose file the user has; only upgrade replaces it.
    saveInstall(install, readFileSync(install.layout.compose, 'utf8'));
  }
  await checkDocker(ctx.run);
  await start(ctx, install, { pull: opts.pull !== false });
}

// Pulls, migrates, starts and waits for health, then makes sure there is an
// admin key and prints how to reach everything. Shared by up and upgrade.
async function start(ctx: Context, install: Install, opts: { pull: boolean }): Promise<void> {
  const compose = new Compose(ctx.run, install);
  const { config, layout } = install;

  if (opts.pull) {
    ctx.io.out('Pulling images...');
    const pulled = await compose.exec(['pull', '--quiet']);
    if (pulled.code !== 0) {
      const missing: string[] = [];
      for (const image of compose.images()) {
        const found = await ctx.run('docker', ['image', 'inspect', image]);
        if (found.code !== 0) missing.push(image);
      }
      if (missing.length) {
        throw new CliError(
          [
            'Could not pull the Riskbound images, and they are not on this machine:',
            ...missing.map((m) => `  ${m}`),
            `Check imageOwner and imageTag in ${layout.config}, and your network.`,
            pulled.stderr.trim(),
          ]
            .filter(Boolean)
            .join('\n'),
        );
      }
      ctx.io.err('Could not pull images. Using the ones already on this machine.');
    }
  }

  if (!config.started) {
    // A new install must not open a database another setup left behind:
    // its passwords would not match, and its data is not ours.
    const volume = `${config.projectName}_pgdata`;
    const existing = await ctx.run('docker', ['volume', 'inspect', volume]);
    if (existing.code === 0) {
      throw new CliError(
        [
          `A Docker volume named ${volume} already exists, from another setup.`,
          'This new install will not use it. Either set "projectName" in',
          `${layout.config} to another name, or, if that data is not needed,`,
          `remove it with: docker volume rm ${volume}`,
        ].join('\n'),
      );
    }
    config.started = true;
    saveConfig(install);
  }

  ctx.io.out('Starting Postgres and Redis...');
  await compose.must(['up', '--detach', '--wait', '--wait-timeout', '120', 'postgres', 'redis'], 'Starting Postgres and Redis');

  ctx.io.out('Applying database migrations...');
  await compose.must(['run', '--rm', '-T', 'migrate'], 'The migration', {
    profiles: [...compose.profiles, 'migrate'],
  });

  const parts = ['API', 'dashboard', ...(config.gateway ? ['gateway'] : [])];
  ctx.io.out(`Starting the ${parts.join(', ')} and waiting until healthy...`);
  const started = await compose.exec(['up', '--detach', '--wait', '--wait-timeout', '180', '--remove-orphans']);
  if (started.code !== 0) {
    const logs = await compose.exec(['logs', '--no-color', '--tail', '40', 'api']);
    throw new CliError(
      [
        'Riskbound did not become healthy.',
        started.stderr.trim(),
        'Last lines of the API log:',
        logs.stdout.trim(),
        'See more with: riskbound logs api',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }

  const fresh = await ensureAdminKey(ctx, install, compose);

  ctx.io.out('');
  ctx.io.out('Riskbound is running.');
  ctx.io.out(`  Dashboard  http://localhost:${config.dashboardPort}`);
  ctx.io.out(`  API        http://localhost:${config.apiPort}`);
  if (config.gateway) ctx.io.out(`  Gateway    http://localhost:${config.gatewayPort}`);
  const creds = readCredentials(layout);
  if (creds) {
    if (fresh) {
      ctx.io.out('');
      ctx.io.out(`  Admin key  ${creds.adminKey}`);
      ctx.io.out(`  Saved to ${layout.credentials} (mode 600). It is not shown again.`);
      ctx.io.out('  Sign in to the dashboard with it.');
    } else {
      ctx.io.out(`  Admin key  ${creds.adminKey.slice(0, 14)}... (in ${layout.credentials})`);
    }
  }
  if (fresh) {
    ctx.io.out('');
    ctx.io.out('Next: riskbound quickstart');
  }
}

// The admin key comes from the API's first start in self-host mode, which
// prints it once to the log. If the log has no key (a server from before
// self-host mode), the first tenant is made with create-tenant instead.
// Returns true when a key was saved just now.
async function ensureAdminKey(ctx: Context, install: Install, compose: Compose): Promise<boolean> {
  const { layout } = install;
  if (readCredentials(layout)) return false;

  let key: string | null = null;
  for (let attempt = 0; attempt < 15 && !key; attempt++) {
    if (attempt > 0) await ctx.sleep(1000);
    const logs = await compose.exec(['logs', '--no-color', '--no-log-prefix', 'api']);
    key = findAdminKey(logs.stdout);
  }

  if (!key) {
    // A self-host server that already made its tenant printed the key on an
    // earlier start. Making a second tenant would be wrong, so stop here.
    const setup = await setupState(ctx, install);
    if (setup?.mode === 'self_host') {
      throw new CliError(
        [
          `This install already has its tenant, but the admin key is not in ${layout.credentials}`,
          'and no longer in the API log. It was shown once and cannot be shown again.',
          'If you have it, save it there as RISKBOUND_ADMIN_KEY=<key>.',
          'Otherwise start over: riskbound uninstall, then riskbound init.',
        ].join('\n'),
      );
    }
    ctx.io.err('The API printed no admin key: this server has no self-host first run yet.');
    ctx.io.err('Making the first tenant with create-tenant instead.');
    const made = await compose.exec(
      ['run', '--rm', '-T', 'migrate', 'node', 'cli/scripts/create-tenant.js', '--name', 'Riskbound'],
      { profiles: [...compose.profiles, 'migrate'] },
    );
    if (made.code === 3) {
      throw new CliError(
        [
          `This install already has a tenant, but its admin key is not in ${layout.credentials}.`,
          'The key was shown once and cannot be shown again. If you have it, save it there as',
          'RISKBOUND_ADMIN_KEY=<key>. Otherwise start over: riskbound uninstall, then riskbound init.',
        ].join('\n'),
      );
    }
    key = findAdminKey(made.stdout);
    if (made.code !== 0 || !key) {
      throw new CliError(`Could not make the first admin key.\n${made.stderr.trim()}`);
    }
  }

  writeCredentials(layout, { adminKey: key, savedAt: new Date().toISOString() });
  return true;
}

// GET /v1/setup needs no key. Servers before self-host mode answer 404,
// which gives null.
async function setupState(ctx: Context, install: Install): Promise<{ mode: string } | null> {
  try {
    const res = await ctx.fetch(`http://127.0.0.1:${install.config.apiPort}/v1/setup`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    return (await res.json()) as { mode: string };
  } catch {
    return null;
  }
}

export async function down(ctx: Context, opts: { dir: string }): Promise<void> {
  const install = loadInstall(opts.dir);
  await checkDocker(ctx.run);
  // The gateway profile is always named, so a gateway started earlier stops too.
  await new Compose(ctx.run, install).must(['down', '--remove-orphans'], 'Stopping Riskbound', {
    profiles: ['gateway'],
  });
  ctx.io.out('Riskbound is stopped. Your data is kept. Start it again with: riskbound up');
}

export async function status(ctx: Context, opts: { dir: string }): Promise<boolean> {
  const install = loadInstall(opts.dir);
  await checkDocker(ctx.run);
  const ps = await new Compose(ctx.run, install).must(['ps', '--all', '--format', 'json'], 'Reading the status', {
    profiles: ['gateway'],
  });
  const rows = parsePs(ps.stdout).filter((r) => r.service !== 'migrate');
  ctx.io.out(`Install: ${install.layout.dir}`);
  ctx.io.out(
    `Images:  ${install.config.registry}/${install.config.imageOwner}/riskbound-*:${install.config.imageTag}`,
  );
  if (rows.length === 0) {
    ctx.io.out('Riskbound is not running. Start it with: riskbound up');
    return false;
  }
  ctx.io.out('');
  ctx.io.out(`${'SERVICE'.padEnd(11)}${'STATE'.padEnd(11)}HEALTH`);
  for (const r of rows) ctx.io.out(`${r.service.padEnd(11)}${r.state.padEnd(11)}${r.health || '-'}`);
  const healthy = rows.every((r) => r.state === 'running' && (r.health === '' || r.health === 'healthy'));
  ctx.io.out('');
  if (healthy) {
    ctx.io.out(`Dashboard  http://localhost:${install.config.dashboardPort}`);
    ctx.io.out(`API        http://localhost:${install.config.apiPort}`);
  } else {
    ctx.io.out('Not everything is healthy. See: riskbound logs <service>');
  }
  return healthy;
}

export async function logs(
  ctx: Context,
  opts: { dir: string; service?: string; follow?: boolean; tail?: string },
): Promise<number> {
  const install = loadInstall(opts.dir);
  if (opts.service && !(SERVICES as readonly string[]).includes(opts.service)) {
    throw new CliError(`Unknown service "${opts.service}". Use one of: ${SERVICES.join(', ')}.`, 2);
  }
  await checkDocker(ctx.run);
  const args = [
    'logs',
    ...(opts.follow ? ['--follow'] : []),
    '--tail',
    opts.tail ?? (opts.follow ? '50' : '200'),
    ...(opts.service ? [opts.service] : []),
  ];
  const result = await new Compose(ctx.run, install).exec(args, { inherit: true, profiles: ['gateway'] });
  return result.code;
}

export async function upgrade(
  ctx: Context,
  opts: { dir: string; imageTag?: string; pull?: boolean },
): Promise<void> {
  const install = loadInstall(opts.dir);
  await checkDocker(ctx.run);
  const before = install.config.imageTag;
  // "latest" stays "latest". A pinned install moves to the version of this
  // CLI, unless --version names another.
  const after = opts.imageTag ?? (before === 'latest' ? 'latest' : ctx.version);
  install.config.imageTag = after;
  // The compose file is replaced with the one this CLI carries.
  saveInstall(install, COMPOSE_TEXT);
  ctx.io.out(before === after ? `Upgrading images tagged ${after}.` : `Upgrading from ${before} to ${after}.`);
  await start(ctx, install, { pull: opts.pull !== false });
}

export async function uninstall(ctx: Context, opts: { dir: string; yes?: boolean }): Promise<boolean> {
  const install = loadInstall(opts.dir);
  const { layout } = install;
  if (!opts.yes) {
    ctx.io.out('This stops Riskbound and deletes all of its data:');
    ctx.io.out('  the database, including the evidence log, policies and keys');
    ctx.io.out(`  ${layout.dir}, including the admin key and the evidence signing key`);
    ctx.io.out('It cannot be undone. Export any evidence you need to keep first.');
    const answer = await ctx.io.ask('Type "delete" to go on: ');
    if (answer === null) {
      throw new CliError('No terminal to confirm on. Run `riskbound uninstall --yes` to delete without asking.', 2);
    }
    if (answer.trim() !== 'delete') {
      ctx.io.out('Nothing was deleted.');
      return false;
    }
  }
  // Fail closed: if the volumes cannot be removed, keep the folder too, so
  // the secrets that open them are not lost while the data stays behind.
  await checkDocker(ctx.run);
  await new Compose(ctx.run, install).must(['down', '--volumes', '--remove-orphans'], 'Removing the containers and data', {
    profiles: ['gateway', 'migrate'],
  });
  rmSync(layout.dir, { recursive: true, force: true });
  ctx.io.out(`Deleted the Riskbound containers, data volumes and ${layout.dir}.`);
  ctx.io.out('The images are still on this machine. Remove them with: docker image prune');
  ctx.io.out('The riskbound command itself is still installed. Remove it the way you installed it.');
  return true;
}
