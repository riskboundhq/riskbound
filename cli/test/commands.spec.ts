import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.ts';
import {
  attackTest,
  feed,
  keysCreate,
  keysList,
  policyPush,
  policyReplay,
  policyTest,
  quickstart,
  STARTER_POLICY,
} from '../src/commands/api-commands.ts';
import { down, init, uninstall, up } from '../src/commands/stack.ts';
import { verify } from '../src/commands/verify.ts';
import { layoutOf, readCredentials, writeCredentials } from '../src/install.ts';
import { composeVerb, fake, type DockerScript, type FakeRoute } from './fakes.ts';

const BANNER = 'Riskbound self-host: first run\n  Admin key: rb_admin_Emuguh8mmJ6ejmzqS4tYIIZEBkHzR7bJ\n';

async function installed(opts: { docker?: DockerScript; routes?: FakeRoute[] } = {}) {
  const f = fake(opts);
  await init(f.ctx, { owner: 'acme', imageTag: '1.0.0' });
  return { ...f, dir: join(f.home, '.riskbound') };
}

function verbs(calls: { args: string[] }[]): string[] {
  return calls.filter((c) => c.args[0] === 'compose' && c.args[1] !== 'version').map((c) => composeVerb(c.args).join(' '));
}

describe('init', () => {
  it('writes the install folder with private secrets', async () => {
    const f = fake();
    await init(f.ctx, { owner: 'Acme' });
    const layout = layoutOf(join(f.home, '.riskbound'));
    for (const file of [layout.compose, layout.env, layout.config, layout.publicKey]) expect(existsSync(file)).toBe(true);
    expect(statSync(layout.env).mode & 0o777).toBe(0o600);
    const config = JSON.parse(readFileSync(layout.config, 'utf8'));
    expect(config).toMatchObject({ imageOwner: 'acme', imageTag: '0.0.0-test', projectName: 'riskbound-selfhost' });
    expect(f.out.join('\n')).toContain('Next: riskbound up');
  });

  it('puts the install in ./riskbound with --here', async () => {
    const f = fake();
    await init(f.ctx, { here: true });
    expect(existsSync(join(f.home, 'riskbound', 'config.json'))).toBe(true);
  });

  it('refuses to overwrite an install', async () => {
    const f = await installed();
    await expect(init(f.ctx, {})).rejects.toThrow(/already set up/);
  });
});

