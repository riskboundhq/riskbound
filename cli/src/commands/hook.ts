import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { Api, ApiError } from '../api.ts';
import { CliError, type Context } from '../context.ts';
import CODING_AGENT_POLICY from '../../../policies/coding-agents/coding-agents.cedar';

export { CODING_AGENT_POLICY };

// `riskbound hook claude-code`: governs Claude Code's own actions (docs/
// coding-agents.md). Claude Code runs it before and after each tool call
// and passes the call as JSON on stdin. Before a call, it asks Riskbound;
// after, it reports how the call ended.
//
// What it answers Claude Code, before a call:
// - allow: nothing at all, so Claude Code's own permission prompts still
//   apply. Riskbound never quietly widens what the developer allowed.
// - ask a person: it waits for the approval in Riskbound (the dashboard or
//   Slack). Approved goes ahead as allow; rejected, expired or no answer in
//   time is a deny.
// - block: a deny, with the reason, which Claude reads and can act on.
// - Riskbound cannot be reached: a deny, unless RISKBOUND_FAIL_OPEN=1.
//
// Tools it does not govern (Task, TodoWrite, MCP tools behind the gateway)
// get no answer, so they behave as if the hook were not there.

export const HOOK_AGENT = 'claude-code';

// The tools a hook covers. Kept in step with toAction and the matcher that
// `hook install` writes.
export const GOVERNED_TOOLS = [
  'Bash',
  'Read',
  'Glob',
  'Grep',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
];

const DEFAULT_WAIT_SECONDS = 300;
const POLL_MS = 2_000;

export interface HookInput {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_use_id?: string;
  error?: string;
}

export interface Action {
  tool: 'shell' | 'read_file' | 'edit_file' | 'web_fetch' | 'web_search';
  params: Record<string, string | boolean>;
}

// ---- Mapping a tool call to an action (pure)

const str = (v: unknown) => (typeof v === 'string' ? v : '');

// The first program a command runs, after `NAME=value` settings and sudo.
export function readShell(command: string): { program: string; sudo: boolean } {
  const words = command.trim().split(/\s+/);
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!)) i++;
  let sudo = false;
  if (words[i] === 'sudo') {
    sudo = true;
    i++;
    while (i < words.length && words[i]!.startsWith('-')) i++;
  }
  return { program: basename(words[i] ?? ''), sudo: sudo || /(^|[;&|]\s*)sudo\s/.test(command) };
}

