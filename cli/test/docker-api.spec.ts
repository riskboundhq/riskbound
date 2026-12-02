import { describe, expect, it } from 'vitest';
import { Api, ApiError, findAdminKey } from '../src/api.ts';
import { checkDocker, parsePs } from '../src/docker.ts';
import { fake } from './fakes.ts';

describe('checkDocker', () => {
  it('says how to install Docker when it is missing', async () => {
    const f = fake({ docker: () => ({ code: 127 }) });
    await expect(checkDocker(f.ctx.run)).rejects.toThrow(/Docker is not installed/);
  });

  it('says to start Docker when the daemon is down', async () => {
    const f = fake({
      docker: (a) => (a[0] === 'version' ? { code: 1, stderr: 'Cannot connect to the Docker daemon' } : {}),
    });
    await expect(checkDocker(f.ctx.run)).rejects.toThrow(/not running[\s\S]*Cannot connect/);
  });

  it('names the docker group when access is denied', async () => {
    const f = fake({ docker: (a) => (a[0] === 'version' ? { code: 1, stderr: 'permission denied' } : {}) });
    await expect(checkDocker(f.ctx.run)).rejects.toThrow(/docker group/);
  });

  it('asks for Compose v2 when it is missing', async () => {
    const f = fake({ docker: (a) => (a[0] === 'compose' ? { code: 1 } : {}) });
    await expect(checkDocker(f.ctx.run)).rejects.toThrow(/Compose v2 is missing/);
  });

  it('passes when both answer', async () => {
    await expect(checkDocker(fake().ctx.run)).resolves.toBeUndefined();
  });
});

describe('parsePs', () => {
  it('reads one object per line and the older array form', () => {
    const line = '{"Service":"api","State":"running","Health":"healthy"}\n{"Service":"redis","State":"exited","Health":""}';
    expect(parsePs(line)).toEqual([
      { service: 'api', state: 'running', health: 'healthy' },
      { service: 'redis', state: 'exited', health: '' },
    ]);
    expect(parsePs('[{"Service":"api","State":"running","Health":"healthy"}]')).toHaveLength(1);
    expect(parsePs('')).toEqual([]);
  });
});

describe('findAdminKey', () => {
  it('finds the key in the self-host first-run banner', () => {
    const log = [
      'api-1  | Riskbound self-host: first run',
      'api-1  |   Admin key: rb_admin_Emuguh8mmJ6ejmzqS4tYIIZEBkHzR7bJ',
      'api-1  | Store it now.',
    ].join('\n');
    expect(findAdminKey(log)).toBe('rb_admin_Emuguh8mmJ6ejmzqS4tYIIZEBkHzR7bJ');
  });

  it('finds the key in create-tenant output, and takes the last one', () => {
    const out = 'Admin key: rb_admin_aaaaaaaaaaaaaaaaaaaaaaaa\nAdmin key: rb_admin_bbbbbbbbbbbbbbbbbbbbbbbb\n';
    expect(findAdminKey(out)).toBe('rb_admin_bbbbbbbbbbbbbbbbbbbbbbbb');
  });

  it('ignores agent keys and short prefixes', () => {
    expect(findAdminKey('rb_agent_aaaaaaaaaaaaaaaaaaaaaaaa prefix rb_admin_W2Qeh')).toBeNull();
  });
});

describe('Api', () => {
  it('sends the key and parses JSON', async () => {
    const f = fake({ routes: [{ method: 'GET', path: '/v1/keys', status: 200, body: [] }] });
    const api = new Api(f.ctx.fetch, 'http://127.0.0.1:8000', 'rb_admin_x');
    await expect(api.request('GET', '/v1/keys')).resolves.toEqual([]);
    expect(f.requests[0]!.auth).toBe('Bearer rb_admin_x');
  });

  it('turns statuses into errors that keep the status', async () => {
    const f = fake({ routes: [{ method: 'GET', path: '/v1/x', status: 401, body: { message: 'Unknown key' } }] });
    const api = new Api(f.ctx.fetch, 'http://h', 'k');
    await expect(api.request('GET', '/v1/x')).rejects.toThrow(/refused the key \(401: Unknown key\)/);
    const missing = await api.request('GET', '/v1/none').catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(ApiError);
    expect((missing as ApiError).status).toBe(404);
  });

  it('says the API is not reachable when the connection fails', async () => {
    const api = new Api((async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch, 'http://127.0.0.1:1', 'k');
    await expect(api.request('GET', '/health')).rejects.toThrow(/Cannot reach the Riskbound API/);
  });
});