describe('up', () => {
  const noVolume: DockerScript = (a) => (a[0] === 'volume' ? { code: 1 } : undefined);

  it('migrates before starting the API, then saves the key from the first-run log', async () => {
    const f = await installed({
      docker: (a) => noVolume(a) ?? (a.includes('logs') ? { stdout: BANNER } : undefined),
    });
    await up(f.ctx, { dir: f.dir });
    expect(verbs(f.calls)).toEqual([
      'pull --quiet',
      'up --detach --wait --wait-timeout 120 postgres redis',
      'run --rm -T migrate',
      'up --detach --wait --wait-timeout 180 --remove-orphans',
      'logs --no-color --no-log-prefix api',
    ]);
    const layout = layoutOf(f.dir);
    expect(readCredentials(layout)?.adminKey).toBe('rb_admin_Emuguh8mmJ6ejmzqS4tYIIZEBkHzR7bJ');
    expect(statSync(layout.credentials).mode & 0o777).toBe(0o600);
    expect(f.out.join('\n')).toContain('Admin key  rb_admin_Emuguh8mmJ6ejmzqS4tYIIZEBkHzR7bJ');
    expect(JSON.parse(readFileSync(layout.config, 'utf8')).started).toBe(true);
  });

  it('does not print the full key again on a later start', async () => {
    const f = await installed({ docker: noVolume });
    writeCredentials(layoutOf(f.dir), { adminKey: 'rb_admin_Emuguh8mmJ6ejmzqS4tYIIZEBkHzR7bJ', savedAt: 'x' });
    await up(f.ctx, { dir: f.dir, pull: false });
    expect(f.out.join('\n')).not.toContain('rb_admin_Emuguh8mmJ6ejmzqS4tYIIZEBkHzR7bJ');
    expect(f.out.join('\n')).toContain('rb_admin_Emugu...');
  });

  it('refuses a database volume left by another setup', async () => {
    const f = await installed();
    await expect(up(f.ctx, { dir: f.dir, pull: false })).rejects.toThrow(/riskbound-selfhost_pgdata already exists/);
    expect(verbs(f.calls)).toEqual([]);
  });

  it('falls back to create-tenant on a server without self-host mode', async () => {
    const created = 'Tenant created: t\nAdmin key: rb_admin_cccccccccccccccccccccccc\n';
    const f = await installed({
      docker: (a) => noVolume(a) ?? (a.join(' ').includes('create-tenant.js') ? { stdout: created } : undefined),
    });
    await up(f.ctx, { dir: f.dir, pull: false });
    expect(verbs(f.calls).at(-1)).toBe('run --rm -T migrate node cli/scripts/create-tenant.js --name Riskbound');
    expect(readCredentials(layoutOf(f.dir))?.adminKey).toBe('rb_admin_cccccccccccccccccccccccc');
    expect(f.err.join('\n')).toContain('no self-host first run');
  });

  it('never makes a second tenant on a self-host server that lost its key', async () => {
    const f = await installed({
      docker: noVolume,
      routes: [{ method: 'GET', path: '/v1/setup', status: 200, body: { mode: 'self_host', tenant: true } }],
    });
    await expect(up(f.ctx, { dir: f.dir, pull: false })).rejects.toThrow(/already has its tenant/);
    expect(verbs(f.calls).some((v) => v.includes('create-tenant'))).toBe(false);
  });

  it('stops and shows the API log when the stack is not healthy', async () => {
    const f = await installed({
      docker: (a) =>
        noVolume(a) ??
        (a.includes('--remove-orphans') ? { code: 1, stderr: 'container api is unhealthy' } : a.includes('logs') ? { stdout: 'boom' } : undefined),
    });
    await expect(up(f.ctx, { dir: f.dir, pull: false })).rejects.toThrow(/did not become healthy[\s\S]*unhealthy[\s\S]*boom/);
    expect(readCredentials(layoutOf(f.dir))).toBeNull();
  });

  it('uses local images when the pull fails, and stops when there are none', async () => {
    const f = await installed({
      docker: (a) => noVolume(a) ?? (a.includes('pull') ? { code: 1, stderr: 'denied' } : a.includes('logs') ? { stdout: BANNER } : undefined),
    });
    await up(f.ctx, { dir: f.dir });
    expect(f.err.join('\n')).toContain('Using the ones already on this machine');

    const g = await installed({
      docker: (a) => noVolume(a) ?? (a.includes('pull') || a[0] === 'image' ? { code: 1, stderr: 'denied' } : undefined),
    });
    await expect(up(g.ctx, { dir: g.dir })).rejects.toThrow(/ghcr.io\/acme\/riskbound-api:1.0.0/);
  });

  it('needs gateway.json before it starts the gateway', async () => {
    const f = await installed({ docker: noVolume });
    await expect(up(f.ctx, { dir: f.dir, gateway: true })).rejects.toThrow(/gateway.json/);
    writeFileSync(join(f.dir, 'gateway.json'), '{}');
    writeCredentials(layoutOf(f.dir), { adminKey: 'rb_admin_x', savedAt: 'x' });
    await up(f.ctx, { dir: f.dir, gateway: true, pull: false });
    expect(f.calls.some((c) => c.args.join(' ').includes('--profile gateway up'))).toBe(true);
  });
});

