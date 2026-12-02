import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  findDir,
  generateSecrets,
  layoutOf,
  parseConfig,
  parseEnv,
  projectNameFor,
  readCredentials,
  renderEnv,
  secretsFromEnv,
  writeCredentials,
  type Config,
} from '../src/install.ts';

const config: Config = {
  version: 1,
  registry: 'ghcr.io',
  imageOwner: 'acme',
  imageTag: '1.2.3',
  projectName: 'riskbound-selfhost',
  apiPort: 8000,
  dashboardPort: 3210,
  gatewayPort: 8310,
  gateway: false,
  started: false,
};

describe('secrets', () => {
  it('makes hex passwords and a working Ed25519 key pair', () => {
    const { secrets, publicKeyPem } = generateSecrets();
    for (const name of ['POSTGRES_PASSWORD', 'POSTGRES_APP_PASSWORD', 'REDIS_PASSWORD', 'DASHBOARD_SESSION_SECRET'] as const) {
      expect(secrets[name]).toMatch(/^[0-9a-f]{64}$/);
    }
    const privateKey = createPrivateKey({
      key: Buffer.from(secrets.EVIDENCE_SIGNING_KEY, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
    expect(privateKey.asymmetricKeyType).toBe('ed25519');
    const message = Buffer.from('event hash');
    expect(verify(null, message, createPublicKey(publicKeyPem), sign(null, message, privateKey))).toBe(true);
  });

  it('makes different secrets every time', () => {
    expect(generateSecrets().secrets.POSTGRES_PASSWORD).not.toBe(generateSecrets().secrets.POSTGRES_PASSWORD);
  });
});

describe('.env', () => {
  it('round-trips settings and secrets', () => {
    const { secrets } = generateSecrets();
    const text = renderEnv(config, secrets);
    const env = parseEnv(text);
    expect(env.RISKBOUND_IMAGE_OWNER).toBe('acme');
    expect(env.RISKBOUND_VERSION).toBe('1.2.3');
    expect(env.COMPOSE_PROJECT_NAME).toBe('riskbound-selfhost');
    expect(secretsFromEnv(text)).toEqual(secrets);
  });

  it('refuses a .env with a secret missing', () => {
    expect(() => secretsFromEnv('POSTGRES_PASSWORD=x\n')).toThrow(/missing POSTGRES_APP_PASSWORD/);
  });
});

describe('config.json', () => {
  it('reads a good file and defaults the flags', () => {
    const { gateway: _g, started: _s, ...old } = config;
    const parsed = parseConfig(JSON.stringify(old), 'config.json');
    expect(parsed.gateway).toBe(false);
    expect(parsed.started).toBe(false);
  });

  it('refuses bad values', () => {
    expect(() => parseConfig('{', 'c')).toThrow(/not valid JSON/);
    expect(() => parseConfig(JSON.stringify({ ...config, apiPort: 0 }), 'c')).toThrow(/bad value/);
    expect(() => parseConfig(JSON.stringify({ ...config, imageOwner: 'Acme Inc' }), 'c')).toThrow(/lowercase/);
  });
});

describe('where the install is', () => {
  it('gives the default folder its own project name and others a hashed one', () => {
    expect(projectNameFor('/home/a/.riskbound', '/home/a')).toBe('riskbound-selfhost');
    const other = projectNameFor('/work/riskbound', '/home/a');
    expect(other).toMatch(/^riskbound-[0-9a-f]{8}$/);
    expect(projectNameFor('/work2/riskbound', '/home/a')).not.toBe(other);
  });

  it('looks at --dir, then RISKBOUND_HOME, then ./riskbound, then ~/.riskbound', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'riskbound-find-'));
    const home = '/home/a';
    expect(findDir({ cwd, home, env: {} })).toBe('/home/a/.riskbound');
    mkdirSync(join(cwd, 'riskbound'));
    writeFileSync(join(cwd, 'riskbound', 'config.json'), '{}');
    expect(findDir({ cwd, home, env: {} })).toBe(join(cwd, 'riskbound'));
    expect(findDir({ cwd, home, env: { RISKBOUND_HOME: '/srv/rb' } })).toBe('/srv/rb');
    expect(findDir({ cwd, home, env: { RISKBOUND_HOME: '/srv/rb' }, dirFlag: 'x' })).toBe(join(cwd, 'x'));
  });
});

describe('credentials', () => {
  it('are written mode 600, also over an existing file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'riskbound-creds-'));
    const layout = layoutOf(dir);
    writeFileSync(layout.credentials, 'old', { mode: 0o644 });
    writeCredentials(layout, { adminKey: 'rb_admin_abc', savedAt: '2026-12-02T00:00:00Z' });
    expect(statSync(layout.credentials).mode & 0o777).toBe(0o600);
    expect(readCredentials(layout)).toEqual({ adminKey: 'rb_admin_abc', savedAt: '2026-12-02T00:00:00Z' });
  });

  it('are null when there are none', () => {
    expect(readCredentials(layoutOf(mkdtempSync(join(tmpdir(), 'riskbound-none-'))))).toBeNull();
  });
});