function fileParams(path: string, cwd: string, projectDir: string, home: string) {
  const expanded = path.startsWith('~/') ? join(home, path.slice(2)) : path;
  const absolute = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
  const root = resolve(projectDir);
  return {
    path: absolute,
    file_name: basename(absolute),
    in_project: absolute === root || absolute.startsWith(root + sep),
  };
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

// Turns a Claude Code tool call into a Riskbound action, or null for a tool
// the hook does not govern. Every param a policy may read is always sent.
export function toAction(input: HookInput, projectDir: string, home: string): Action | null {
  const t = input.tool_input ?? {};
  const cwd = input.cwd || projectDir;
  switch (input.tool_name) {
    case 'Bash': {
      const command = str(t.command).replace(/\s*\n\s*/g, ' ').trim();
      return { tool: 'shell', params: { command, ...readShell(command), cwd } };
    }
    case 'Read':
      return { tool: 'read_file', params: fileParams(str(t.file_path), cwd, projectDir, home) };
    case 'Glob':
    case 'Grep':
      return { tool: 'read_file', params: fileParams(str(t.path) || cwd, cwd, projectDir, home) };
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return {
        tool: 'edit_file',
        params: fileParams(str(t.file_path) || str(t.notebook_path), cwd, projectDir, home),
      };
    case 'WebFetch':
      return { tool: 'web_fetch', params: { url: str(t.url), domain: domainOf(str(t.url)) } };
    case 'WebSearch':
      return { tool: 'web_search', params: { query: str(t.query) } };
    default:
      return null;
  }
}

// ---- Configuration

export interface HookConfig {
  apiUrl: string;
  agent: string;
  agentKey: string;
}

export const hookConfigPath = (home: string) => join(home, '.riskbound', 'hooks', 'claude-code.json');

// RISKBOUND_API_URL and RISKBOUND_AGENT_KEY win, so a build server can set
// them; otherwise the file `hook install` wrote.
export function loadHookConfig(ctx: Context): HookConfig {
  const { RISKBOUND_API_URL: url, RISKBOUND_AGENT_KEY: key, RISKBOUND_AGENT: agent } = ctx.env;
  if (url && key) return { apiUrl: url.replace(/\/+$/, ''), agentKey: key, agent: agent || HOOK_AGENT };
  const file = hookConfigPath(ctx.home);
  if (!existsSync(file)) {
    throw new CliError(`No hook configuration. Run \`riskbound hook install claude-code\`, or set RISKBOUND_API_URL and RISKBOUND_AGENT_KEY.`);
  }
  const saved = JSON.parse(readFileSync(file, 'utf8')) as HookConfig;
  return { ...saved, agent: agent || saved.agent };
}

// ---- Passing the decision from before a call to after it

const stateFile = (toolUseId: string) =>
  join(tmpdir(), 'riskbound-hook', `${toolUseId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);

function saveState(toolUseId: string | undefined, decisionId: string) {
  if (!toolUseId) return;
  const file = stateFile(toolUseId);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ decisionId }), { mode: 0o600 });
}

function takeState(toolUseId: string | undefined): string | null {
  if (!toolUseId) return null;
  const file = stateFile(toolUseId);
  if (!existsSync(file)) return null;
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { decisionId: string }).decisionId;
  } finally {
    rmSync(file, { force: true });
  }
}

// ---- Running the hook

interface Decision {
  id: string;
  outcome: 'allow' | 'ask_human' | 'dry_run' | 'block';
  status: string;
  reasons: string[];
}

function deny(ctx: Context, reason: string) {
  ctx.io.out(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    }),
  );
}

function describe(action: Action): string {
  const p = action.params;
  if (action.tool === 'shell') return `the command \`${String(p.command).slice(0, 200)}\``;
  if (action.tool === 'web_fetch') return `fetching ${p.url}`;
  if (action.tool === 'web_search') return `searching for "${p.query}"`;
  return `${action.tool === 'read_file' ? 'reading' : 'editing'} ${p.path}`;
}

// Returns the exit code. Always 0: the answer is in the JSON, and a hook
// that errors any other way would let the call through.
export async function runHook(ctx: Context, stdin: string): Promise<number> {
  let input: HookInput;
  try {
    input = JSON.parse(stdin) as HookInput;
  } catch {
    deny(ctx, 'Riskbound could not read the tool call it was given, so it did not let it run.');
    return 0;
  }
  const event = input.hook_event_name ?? 'PreToolUse';
  if (event === 'PostToolUse' || event === 'PostToolUseFailure') {
    await report(ctx, input, event === 'PostToolUse');
    return 0;
  }
  if (event !== 'PreToolUse') return 0;

  const projectDir = ctx.env.CLAUDE_PROJECT_DIR || input.cwd || ctx.cwd;
  const action = toAction(input, projectDir, ctx.home);
  if (!action) return 0;

  const failOpen = ctx.env.RISKBOUND_FAIL_OPEN === '1';
  const unreachable = (why: string) => {
    if (failOpen) {
      ctx.io.err(`riskbound: ${why}. Letting it run (RISKBOUND_FAIL_OPEN=1).`);
      return 0;
    }
    deny(ctx, `Riskbound could not check ${describe(action)} (${why}), so it did not let it run. Ask the developer to check that Riskbound is running.`);
    return 0;
  };

  let config: HookConfig;
  try {
    config = loadHookConfig(ctx);
  } catch (err) {
    return unreachable((err as Error).message);
  }
  const api = new Api(ctx.fetch, config.apiUrl, config.agentKey);

  let decision: Decision;
  try {
    decision = await api.request<Decision>('POST', '/v1/decisions', {
      agent: config.agent,
      tool: action.tool,
      params: action.params,
      via: 'sdk',
      ...(input.tool_use_id ? { idempotency_key: `${config.agent}:${input.tool_use_id}` } : {}),
    });
  } catch (err) {
    // An answer of "no" is not an outage. A key that is revoked, bound to
    // another agent or refused by the organisation (docs/adr/0034) is turned
    // down whatever RISKBOUND_FAIL_OPEN says: failing open is for when
    // Riskbound cannot be asked, not for when it has said no.
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      deny(
        ctx,
        `Riskbound refused the hook's key (${err.status}), so it did not let ${describe(action)} run. Ask the developer to run \`riskbound hook install claude-code\` again, which makes a key for this agent.`,
      );
      return 0;
    }
    return unreachable(err instanceof ApiError ? `the API answered ${err.status}` : 'the API did not answer');
  }

  if (decision.outcome === 'allow') {
    saveState(input.tool_use_id, decision.id);
    return 0;
  }
  if (decision.outcome === 'block' || decision.outcome === 'dry_run') {
    deny(ctx, `Riskbound blocked ${describe(action)} (rule: ${decision.reasons.join(', ')}). Do not try to get around it; tell the developer what you wanted to do instead.`);
    return 0;
  }

  // Ask a person: wait for the answer in Riskbound.
  ctx.io.err(`riskbound: ${describe(action)} is waiting for a person to approve it in Riskbound.`);
  const waitSeconds = Number(ctx.env.RISKBOUND_HOOK_WAIT) || DEFAULT_WAIT_SECONDS;
  for (let polls = Math.ceil((waitSeconds * 1000) / POLL_MS); polls > 0; polls--) {
    await ctx.sleep(POLL_MS);
    let current: Decision;
    try {
      current = await api.request<Decision>('GET', `/v1/decisions/${decision.id}`);
    } catch {
      continue;
    }
    if (current.status === 'approved') {
      saveState(input.tool_use_id, decision.id);
      return 0;
    }
    if (current.status !== 'pending_approval') {
      deny(ctx, `A person did not approve ${describe(action)} in Riskbound (${current.status.replace(/_/g, ' ')}). Tell the developer what you wanted to do instead.`);
      return 0;
    }
  }
  deny(ctx, `No one approved ${describe(action)} in Riskbound within ${waitSeconds} seconds, so it did not run. Try again when the developer is ready to approve it in the dashboard; each try is a new request.`);
  return 0;
}