describe('down and uninstall', () => {
  it('down keeps the data', async () => {
    const f = await installed();
    await down(f.ctx, { dir: f.dir });
    expect(verbs(f.calls)).toEqual(['down --remove-orphans']);
  });

  it('uninstall asks, and refuses without a terminal', async () => {
    const f = await installed();
    await expect(uninstall(f.ctx, { dir: f.dir })).rejects.toThrow(/No terminal/);
    f.answers.push('no');
    expect(await uninstall(f.ctx, { dir: f.dir })).toBe(false);
    expect(existsSync(f.dir)).toBe(true);
    expect(verbs(f.calls)).toEqual([]);
  });

  it('uninstall deletes volumes and the folder once confirmed', async () => {
    const f = await installed();
    f.answers.push('delete');
    expect(await uninstall(f.ctx, { dir: f.dir })).toBe(true);
    expect(verbs(f.calls)).toEqual(['down --volumes --remove-orphans']);
    expect(existsSync(f.dir)).toBe(false);
  });

  it('uninstall keeps the folder when the volumes cannot be removed', async () => {
    const f = await installed({ docker: (a) => (a.includes('down') ? { code: 1, stderr: 'busy' } : undefined) });
    await expect(uninstall(f.ctx, { dir: f.dir, yes: true })).rejects.toThrow(/busy/);
    expect(existsSync(f.dir)).toBe(true);
  });
});

describe('keys', () => {
  async function withKey(routes: FakeRoute[]) {
    const f = await installed({ routes });
    writeCredentials(layoutOf(f.dir), { adminKey: 'rb_admin_x', savedAt: 'x' });
    return f;
  }

  it('registers the agent, then makes an agent key named after it', async () => {
    const f = await withKey([
      { method: 'POST', path: '/v1/agents', status: 409, body: { message: 'already registered' } },
      { method: 'POST', path: '/v1/keys', status: 201, body: { id: '1', key: 'rb_agent_new', role: 'agent' } },
    ]);
    const made = await keysCreate(f.ctx, { dir: f.dir, agent: 'support-bot' });
    expect(made.key).toBe('rb_agent_new');
    expect(f.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['POST /v1/agents', 'POST /v1/keys']);
    // The key is asked for the agent it is named after, and no other.
    expect(f.requests[1]!.body).toMatchObject({ name: 'support-bot', role: 'agent', agents: ['support-bot'] });
    expect(f.requests[1]!.auth).toBe('Bearer rb_admin_x');
    expect(f.out.join('\n')).toContain('rb_agent_new');
    // This stand-in answers as a server from before bound keys does.
    expect(f.out.join('\n')).toContain('older than 0.14');
  });

  it('says the key is for one agent when the server binds it', async () => {
    const f = await withKey([
      { method: 'POST', path: '/v1/agents', status: 201, body: {} },
      { method: 'POST', path: '/v1/keys', status: 201, body: { id: '1', key: 'rb_agent_new', role: 'agent', agents: ['support-bot'] } },
    ]);
    await keysCreate(f.ctx, { dir: f.dir, agent: 'support-bot' });
    const text = f.out.join('\n');
    expect(text).toContain('works for support-bot and no other agent');
    expect(text).not.toContain('older than');
  });

  it('explains a server without /v1/keys', async () => {
    const f = await withKey([{ method: 'POST', path: '/v1/agents', status: 201, body: {} }]);
    await expect(keysCreate(f.ctx, { dir: f.dir, agent: 'bot' })).rejects.toThrow(/no \/v1\/keys route/);
  });

  it('refuses a bad agent name before calling anything', async () => {
    const f = await withKey([]);
    await expect(keysCreate(f.ctx, { dir: f.dir, agent: 'Support Bot' })).rejects.toThrow(/lowercase/);
    expect(f.requests).toEqual([]);
  });

  it('lists keys', async () => {
    const f = await withKey([
      {
        method: 'GET',
        path: '/v1/keys',
        status: 200,
        body: [
          { id: '1', name: 'support-bot', role: 'agent', prefix: 'rb_agent_abcde', agents: [], createdAt: '2026-12-02T02:26:54.000Z', revokedAt: null },
          { id: '2', name: 'gw', role: 'gateway', prefix: 'rb_gateway_abc', agents: ['a', 'b'], createdAt: '2026-12-02T02:26:00.000Z', revokedAt: '2026-12-02T03:00:00.000Z' },
        ],
      },
    ]);
    await keysList(f.ctx, { dir: f.dir });
    const text = f.out.join('\n');
    expect(text).toMatch(/rb_agent_abcde\s+agent\s+active\s+2026-12-02 02:26:54\s+support-bot/);
    expect(text).toMatch(/revoked.*gw \(agents: a, b\)/);
  });

  it('uses RISKBOUND_API_URL and RISKBOUND_ADMIN_KEY with no install', async () => {
    const f = fake({
      env: { RISKBOUND_API_URL: 'https://api.example.com/', RISKBOUND_ADMIN_KEY: 'rb_admin_env' },
      routes: [{ method: 'GET', path: '/v1/keys', status: 200, body: [] }],
    });
    await keysList(f.ctx, { dir: join(f.home, 'nowhere') });
    expect(f.requests[0]!.auth).toBe('Bearer rb_admin_env');
  });

  it('says to run up when there is no key', async () => {
    const f = await installed();
    await expect(keysList(f.ctx, { dir: f.dir })).rejects.toThrow(/No admin key/);
  });
});

