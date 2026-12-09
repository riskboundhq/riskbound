import { describe, expect, it } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../src/cli.ts';
import {
  addHookToSettings,
  CODING_AGENT_POLICY,
  hookConfigPath,
  readShell,
  removeHookFromSettings,
  saveHookConfig,
  toAction,
  type HookInput,
} from '../src/commands/hook.ts';
import { fake, type FakeRoute } from './fakes.ts';

// `riskbound hook claude-code` (docs/coding-agents.md): how Claude Code's
// tool calls become Riskbound actions, and what the hook answers.

const PROJECT = '/home/dev/app';
const HOME = '/home/dev';

const call = (tool_name: string, tool_input: Record<string, unknown>, extra: Partial<HookInput> = {}): HookInput => ({
  hook_event_name: 'PreToolUse',
  cwd: PROJECT,
  tool_name,
  tool_input,
  tool_use_id: 'toolu_0123456789',
  ...extra,
});

describe('reading a shell command', () => {
  it.each([
    ['npm test', 'npm', false],
    ['FOO=1 BAR=2 npm run build', 'npm', false],
    ['sudo -E apt-get install jq', 'apt-get', true],
    ['cd app && sudo rm -rf build', 'cd', true],
    ['/usr/bin/git status', 'git', false],
  ])('%s', (command, program, sudo) => {
    expect(readShell(command)).toEqual({ program, sudo });
  });
});

describe('turning a tool call into an action', () => {
  it('sends a shell command as one line, with its program', () => {
    expect(toAction(call('Bash', { command: 'git add .\n  git commit -m x' }), PROJECT, HOME)).toEqual({
      tool: 'shell',
      params: { command: 'git add . git commit -m x', program: 'git', sudo: false, cwd: PROJECT },
    });
  });

  it('resolves paths and says whether they are in the project', () => {
    expect(toAction(call('Read', { file_path: 'src/index.ts' }), PROJECT, HOME)!.params).toEqual({
      path: '/home/dev/app/src/index.ts',
      file_name: 'index.ts',
      in_project: true,
    });
    expect(toAction(call('Write', { file_path: '~/.zshrc' }), PROJECT, HOME)).toEqual({
      tool: 'edit_file',
      params: { path: '/home/dev/.zshrc', file_name: '.zshrc', in_project: false },
    });
    // A folder that only starts with the project's name is not in it.
    expect(toAction(call('Edit', { file_path: '/home/dev/app-old/x.ts' }), PROJECT, HOME)!.params.in_project).toBe(
      false,
    );
  });

  it('treats a search as reading the folder it searches', () => {
    expect(toAction(call('Grep', { pattern: 'TODO' }), PROJECT, HOME)!.params.path).toBe(PROJECT);
    expect(toAction(call('Glob', { pattern: '*.env', path: '/etc' }), PROJECT, HOME)!.params.path).toBe('/etc');
  });

  it('sends a web fetch with its domain', () => {
    expect(toAction(call('WebFetch', { url: 'https://docs.example.com/a?b=1' }), PROJECT, HOME)!.params).toEqual({
      url: 'https://docs.example.com/a?b=1',
      domain: 'docs.example.com',
    });
  });

  it('leaves tools it does not govern alone', () => {
    expect(toAction(call('Task', { prompt: 'x' }), PROJECT, HOME)).toBeNull();
    expect(toAction(call('mcp__github__create_issue', {}), PROJECT, HOME)).toBeNull();
  });
});

// A hook run against a scripted API.
async function hook(input: HookInput, routes: FakeRoute[], env: Record<string, string> = {}) {
  const f = fake({
    routes,
    stdin: JSON.stringify(input),
    env: { RISKBOUND_API_URL: 'http://rb.test', RISKBOUND_AGENT_KEY: 'rb_agent_x', CLAUDE_PROJECT_DIR: PROJECT, ...env },
  });
  const code = await runCli(['hook', 'claude-code'], f.ctx);
  const answer = f.out.length ? JSON.parse(f.out.join('')).hookSpecificOutput : null;
  return { ...f, code, answer };
}

