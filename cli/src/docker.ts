import { CliError, type RunOptions, type RunResult, type Runner } from './context.ts';
import type { Install } from './install.ts';

// Docker checks and docker compose calls for one install.

export const SERVICES = ['api', 'dashboard', 'gateway', 'postgres', 'redis'] as const;

// Fails with a message that says what to do when Docker is missing, not
// running, or too old to have the compose plugin.
export async function checkDocker(run: Runner): Promise<void> {
  const version = await run('docker', ['version', '--format', '{{.Server.Version}}']);
  if (version.code === 127) {
    throw new CliError(
      [
        'Docker is not installed, or `docker` is not on your PATH.',
        'Riskbound runs in Docker. Install Docker Desktop (macOS, Windows) or',
        'Docker Engine (Linux): https://docs.docker.com/get-docker/',
      ].join('\n'),
    );
  }
  if (version.code !== 0) {
    const detail = version.stderr.trim().split('\n')[0] ?? '';
    const denied = /permission denied/i.test(version.stderr);
    throw new CliError(
      [
        denied
          ? 'Docker is installed, but this user may not talk to the Docker daemon.'
          : 'Docker is installed but not running.',
        denied
          ? 'On Linux, add yourself to the docker group, then log in again: sudo usermod -aG docker $USER'
          : 'Start Docker Desktop, or on Linux: sudo systemctl start docker. Then try again.',
        ...(detail ? [`Docker said: ${detail}`] : []),
      ].join('\n'),
    );
  }
  const compose = await run('docker', ['compose', 'version', '--short']);
  if (compose.code !== 0) {
    throw new CliError(
      [
        'Docker Compose v2 is missing (`docker compose` did not run).',
        'It comes with Docker Desktop. On Linux install the docker-compose-plugin package.',
      ].join('\n'),
    );
  }
}

export class Compose {
  constructor(
    private readonly run: Runner,
    private readonly install: Install,
  ) {}

  // The project, env file and compose file are always given, so the
  // commands work from any folder.
  args(rest: string[], profiles: string[] = []): string[] {
    const { layout, config } = this.install;
    return [
      'compose',
      '--project-name',
      config.projectName,
      '--project-directory',
      layout.dir,
      '--env-file',
      layout.env,
      '-f',
      layout.compose,
      ...profiles.flatMap((p) => ['--profile', p]),
      ...rest,
    ];
  }

  // The profiles of the long-running services in use.
  get profiles(): string[] {
    return this.install.config.gateway ? ['gateway'] : [];
  }

  exec(rest: string[], opts: RunOptions & { profiles?: string[] } = {}): Promise<RunResult> {
    return this.run('docker', this.args(rest, opts.profiles ?? this.profiles), {
      ...opts,
      cwd: this.install.layout.dir,
    });
  }

  // Runs and fails with the command's own output when it fails.
  async must(rest: string[], what: string, opts: RunOptions & { profiles?: string[] } = {}): Promise<RunResult> {
    const result = await this.exec(rest, opts);
    if (result.code !== 0) {
      const detail = `${result.stderr}\n${result.stdout}`.trim();
      throw new CliError(`${what} failed.${detail ? `\n${detail}` : ''}`);
    }
    return result;
  }

  images(): string[] {
    const { registry, imageOwner, imageTag } = this.install.config;
    const parts = ['api', 'dashboard', ...(this.install.config.gateway ? ['gateway'] : [])];
    return parts.map((p) => `${registry}/${imageOwner}/riskbound-${p}:${imageTag}`);
  }
}

export interface ServiceState {
  service: string;
  state: string;
  health: string;
}

// `docker compose ps --format json` prints one object per line in newer
// versions and one array in older ones. Both are read here.
export function parsePs(text: string): ServiceState[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const rows: Record<string, unknown>[] = trimmed.startsWith('[')
    ? (JSON.parse(trimmed) as Record<string, unknown>[])
    : trimmed.split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  return rows.map((r) => ({
    service: String(r.Service ?? r.Name ?? ''),
    state: String(r.State ?? ''),
    health: String(r.Health ?? ''),
  }));
}