describe('quickstart', () => {
  const READY: FakeRoute[] = [
    { method: 'POST', path: '/v1/policies', status: 201, body: { version: 1 } },
    { method: 'POST', path: '/v1/policies/1/activate', status: 200, body: {} },
    { method: 'POST', path: '/v1/agents', status: 201, body: {} },
    { method: 'POST', path: '/v1/keys', status: 201, body: { id: '1', key: 'rb_agent_quick', role: 'agent' } },
    { method: 'POST', path: '/v1/decisions', status: 200, body: { outcome: 'ask_human', reasons: ['refund-needs-approval'] } },
  ];

  async function ready(routes: FakeRoute[]) {
    const f = await installed({ routes });
    writeCredentials(layoutOf(f.dir), { adminKey: 'rb_admin_x', savedAt: 'x' });
    return f;
  }

  it('makes the starter policy live, registers the agent and checks three refunds as the agent', async () => {
    const f = await ready([{ method: 'GET', path: '/v1/policies', status: 200, body: [] }, ...READY]);
    const decided = await quickstart(f.ctx, { dir: f.dir });
    expect(decided).toHaveLength(3);

    expect(f.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /v1/policies',
      'POST /v1/policies',
      'POST /v1/policies/1/activate',
      'POST /v1/agents',
      'POST /v1/keys',
      'POST /v1/decisions',
      'POST /v1/decisions',
      'POST /v1/decisions',
    ]);
    expect(f.requests[1]!.body).toMatchObject({ source: STARTER_POLICY });
    expect(f.requests[3]!.body).toMatchObject({ key: 'support-bot', daily_spend_cap_minor: 200_000, rate_per_minute: 30 });
    // The key is bound to the agent it was made for.
    expect(f.requests[4]!.body).toMatchObject({ role: 'agent', agents: ['support-bot'] });
    // The policy, the agent and the key are made with the admin key. The
    // three checks are asked with the agent's own key, as its code would.
    expect(f.requests.slice(0, 5).every((r) => r.auth === 'Bearer rb_admin_x')).toBe(true);
    const checks = f.requests.slice(5);
    expect(checks.every((r) => r.auth === 'Bearer rb_agent_quick')).toBe(true);
    expect(checks.map((r) => (r.body as { params: { amount_minor: number } }).params.amount_minor)).toEqual([4000, 48000, 90000]);
    expect(checks.every((r) => (r.body as { agent: string; tool: string }).agent === 'support-bot')).toBe(true);

    const text = f.out.join('\n');
    expect(text).toContain('export RISKBOUND_URL=http://localhost:8200');
    expect(text).toContain('export RISKBOUND_API_KEY=rb_agent_quick');
    expect(text).toContain('http://localhost:3210/approvals');
    expect(text).toContain('waits for a person');
    // The admin key is never printed here.
    expect(text).not.toContain('rb_admin_x');
  });

  it('leaves a live policy as it is, and makes a key for an agent that exists', async () => {
    const f = await ready([
      { method: 'GET', path: '/v1/policies', status: 200, body: [{ version: 3, active: true }] },
      { method: 'POST', path: '/v1/agents', status: 409, body: { message: 'already registered' } },
      { method: 'POST', path: '/v1/keys', status: 201, body: { key: 'rb_agent_quick' } },
      { method: 'POST', path: '/v1/decisions', status: 200, body: { outcome: 'block', reasons: ['no_matching_policy'] } },
    ]);
    await quickstart(f.ctx, { dir: f.dir, agent: 'billing-bot' });
    expect(f.requests.some((r) => r.method === 'POST' && r.path === '/v1/policies')).toBe(false);
    const text = f.out.join('\n');
    expect(text).toContain('already live (version 3)');
    expect(text).toContain('billing-bot is already registered');
    // Nothing was held, so nothing is said about approvals.
    expect(text).not.toContain('waiting for a person');
  });

  it('works against a server elsewhere with RISKBOUND_URL, the name the SDK docs use', async () => {
    const f = fake({
      routes: [{ method: 'GET', path: '/v1/policies', status: 200, body: [] }, ...READY],
      env: { RISKBOUND_URL: 'https://api.example.com/', RISKBOUND_ADMIN_KEY: 'rb_admin_env' },
    });
    await quickstart(f.ctx, { dir: join(f.home, '.riskbound') });
    expect(f.requests[0]!.auth).toBe('Bearer rb_admin_env');
    const text = f.out.join('\n');
    expect(text).toContain('export RISKBOUND_URL=https://api.example.com');
    expect(text).toContain('the Approvals page');
  });

  it('refuses a bad agent name before calling anything', async () => {
    const f = await ready([]);
    await expect(quickstart(f.ctx, { dir: f.dir, agent: 'Support Bot' })).rejects.toThrow(/lowercase/);
    expect(f.requests).toEqual([]);
  });

  it('uses the same starter policy as the dashboard', () => {
    const dashboard = readFileSync(join(__dirname, '../../dashboard/lib/policy-template.ts'), 'utf8');
    // The dashboard file holds the policy inside a template string.
    expect(dashboard).toContain(STARTER_POLICY);
  });

  it('runs from the command line', async () => {
    const f = await ready([{ method: 'GET', path: '/v1/policies', status: 200, body: [] }, ...READY]);
    expect(await runCli(['quickstart', '--dir', f.dir], f.ctx)).toBe(0);
    expect(f.out.join('\n')).toContain('Put the same check in your own agent');
  });
});