// After a call: tell Riskbound how it ended, for the record and the track
// record. A failure to report never affects Claude Code.
async function report(ctx: Context, input: HookInput, ok: boolean) {
  const decisionId = takeState(input.tool_use_id);
  if (!decisionId) return;
  try {
    const config = loadHookConfig(ctx);
    const api = new Api(ctx.fetch, config.apiUrl, config.agentKey);
    await api.request('POST', `/v1/decisions/${decisionId}/result`, {
      status: ok ? 'executed' : 'failed',
      ...(ok ? {} : { detail: String(input.error ?? 'The tool call failed').slice(0, 2000) }),
    });
  } catch {
    // The decision stays recorded without a result.
  }
}

// ---- Installing into Claude Code's settings

export type HookScope = 'user' | 'project';

export function settingsPath(ctx: Context, scope: HookScope): string {
  return scope === 'user'
    ? join(ctx.home, '.claude', 'settings.json')
    : join(ctx.cwd, '.claude', 'settings.json');
}

const isOurs = (entry: { hooks?: { command?: string }[] }) =>
  (entry.hooks ?? []).some((h) => typeof h.command === 'string' && h.command.includes('hook claude-code'));

type Settings = { hooks?: Record<string, { matcher?: string; hooks?: { type: string; command: string; timeout?: number }[] }[]> } & Record<string, unknown>;

