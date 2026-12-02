import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COMPOSE_TEXT } from '../src/commands/stack.ts';
import { generateSecrets, parseEnv, renderEnv } from '../src/install.ts';

// Checks on deploy/local/docker-compose.yml, the file the CLI carries.

describe('the local compose file', () => {
  it('is the one in deploy/local', () => {
    const onDisk = readFileSync(new URL('../../deploy/local/docker-compose.yml', import.meta.url), 'utf8');
    expect(COMPOSE_TEXT).toBe(onDisk);
  });

  it('binds every published port to 127.0.0.1', () => {
    const ports = [...COMPOSE_TEXT.matchAll(/^\s+- ['"]?([^'"\n]*:\d+)['"]?$/gm)]
      .map((m) => m[1]!)
      .filter((p) => /:\d+$/.test(p) && !p.startsWith('./'));
    expect(ports.length).toBe(3);
    for (const p of ports) expect(p.startsWith('127.0.0.1:')).toBe(true);
  });

  it('runs the API in self-host mode with signed evidence', () => {
    expect(COMPOSE_TEXT).toMatch(/RISKBOUND_MODE: self_host/);
    expect(COMPOSE_TEXT).toMatch(/EVIDENCE_SIGNER: local/);
  });

  it('takes the image owner from settings', () => {
    for (const part of ['api', 'dashboard', 'gateway']) {
      expect(COMPOSE_TEXT).toContain(`/\${RISKBOUND_IMAGE_OWNER`);
      expect(COMPOSE_TEXT).toContain(`riskbound-${part}:\${RISKBOUND_VERSION:-latest}`);
    }
  });

  it('needs no variable that the CLI does not write', () => {
    const written = parseEnv(renderEnv(
      {
        version: 1,
        registry: 'ghcr.io',
        imageOwner: 'x',
        imageTag: 'y',
        projectName: 'p',
        apiPort: 1,
        dashboardPort: 2,
        gatewayPort: 3,
        gateway: false,
        started: false,
      },
      generateSecrets().secrets,
    ));
    // Variables used without a default (${NAME}, ${NAME:?...}) must be in .env.
    const required = [...COMPOSE_TEXT.matchAll(/\$\{([A-Z_]+)(:\?[^}]*)?\}/g)].map((m) => m[1]!);
    for (const name of new Set(required)) expect(written[name], name).toBeDefined();
  });

  it('keeps the owner password and the session secret out of the API', () => {
    const api = COMPOSE_TEXT.slice(COMPOSE_TEXT.indexOf('\n  api:\n'), COMPOSE_TEXT.indexOf('\n  dashboard:'))
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(api).not.toContain('env_file');
    expect(api).not.toContain('POSTGRES_PASSWORD');
    expect(api).not.toContain('DASHBOARD_SESSION_SECRET');
  });
});