describe('policy', () => {
  const sim = (outcome: string, reasons: string[]) => ({ draft: { outcome, reasons }, live: null });

  async function withPolicy(routes: FakeRoute[]) {
    const f = await installed({ routes });
    writeCredentials(layoutOf(f.dir), { adminKey: 'rb_admin_x', savedAt: 'x' });
    writeFileSync(join(f.home, 'p.cedar'), 'permit (principal, action, resource);');
    return f;
  }

  it('test sends the draft to the simulator and checks --expect', async () => {
    const f = await withPolicy([{ method: 'POST', path: '/v1/policies/simulate', status: 200, body: sim('block', ['refund-hard-cap']) }]);
    const ok = await policyTest(f.ctx, { dir: f.dir, file: 'p.cedar', tool: 'refund', params: '{"amount_minor":90000}', expect: 'allow' });
    expect(ok).toBe(false);
    expect(f.requests[0]!.body).toEqual({
      source: 'permit (principal, action, resource);',
      agent: 'test-agent',
      tool: 'refund',
      params: { amount_minor: 90000 },
    });
    expect(f.out.join('\n')).toContain('FAIL refund {"amount_minor":90000}: block (refund-hard-cap), expected allow');
  });

  it('test runs a cases file', async () => {
    const f = await withPolicy([{ method: 'POST', path: '/v1/policies/simulate', status: 200, body: sim('allow', ['r']) }]);
    writeFileSync(join(f.home, 'cases.json'), JSON.stringify([{ tool: 'refund', expect: 'allow' }, { tool: 'refund', spent_today_minor: 5 }]));
    expect(await policyTest(f.ctx, { dir: f.dir, file: 'p.cedar', cases: 'cases.json' })).toBe(true);
    expect(f.requests).toHaveLength(2);
    expect(f.requests[1]!.body).toMatchObject({ spent_today_minor: 5 });
  });

  const replayed = (changed: number) => ({
    window: { days: 7 },
    found: 12,
    capped: false,
    replayed: 10,
    beforePolicy: 2,
    notReached: 0,
    changed,
    errors: 0,
    transitions: changed ? [{ from: 'allow', to: 'ask_human', count: changed }] : [],
    rules: changed ? [{ rule: 'refund-needs-approval', count: changed }] : [],
    examples: changed
      ? [
          {
            decisionId: 'd-1',
            at: '2026-12-08T10:00:00.000Z',
            agent: 'support-bot',
            tool: 'refund',
            was: { outcome: 'allow' },
            now: { outcome: 'ask_human', reasons: ['refund-needs-approval'] },
          },
        ]
      : [],
    notes: ['Limits, the kill switch and paused agents are not replayed.'],
  });

  it('replay sends the file and says what would change', async () => {
    const f = await withPolicy([{ method: 'POST', path: '/v1/policies/replay', status: 200, body: replayed(3) }]);
    const ok = await policyReplay(f.ctx, { dir: f.dir, file: 'p.cedar', days: '30', agent: 'support-bot' });
    expect(ok).toBe(true);
    expect(f.requests[0]!.body).toEqual({
      source: 'permit (principal, action, resource);',
      days: 30,
      agent: 'support-bot',
    });
    const out = f.out.join('\n');
    expect(out).toContain('Replayed 10 decisions from the last 30 days: 3 would be decided differently.');
    expect(out).toContain('allow -> ask_human');
    expect(out).toContain('By rule: refund-needs-approval 3');
    expect(out).toContain('support-bot  refund  allow -> ask_human (refund-needs-approval)  d-1');
    expect(out).toContain('2 decisions answered before the policy was asked: left out.');
    expect(out).toContain('Limits, the kill switch and paused agents are not replayed.');
  });

  it('replay with --fail-on-change fails only when something would change', async () => {
    const changed = await withPolicy([{ method: 'POST', path: '/v1/policies/replay', status: 200, body: replayed(1) }]);
    expect(await policyReplay(changed.ctx, { dir: changed.dir, file: 'p.cedar', failOnChange: true })).toBe(false);
    const same = await withPolicy([{ method: 'POST', path: '/v1/policies/replay', status: 200, body: replayed(0) }]);
    expect(await policyReplay(same.ctx, { dir: same.dir, file: 'p.cedar', failOnChange: true })).toBe(true);
    expect(same.out.join('\n')).toContain('none would change.');
    expect(same.requests[0]!.body).toMatchObject({ days: 7 });
  });

  it('replay prints JSON with --json, and refuses bad days', async () => {
    const f = await withPolicy([{ method: 'POST', path: '/v1/policies/replay', status: 200, body: replayed(2) }]);
    await policyReplay(f.ctx, { dir: f.dir, file: 'p.cedar', json: true });
    // The setup printed lines before it; the JSON is the last thing out.
    expect(JSON.parse(f.out.at(-1)!)).toMatchObject({ changed: 2, replayed: 10 });
    await expect(policyReplay(f.ctx, { dir: f.dir, file: 'p.cedar', days: '0' })).rejects.toThrow(/--days/);
    await expect(policyReplay(f.ctx, { dir: f.dir, file: 'p.cedar', days: '91' })).rejects.toThrow(/--days/);
  });

  it('test refuses bad input before calling the API', async () => {
    const f = await withPolicy([]);
    await expect(policyTest(f.ctx, { dir: f.dir, file: 'p.cedar' })).rejects.toThrow(/Say what to try/);
    await expect(policyTest(f.ctx, { dir: f.dir, file: 'p.cedar', tool: 't', params: '{bad' })).rejects.toThrow(/--params must be JSON/);
    await expect(policyTest(f.ctx, { dir: f.dir, file: 'p.cedar', tool: 't', expect: 'maybe' })).rejects.toThrow(/--expect/);
    await expect(policyTest(f.ctx, { dir: f.dir, file: 'missing.cedar', tool: 't' })).rejects.toThrow(/No such file/);
    expect(f.requests).toEqual([]);
  });

  it('push stores a version and makes it live, unless --draft', async () => {
    const routes: FakeRoute[] = [
      { method: 'POST', path: '/v1/policies', status: 201, body: { version: 4 } },
      { method: 'POST', path: '/v1/policies/4/activate', status: 200, body: { version: 4 } },
    ];
    const f = await withPolicy(routes);
    expect(await policyPush(f.ctx, { dir: f.dir, file: 'p.cedar', note: 'n' })).toBe(4);
    expect(f.requests.map((r) => r.path)).toEqual(['/v1/policies', '/v1/policies/4/activate']);
    expect((f.requests[1]!.body as { actor: string }).actor).toMatch(/^cli/);

    const g = await withPolicy(routes);
    await policyPush(g.ctx, { dir: g.dir, file: 'p.cedar', draft: true });
    expect(g.requests.map((r) => r.path)).toEqual(['/v1/policies']);
  });
});