// Adds the hook to a Claude Code settings file, keeping everything else in
// it. Running it again replaces the old entries instead of adding more.
export function addHookToSettings(settings: Settings, command: string): Settings {
  const out: Settings = { ...settings, hooks: { ...(settings.hooks ?? {}) } };
  const matcher = GOVERNED_TOOLS.join('|');
  const entry = (timeout: number) => ({ matcher, hooks: [{ type: 'command', command, timeout }] });
  for (const [event, timeout] of [
    ['PreToolUse', 600],
    ['PostToolUse', 30],
    ['PostToolUseFailure', 30],
  ] as const) {
    const kept = (out.hooks![event] ?? []).filter((e) => !isOurs(e));
    out.hooks![event] = [...kept, entry(timeout)];
  }
  return out;
}

export function removeHookFromSettings(settings: Settings): Settings {
  if (!settings.hooks) return settings;
  const hooks: NonNullable<Settings['hooks']> = {};
  for (const [event, entries] of Object.entries(settings.hooks)) {
    const kept = entries.filter((e) => !isOurs(e));
    if (kept.length > 0) hooks[event] = kept;
  }
  const out: Settings = { ...settings, hooks };
  if (Object.keys(hooks).length === 0) delete out.hooks;
  return out;
}

function readSettings(file: string): Settings {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Settings;
  } catch {
    throw new CliError(`${file} is not valid JSON. Fix it, then run this again.`);
  }
}

function writeSettings(file: string, settings: Settings) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}

export function saveHookConfig(home: string, config: HookConfig) {
  const file = hookConfigPath(home);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function installHook(ctx: Context, opts: { scope: HookScope; config: HookConfig }) {
  saveHookConfig(ctx.home, opts.config);
  const file = settingsPath(ctx, opts.scope);
  writeSettings(file, addHookToSettings(readSettings(file), `${ctx.self} hook claude-code`));
  return file;
}

export function uninstallHook(ctx: Context, scope: HookScope) {
  const file = settingsPath(ctx, scope);
  if (!existsSync(file)) return null;
  writeSettings(file, removeHookFromSettings(readSettings(file)));
  return file;
}

// ---- The coding-agent policy

interface PolicyVersion {
  version: number;
  active: boolean;
}

// Makes sure the live policy has the coding-agent rules. With no live
// policy, the pack becomes it. With one, the rules are added to it only if
// the person says yes, since that changes what every agent may do.
export async function ensureCodingPolicy(
  ctx: Context,
  api: Api,
  actor: string,
  opts: { addRules?: boolean } = {},
): Promise<void> {
  const versions = await api.request<PolicyVersion[]>('GET', '/v1/policies');
  const live = versions.find((v) => v.active);
  if (!live) {
    await activate(api, CODING_AGENT_POLICY, 'The coding-agent policy, from riskbound hook install', actor);
    ctx.io.out('No policy was live, so the coding-agent policy is now live.');
    return;
  }
  const { source } = await api.request<{ source: string }>('GET', `/v1/policies/${live.version}`);
  if (source.includes('@id("shell-routine")')) {
    ctx.io.out(`Policy v${live.version} already has the coding-agent rules.`);
    return;
  }
  // --add-rules answers the question for a scripted install.
  const answer = opts.addRules
    ? 'y'
    : await ctx.io.ask(
        `Add the coding-agent rules to your live policy (v${live.version})? Your other rules stay as they are. [y/N] `,
      );
  if (answer?.trim().toLowerCase() !== 'y') {
    ctx.io.out(`Policy v${live.version} is unchanged. Until it has rules for shell, read_file, edit_file,`);
    ctx.io.out('web_fetch and web_search, Riskbound blocks those actions. To add them, run');
    ctx.io.out('`riskbound hook install claude-code --add-rules`, or copy them from');
    ctx.io.out('policies/coding-agents/ in the Riskbound repository.');
    return;
  }
  await activate(
    api,
    `${source.trimEnd()}\n\n${CODING_AGENT_POLICY}`,
    'Add the coding-agent rules, from riskbound hook install',
    actor,
  );
  ctx.io.out(`Added the coding-agent rules. Policy v${live.version + 1} is live.`);
}

async function activate(api: Api, source: string, note: string, actor: string) {
  const created = await api.request<{ version: number }>('POST', '/v1/policies', { source, note });
  await api.request('POST', `/v1/policies/${created.version}/activate`, { actor });
}