const decision = (outcome: string, status: string, reasons = ['shell-routine']) => ({
  id: 'd1',
  outcome,
  status,
  reasons,
});

describe('answering Claude Code before a call', () => {
  it('says nothing when Riskbound allows, so Claude Code’s own prompts still apply', async () => {
    const r = await hook(call('Bash', { command: 'npm test' }), [
      { method: 'POST', path: '/v1/decisions', status: 201, body: decision('allow', 'allowed') },
    ]);
    expect(r.code).toBe(0);
    expect(r.answer).toBeNull();
    expect(r.requests[0]).toMatchObject({
      method: 'POST',
      path: '/v1/decisions',
      auth: 'Bearer rb_agent_x',
      body: {
        agent: 'claude-code',
        tool: 'shell',
        params: { command: 'npm test', program: 'npm', sudo: false, cwd: PROJECT },
        via: 'sdk',
        idempotency_key: 'claude-code:toolu_0123456789',
      },
    });
  });

  it('denies with the rule when Riskbound blocks', async () => {
    const r = await hook(call('Read', { file_path: '/home/dev/.ssh/id_rsa' }), [
      {
        method: 'POST',
        path: '/v1/decisions',
        status: 201,
        body: decision('block', 'blocked', ['read-credentials-never']),
      },
    ]);
    expect(r.answer).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
    expect(r.answer.permissionDecisionReason).toContain('read-credentials-never');
    expect(r.answer.permissionDecisionReason).toContain('/home/dev/.ssh/id_rsa');
  });

  it('waits for a person, and goes ahead when they approve', async () => {
    const r = await hook(call('Bash', { command: 'git push origin main' }), [
      { method: 'POST', path: '/v1/decisions', status: 201, body: decision('ask_human', 'pending_approval') },
      { method: 'GET', path: '/v1/decisions/d1', status: 200, body: decision('ask_human', 'approved') },
    ]);
    expect(r.answer).toBeNull();
    expect(r.err.join('\n')).toMatch(/waiting for a person/);
  });

  it('denies when the person rejects it', async () => {
    const r = await hook(call('Bash', { command: 'git push origin main' }), [
      { method: 'POST', path: '/v1/decisions', status: 201, body: decision('ask_human', 'pending_approval') },
      { method: 'GET', path: '/v1/decisions/d1', status: 200, body: decision('ask_human', 'rejected') },
    ]);
    expect(r.answer.permissionDecision).toBe('deny');
    expect(r.answer.permissionDecisionReason).toMatch(/did not approve.*rejected/);
  });

  it('denies when no one answers in time', async () => {
    const r = await hook(
      call('Bash', { command: 'git push origin main' }),
      [
        { method: 'POST', path: '/v1/decisions', status: 201, body: decision('ask_human', 'pending_approval') },
        { method: 'GET', path: '/v1/decisions/d1', status: 200, body: decision('ask_human', 'pending_approval') },
      ],
      { RISKBOUND_HOOK_WAIT: '6' },
    );
    expect(r.answer.permissionDecisionReason).toMatch(/within 6 seconds/);
    expect(r.requests.filter((q) => q.method === 'GET')).toHaveLength(3);
  });

  it('fails closed when Riskbound cannot be reached', async () => {
    const r = await hook(call('Bash', { command: 'npm test' }), []);
    expect(r.answer.permissionDecision).toBe('deny');
    expect(r.answer.permissionDecisionReason).toMatch(/could not check/);
  });

  it('fails open only when told to', async () => {
    const r = await hook(call('Bash', { command: 'npm test' }), [], { RISKBOUND_FAIL_OPEN: '1' });
    expect(r.answer).toBeNull();
    expect(r.err.join('\n')).toMatch(/RISKBOUND_FAIL_OPEN/);
  });

  it('does not fail open when Riskbound refuses the key', async () => {
    // Revoked, bound to another agent, or refused by the organisation: an
    // answer of no, not an outage.
    for (const status of [401, 403]) {
      const r = await hook(
        call('Bash', { command: 'npm test' }),
        [{ method: 'POST', path: '/v1/decisions', status, body: { code: 'agent_not_bound', message: 'no' } }],
        { RISKBOUND_FAIL_OPEN: '1' },
      );
      expect(r.answer.permissionDecision).toBe('deny');
      expect(r.answer.permissionDecisionReason).toMatch(/refused the hook's key/);
    }
  });

  it('never calls Riskbound for a tool it does not govern', async () => {
    const r = await hook(call('TodoWrite', { todos: [] }), []);
    expect(r.answer).toBeNull();
    expect(r.requests).toHaveLength(0);
  });

  it('denies a call it cannot read', async () => {
    const f = fake({ stdin: 'not json' });
    await runCli(['hook', 'claude-code'], f.ctx);
    expect(JSON.parse(f.out.join('')).hookSpecificOutput.permissionDecision).toBe('deny');
  });
});

describe('reporting how a call ended', () => {
  it('reports success after an allowed call, and failure after a failed one', async () => {
    const allowed = [{ method: 'POST', path: '/v1/decisions', status: 201, body: decision('allow', 'allowed') }];
    const result = { method: 'POST', path: '/v1/decisions/d1/result', status: 200, body: {} };

    await hook(call('Bash', { command: 'npm test' }, { tool_use_id: 'toolu_ok_000001' }), allowed);
    const ok = await hook(
      call('Bash', { command: 'npm test' }, { hook_event_name: 'PostToolUse', tool_use_id: 'toolu_ok_000001' }),
      [result],
    );
    expect(ok.requests[0]).toMatchObject({ path: '/v1/decisions/d1/result', body: { status: 'executed' } });

    await hook(call('Bash', { command: 'npm test' }, { tool_use_id: 'toolu_bad_00001' }), allowed);
    const failed = await hook(
      call(
        'Bash',
        { command: 'npm test' },
        { hook_event_name: 'PostToolUseFailure', tool_use_id: 'toolu_bad_00001', error: 'exit 1' },
      ),
      [result],
    );
    expect(failed.requests[0]).toMatchObject({ body: { status: 'failed', detail: 'exit 1' } });
  });

  it('reports nothing for a call it never decided', async () => {
    const r = await hook(call('Bash', { command: 'x' }, { hook_event_name: 'PostToolUse', tool_use_id: 'toolu_none_0001' }), []);
    expect(r.requests).toHaveLength(0);
  });
});

describe('Claude Code settings', () => {
  const command = '/usr/local/bin/riskbound hook claude-code';

  it('adds the hook and keeps everything else', () => {
    const before = {
      model: 'opus',
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-linter' }] }] },
    };
    const after = addHookToSettings(before, command);
    expect(after.model).toBe('opus');
    expect(after.hooks!.PreToolUse).toHaveLength(2);
    expect(after.hooks!.PreToolUse![1]).toEqual({
      matcher: 'Bash|Read|Glob|Grep|Write|Edit|MultiEdit|NotebookEdit|WebFetch|WebSearch',
      hooks: [{ type: 'command', command, timeout: 600 }],
    });
    expect(Object.keys(after.hooks!).sort()).toEqual(['PostToolUse', 'PostToolUseFailure', 'PreToolUse']);
  });

  it('replaces its own entries when run again, and removes only them', () => {
    const twice = addHookToSettings(addHookToSettings({}, command), command);
    expect(twice.hooks!.PreToolUse).toHaveLength(1);
    const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-linter' }] };
    const removed = removeHookFromSettings({ ...twice, hooks: { ...twice.hooks, Stop: [mine] } });
    expect(removed.hooks).toEqual({ Stop: [mine] });
    expect(removeHookFromSettings(twice)).toEqual({});
  });
});

describe('hook install', () => {
  it('makes a key, saves it privately, writes the settings and makes the policy live', async () => {
    const f = fake({
      env: { RISKBOUND_API_URL: 'http://rb.test', RISKBOUND_ADMIN_KEY: 'rb_admin_x' },
      routes: [
        { method: 'POST', path: '/v1/agents', status: 201, body: {} },
        { method: 'POST', path: '/v1/keys', status: 201, body: { key: 'rb_agent_secret' } },
        { method: 'GET', path: '/v1/policies', status: 200, body: [] },
        { method: 'POST', path: '/v1/policies', status: 201, body: { version: 1 } },
        { method: 'POST', path: '/v1/policies/1/activate', status: 200, body: {} },
      ],
    });
    expect(await runCli(['hook', 'install', 'claude-code'], f.ctx)).toBe(0);

    const config = hookConfigPath(f.home);
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({
      apiUrl: 'http://rb.test',
      agent: 'claude-code',
      agentKey: 'rb_agent_secret',
    });
    expect(statSync(config).mode & 0o777).toBe(0o600);
    // The key is never printed.
    expect(f.out.join('\n')).not.toContain('rb_agent_secret');

    const settings = JSON.parse(readFileSync(join(f.home, '.claude', 'settings.json'), 'utf8'));
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toBe('/usr/local/bin/riskbound hook claude-code');

    const pushed = f.requests.find((q) => q.method === 'POST' && q.path === '/v1/policies');
    expect(pushed!.body).toMatchObject({ source: CODING_AGENT_POLICY });
  });

  it('adds the rules to a live policy only when the person says yes', async () => {
    const routes = (live: string): FakeRoute[] => [
      { method: 'POST', path: '/v1/agents', status: 409, body: {} },
      { method: 'POST', path: '/v1/keys', status: 201, body: { key: 'rb_agent_secret' } },
      { method: 'GET', path: '/v1/policies', status: 200, body: [{ version: 4, active: true }] },
      { method: 'GET', path: '/v1/policies/4', status: 200, body: { source: live } },
      { method: 'POST', path: '/v1/policies', status: 201, body: { version: 5 } },
      { method: 'POST', path: '/v1/policies/5/activate', status: 200, body: {} },
    ];
    const env = { RISKBOUND_API_URL: 'http://rb.test', RISKBOUND_ADMIN_KEY: 'rb_admin_x' };

    const no = fake({ env, routes: routes('// refunds') });
    no.answers.push('n');
    await runCli(['hook', 'install', 'claude-code'], no.ctx);
    expect(no.requests.some((q) => q.method === 'POST' && q.path === '/v1/policies')).toBe(false);
    expect(no.out.join('\n')).toMatch(/v4 is unchanged/);

    const yes = fake({ env, routes: routes('// refunds') });
    yes.answers.push('y');
    await runCli(['hook', 'install', 'claude-code'], yes.ctx);
    const pushed = yes.requests.find((q) => q.method === 'POST' && q.path === '/v1/policies');
    expect((pushed!.body as { source: string }).source).toMatch(/^\/\/ refunds\n\n/);
    expect((pushed!.body as { source: string }).source).toContain('@id("shell-routine")');

    // A scripted install has no one to ask, so --add-rules says yes.
    const flag = fake({ env, routes: routes('// refunds') });
    await runCli(['hook', 'install', 'claude-code', '--add-rules'], flag.ctx);
    expect(flag.requests.some((q) => q.method === 'POST' && q.path === '/v1/policies')).toBe(true);
  });

  it('reads its saved configuration when no environment is set', async () => {
    const f = fake({
      stdin: JSON.stringify(call('Bash', { command: 'npm test' })),
      routes: [{ method: 'POST', path: '/v1/decisions', status: 201, body: decision('allow', 'allowed') }],
    });
    saveHookConfig(f.home, { apiUrl: 'http://rb.test', agent: 'claude-code', agentKey: 'rb_agent_saved' });
    await runCli(['hook', 'claude-code'], f.ctx);
    expect(f.requests[0]!.auth).toBe('Bearer rb_agent_saved');
  });
});