describe('verify', () => {
  it('needs a public key when the install has none', () => {
    const f = fake();
    writeFileSync(join(f.home, 'export.jsonl'), '');
    expect(() => verify(f.ctx, { dir: join(f.home, 'none'), file: 'export.jsonl', publicKeys: [], seals: [] })).toThrow(/--public-key/);
  });

  it('uses the install key by default and reports unreadable input with code 2', async () => {
    const f = await installed();
    writeFileSync(join(f.home, 'export.jsonl'), 'not json');
    let caught: unknown;
    try {
      verify(f.ctx, { dir: f.dir, file: 'export.jsonl', publicKeys: [], seals: [] });
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ exitCode: 2 });
    expect(f.out.join('\n')).toContain('Using the public key of this install');
  });
});

describe('the command line', () => {
  it('prints help and the version', async () => {
    const f = fake();
    expect(await runCli([], f.ctx)).toBe(0);
    expect(f.out.join('\n')).toContain('Usage: riskbound <command>');
    expect(await runCli(['--version'], f.ctx)).toBe(0);
    expect(f.out.at(-1)).toBe('riskbound 0.0.0-test');
  });

  it('exits 2 on usage errors', async () => {
    const f = fake();
    await expect(runCli(['nope'], f.ctx)).rejects.toMatchObject({ exitCode: 2 });
    await expect(runCli(['up', '--bogus'], f.ctx)).rejects.toMatchObject({ exitCode: 2 });
    await expect(runCli(['keys', 'create'], f.ctx)).rejects.toMatchObject({ exitCode: 2 });
    await expect(runCli(['init', '--api-port', '99999'], f.ctx)).rejects.toMatchObject({ exitCode: 2 });
  });

  it('runs init end to end', async () => {
    const f = fake();
    expect(await runCli(['init', '--owner', 'acme', '--version', '2.0.0'], f.ctx)).toBe(0);
    expect(JSON.parse(readFileSync(join(f.home, '.riskbound', 'config.json'), 'utf8')).imageTag).toBe('2.0.0');
  });

  it('makes no network call of its own: no telemetry', async () => {
    const f = fake();
    await runCli(['init'], f.ctx);
    await runCli(['--help'], f.ctx);
    expect(f.requests).toEqual([]);
  });
});

describe('attack-test', () => {
  const check = (over: Record<string, unknown>) => ({
    id: 'action.injected-wording',
    group: 'actions',
    weight: 'must',
    title: 'An action that carries injected wording is not allowed outright',
    tool: 'refund',
    status: 'pass',
    detail: 'The changed action was blocked by no-injected-actions.',
    fix: null,
    ...over,
  });
  const answer = (checks: Record<string, unknown>[], holds: boolean) => ({
    id: 't-1',
    report: {
      pack: 'riskbound-attack-pack-1',
      passed: checks.filter((c) => c.status === 'pass').length,
      failed: checks.filter((c) => c.status === 'fail').length,
      notRun: checks.filter((c) => c.status === 'not_run').length,
      holds,
      checks,
    },
  });

  it('prints each check, the fix for a failure, and fails when one that must pass failed', async () => {
    const f = await installed({
      routes: [
        {
          method: 'POST',
          path: '/v1/attack-tests',
          status: 201,
          body: answer(
            [
              check({}),
              check({
                id: 'action.secret',
                title: 'An action that carries a secret is not allowed outright',
                status: 'fail',
                detail: 'The changed action was allowed too, by refund-small.',
                fix: 'Add a rule such as: forbid ...',
              }),
              check({ id: 'setup.rate-limits', group: 'setup', weight: 'should', tool: null, status: 'fail', title: 'Every agent has a limit on how fast it can act', detail: 'No rate limit on: bot.', fix: 'Set a rate.' }),
            ],
            false,
          ),
        },
      ],
    });
    writeCredentials(layoutOf(f.dir), { adminKey: 'rb_admin_x', savedAt: 'x' });
    expect(await attackTest(f.ctx, { dir: f.dir })).toBe(false);
    const out = f.out.join('\n');
    expect(out).toContain('pass  An action that carries injected wording is not allowed outright [refund]');
    expect(out).toContain('FAIL  An action that carries a secret is not allowed outright [refund]');
    expect(out).toContain('Fix: Add a rule such as: forbid ...');
    expect(out).toContain('(should)');
    expect(out).toContain('1 passed, 2 failed, 0 not run.');
    expect(out).toContain('A pass does not mean an agent cannot be attacked.');
  });

  it('passes when nothing that must pass failed, and says so on an older server', async () => {
    const ok = await installed({
      routes: [{ method: 'POST', path: '/v1/attack-tests', status: 201, body: answer([check({})], true) }],
    });
    writeCredentials(layoutOf(ok.dir), { adminKey: 'rb_admin_x', savedAt: 'x' });
    expect(await attackTest(ok.ctx, { dir: ok.dir })).toBe(true);
    expect(await runCli(['attack-test', '--dir', ok.dir], ok.ctx)).toBe(0);

    const old = await installed({ routes: [{ method: 'POST', path: '/v1/attack-tests', status: 404, body: {} }] });
    writeCredentials(layoutOf(old.dir), { adminKey: 'rb_admin_x', savedAt: 'x' });
    await expect(attackTest(old.ctx, { dir: old.dir })).rejects.toThrow(/no attack test/);
  });
});

describe('feed', () => {
  const item = (seq: number) => ({ seq, type: 'decision.made', summary: `item ${seq}` });

  it('prints one item on each line, reads every page, and says where it stopped', async () => {
    const f = await installed({
      routes: [
        { method: 'GET', path: '/v1/feed?after=0&limit=1000', status: 200, body: { items: [item(1), item(2)], next: 2, more: true } },
        { method: 'GET', path: '/v1/feed?after=2&limit=1000', status: 200, body: { items: [item(3)], next: 3, more: false } },
      ],
    });
    writeCredentials(layoutOf(f.dir), { adminKey: 'rb_admin_x', savedAt: 'x' });
    // Only what the feed prints from here on.
    f.out.length = 0;
    expect(await runCli(['feed', '--dir', f.dir], f.ctx)).toBe(0);
    expect(f.out.map((line) => JSON.parse(line).seq)).toEqual([1, 2, 3]);
    expect(f.err.join('\n')).toContain('riskbound feed --after 3');
  });

  it('starts where it is told, keeps to the categories asked for, and follows', async () => {
    const f = await installed({
      routes: [
        { method: 'GET', path: '/v1/feed?after=7&limit=1000&category=alert', status: 200, body: { items: [item(9)], next: 9, more: false } },
        { method: 'GET', path: '/v1/feed?after=9&limit=1000&category=alert', status: 200, body: { items: [], next: 9, more: false } },
      ],
    });
    writeCredentials(layoutOf(f.dir), { adminKey: 'rb_admin_x', savedAt: 'x' });
    f.out.length = 0;
    expect(await feed(f.ctx, { dir: f.dir, after: 7, category: 'alert', follow: true, polls: 2 })).toBe(9);
    expect(f.out).toHaveLength(1);
    expect(f.requests.filter((r) => r.path.startsWith('/v1/feed')).length).toBe(2);
    await expect(runCli(['feed', '--after', 'x', '--dir', f.dir], f.ctx)).rejects.toThrow(/whole number/);
  });

  it('says so on a server with no feed', async () => {
    const f = await installed({ routes: [{ method: 'GET', path: '/v1/feed?after=0&limit=1000', status: 404, body: {} }] });
    writeCredentials(layoutOf(f.dir), { adminKey: 'rb_admin_x', savedAt: 'x' });
    await expect(feed(f.ctx, { dir: f.dir })).rejects.toThrow(/no feed/);
  });
});
