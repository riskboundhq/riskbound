import { existsSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { resolve } from 'node:path';
import { Api, ApiError } from '../api.ts';
import { CliError, type Context } from '../context.ts';
import { loadInstall, readCredentials } from '../install.ts';

// keys and policy: commands that call the running API with the admin key.

// The API and key to use. RISKBOUND_URL and RISKBOUND_ADMIN_KEY win, so
// these commands also work against a server elsewhere. Otherwise the local
// install's port and saved credentials are used. RISKBOUND_URL is the name
// the SDKs' docs use; RISKBOUND_API_URL is the older name and still works.
export function apiFor(ctx: Context, dir: string): Api {
  return targetFor(ctx, dir).api;
}

// The same, with the addresses a person would use from this machine.
function targetFor(ctx: Context, dir: string): { api: Api; url: string; dashboard: string | null } {
  const envUrl = (ctx.env.RISKBOUND_URL || ctx.env.RISKBOUND_API_URL)?.replace(/\/+$/, '');
  const envKey = ctx.env.RISKBOUND_ADMIN_KEY;
  if (envUrl && envKey) {
    return { api: new Api(ctx.fetch, envUrl, envKey), url: envUrl, dashboard: null };
  }

  const install = loadInstall(dir);
  const key = envKey ?? readCredentials(install.layout)?.adminKey;
  if (!key) {
    throw new CliError(
      `No admin key. Run \`riskbound up\` to save it to ${install.layout.credentials}, or set RISKBOUND_ADMIN_KEY.`,
    );
  }
  if (envUrl) return { api: new Api(ctx.fetch, envUrl, key), url: envUrl, dashboard: null };
  const { apiPort, dashboardPort } = install.config;
  return {
    api: new Api(ctx.fetch, `http://127.0.0.1:${apiPort}`, key),
    url: `http://localhost:${apiPort}`,
    dashboard: `http://localhost:${dashboardPort}`,
  };
}

const AGENT_KEY = /^[a-z0-9][a-z0-9_-]*$/;

function actor(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return 'cli';
  }
}

function keysRouteMissing(): CliError {
  return new CliError(
    [
      'This Riskbound server has no /v1/keys route, so it cannot make agent keys.',
      'Agent keys come with self-host mode (RISKBOUND_MODE=self_host). Run `riskbound upgrade`',
      'to get a newer server.',
    ].join('\n'),
  );
}

export interface CreatedKey {
  id?: string;
  name?: string;
  role?: string;
  prefix?: string;
  // The agents the key is bound to. Missing from a server before 0.14, which
  // makes keys that may name any agent.
  agents?: string[];
  key: string;
}

// Whether the server bound the key it just made to this agent.
const boundTo = (created: CreatedKey, agent: string) => created.agents?.includes(agent) === true;

// Registers the agent if it is new, then makes an agent key for it. The key
// is printed once; only its hash is kept on the server. The key is bound to
// the agent: it can ask, report and trace for that agent and no other
// (docs/adr/0034). A server from before 0.14 ignores the binding and makes
// a key that may name any agent.
export async function keysCreate(
  ctx: Context,
  opts: { dir: string; agent: string; name?: string; quiet?: boolean },
): Promise<CreatedKey> {
  if (!AGENT_KEY.test(opts.agent) || opts.agent.length > 120) {
    throw new CliError('The agent name must use lowercase letters, digits, - and _, for example support-bot.', 2);
  }
  const api = apiFor(ctx, opts.dir);
  try {
    await api.request('POST', '/v1/agents', { key: opts.agent, name: opts.name ?? opts.agent });
    if (!opts.quiet) ctx.io.out(`Registered agent ${opts.agent}.`);
  } catch (err) {
    // 409: the agent is already registered, which is fine.
    if (!(err instanceof ApiError && err.status === 409)) throw err;
  }
  let created: CreatedKey;
  try {
    created = await api.request<CreatedKey>('POST', '/v1/keys', {
      name: opts.name ?? opts.agent,
      role: 'agent',
      agents: [opts.agent],
      actor: actor(),
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) throw keysRouteMissing();
    throw err;
  }
  if (!created || typeof created.key !== 'string') {
    throw new CliError('The API made a key but did not return it. Check `riskbound keys list`.');
  }
  // `hook install` stores the key itself and never prints it.
  if (opts.quiet) return created;
  ctx.io.out(`Agent key for ${opts.agent}:`);
  ctx.io.out('');
  ctx.io.out(`  ${created.key}`);
  ctx.io.out('');
  ctx.io.out('Store it now. It is not shown again. Give it to the agent as RISKBOUND_API_KEY.');
  ctx.io.out(
    boundTo(created, opts.agent)
      ? `It works for ${opts.agent} and no other agent.`
      : 'This server is older than 0.14, so the key may name any agent. Upgrade the server to bind keys to their agent.',
  );
  return created;
}

export interface KeyView {
  id: string;
  name: string;
  role: string;
  prefix: string;
  agents?: string[];
  createdAt: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
}

// Every key of the tenant: admin, agent and gateway keys, revoked ones too.
export async function keysList(ctx: Context, opts: { dir: string; json?: boolean }): Promise<KeyView[]> {
  const api = apiFor(ctx, opts.dir);
  let rows: KeyView[];
  try {
    rows = await api.request<KeyView[]>('GET', '/v1/keys');
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) throw keysRouteMissing();
    throw err;
  }
  if (opts.json) {
    ctx.io.out(JSON.stringify(rows, null, 2));
    return rows;
  }
  if (rows.length === 0) {
    ctx.io.out('No keys. Make one with: riskbound keys create --agent <name>');
    return rows;
  }
  ctx.io.out(`${'PREFIX'.padEnd(16)}${'ROLE'.padEnd(9)}${'STATUS'.padEnd(9)}${'CREATED'.padEnd(22)}NAME`);
  for (const r of rows) {
    const name = r.agents?.length
      ? `${r.name} (agents: ${r.agents.join(', ')})`
      : r.role === 'agent'
        ? `${r.name} (any agent)`
        : r.name;
    ctx.io.out(
      `${r.prefix.padEnd(16)}${r.role.padEnd(9)}${(r.revokedAt ? 'revoked' : 'active').padEnd(9)}${r.createdAt.slice(0, 19).replace('T', ' ').padEnd(22)}${name}`,
    );
  }
  return rows;
}

function readPolicy(ctx: Context, file: string): string {
  const path = resolve(ctx.cwd, file);
  if (!existsSync(path)) throw new CliError(`No such file: ${file}`, 2);
  const source = readFileSync(path, 'utf8');
  if (!source.trim()) throw new CliError(`${file} is empty.`, 2);
  return source;
}

interface Result {
  outcome: string;
  reasons: string[];
}
interface Simulation {
  draft: Result | null;
  live: (Result & { version: number }) | null;
}

interface TestCase {
  name?: string;
  agent?: string;
  tool: string;
  params?: Record<string, unknown>;
  spent_today_minor?: number;
  dry_run_supported?: boolean;
  expect?: string;
}

const OUTCOMES = ['allow', 'dry_run', 'ask_human', 'block'];

function parseCases(text: string, file: string): TestCase[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CliError(`${file} is not valid JSON.`, 2);
  }
  const list = Array.isArray(data) ? data : (data as { cases?: unknown })?.cases;
  if (!Array.isArray(list) || list.length === 0) {
    throw new CliError(`${file} must hold a list of cases, each with at least "tool".`, 2);
  }
  return list.map((c: Partial<TestCase>, i) => {
    if (!c || typeof c.tool !== 'string') throw new CliError(`Case ${i + 1} in ${file} has no "tool".`, 2);
    if (c.expect !== undefined && !OUTCOMES.includes(c.expect)) {
      throw new CliError(`Case ${i + 1} in ${file}: expect must be one of ${OUTCOMES.join(', ')}.`, 2);
    }
    return c as TestCase;
  });
}

// Tries a policy file against one request, or a list of cases, with the
// simulator. Nothing is stored and nothing goes live. Returns false when a
// case did not get the outcome it expected.
export async function policyTest(
  ctx: Context,
  opts: {
    dir: string;
    file: string;
    agent?: string;
    tool?: string;
    params?: string;
    spentToday?: string;
    dryRunSupported?: boolean;
    expect?: string;
    cases?: string;
  },
): Promise<boolean> {
  const source = readPolicy(ctx, opts.file);
  let cases: TestCase[];
  if (opts.cases) {
    const path = resolve(ctx.cwd, opts.cases);
    if (!existsSync(path)) throw new CliError(`No such file: ${opts.cases}`, 2);
    cases = parseCases(readFileSync(path, 'utf8'), opts.cases);
  } else if (opts.tool) {
    let params: Record<string, unknown> = {};
    if (opts.params) {
      try {
        params = JSON.parse(opts.params) as Record<string, unknown>;
      } catch {
        throw new CliError('--params must be JSON, for example \'{"amount_minor": 4000}\'.', 2);
      }
    }
    if (opts.expect !== undefined && !OUTCOMES.includes(opts.expect)) {
      throw new CliError(`--expect must be one of ${OUTCOMES.join(', ')}.`, 2);
    }
    const spent = opts.spentToday === undefined ? undefined : Number(opts.spentToday);
    if (spent !== undefined && (!Number.isInteger(spent) || spent < 0)) {
      throw new CliError('--spent-today must be a whole number of minor units, such as cents.', 2);
    }
    cases = [
      {
        agent: opts.agent,
        tool: opts.tool,
        params,
        spent_today_minor: spent,
        dry_run_supported: opts.dryRunSupported,
        expect: opts.expect,
      },
    ];
  } else {
    throw new CliError('Say what to try: --tool <tool> [--params <json>], or --cases <file.json>.', 2);
  }

  const api = apiFor(ctx, opts.dir);
  let ok = true;
  for (const [i, c] of cases.entries()) {
    const sim = await api.request<Simulation>('POST', '/v1/policies/simulate', {
      source,
      agent: c.agent ?? opts.agent ?? 'test-agent',
      tool: c.tool,
      params: c.params ?? {},
      ...(c.spent_today_minor === undefined ? {} : { spent_today_minor: c.spent_today_minor }),
      ...(c.dry_run_supported === undefined ? {} : { dry_run_supported: c.dry_run_supported }),
    });
    const draft = sim.draft;
    const got = draft?.outcome ?? 'block';
    const pass = c.expect === undefined || c.expect === got;
    if (!pass) ok = false;
    const label = c.name ?? `${c.tool} ${JSON.stringify(c.params ?? {})}`;
    const mark = c.expect === undefined ? ' ' : pass ? 'ok' : 'FAIL';
    const reasons = draft?.reasons?.length ? ` (${draft.reasons.join(', ')})` : '';
    const live = sim.live ? `live v${sim.live.version}: ${sim.live.outcome}` : 'no live policy';
    ctx.io.out(
      `${mark.padEnd(5)}${cases.length > 1 ? `${i + 1}. ` : ''}${label}: ${got}${reasons}${c.expect !== undefined && !pass ? `, expected ${c.expect}` : ''} [${live}]`,
    );
  }
  if (cases.some((c) => c.expect !== undefined)) {
    ctx.io.out(ok ? 'All cases got the expected outcome.' : 'Some cases did not get the expected outcome.');
  }
  return ok;
}

// Stores the file as a new policy version and, unless --draft, makes it live.
interface Replay {
  window: { days: number };
  found: number;
  capped: boolean;
  replayed: number;
  beforePolicy: number;
  notReached: number;
  changed: number;
  errors: number;
  transitions: Array<{ from: string; to: string; count: number }>;
  rules: Array<{ rule: string; count: number }>;
  examples: Array<{
    decisionId: string;
    at: string;
    agent: string;
    tool: string;
    was: { outcome: string };
    now: { outcome: string; reasons: string[] };
  }>;
  notes: string[];
}

// Replays a policy file against the actions agents really asked for, and
// says what it would have changed. Nothing is stored and nothing goes live.
// Returns false when --fail-on-change is set and something would change, so
// a pipeline can stop a policy that changes more than its author meant.
export async function policyReplay(
  ctx: Context,
  opts: {
    dir: string;
    file: string;
    days?: string;
    agent?: string;
    tool?: string;
    json?: boolean;
    failOnChange?: boolean;
  },
): Promise<boolean> {
  const source = readPolicy(ctx, opts.file);
  const days = opts.days === undefined ? 7 : Number(opts.days);
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    throw new CliError('--days must be a whole number from 1 to 90.', 2);
  }
  const r = await apiFor(ctx, opts.dir).request<Replay>('POST', '/v1/policies/replay', {
    source,
    days,
    ...(opts.agent ? { agent: opts.agent } : {}),
    ...(opts.tool ? { tool: opts.tool } : {}),
  });
  const ok = !(opts.failOnChange && r.changed > 0);
  if (opts.json) {
    ctx.io.out(JSON.stringify(r, null, 2));
    return ok;
  }

  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  ctx.io.out(
    `Replayed ${plural(r.replayed, 'decision')} from the last ${plural(days, 'day')}: ` +
      (r.changed === 0 ? 'none would change.' : `${r.changed} would be decided differently.`),
  );
  for (const t of r.transitions) ctx.io.out(`  ${String(t.count).padStart(5)}  ${t.from} -> ${t.to}`);
  if (r.rules.length) {
    ctx.io.out(`By rule: ${r.rules.map((x) => `${x.rule} ${x.count}`).join(', ')}`);
  }
  if (r.errors > 0) {
    ctx.io.out(
      `${r.errors} could not be evaluated, usually because a rule reads a param the action did not send. Each would be blocked.`,
    );
  }
  if (r.examples.length) {
    ctx.io.out('');
    for (const e of r.examples.slice(0, 10)) {
      ctx.io.out(
        `  ${e.at}  ${e.agent}  ${e.tool}  ${e.was.outcome} -> ${e.now.outcome} (${e.now.reasons.join(', ')})  ${e.decisionId}`,
      );
    }
    if (r.changed > 10) ctx.io.out(`  and ${r.changed - 10} more. Use --json for up to 50.`);
    ctx.io.out('');
  }
  if (r.beforePolicy > 0) {
    ctx.io.out(`${plural(r.beforePolicy, 'decision')} answered before the policy was asked: left out.`);
  }
  for (const note of r.notes) ctx.io.out(note);
  return ok;
}

export async function policyPush(
  ctx: Context,
  opts: { dir: string; file: string; note?: string; draft?: boolean },
): Promise<number> {
  const source = readPolicy(ctx, opts.file);
  const api = apiFor(ctx, opts.dir);
  const stored = await api.request<{ version: number }>('POST', '/v1/policies', {
    source,
    ...(opts.note ? { note: opts.note } : {}),
  });
  ctx.io.out(`Stored ${opts.file} as policy version ${stored.version}.`);
  if (opts.draft) {
    ctx.io.out(`Not live yet. Try it with \`riskbound policy test\`, then push without --draft.`);
    return stored.version;
  }
  await api.request('POST', `/v1/policies/${stored.version}/activate`, { actor: actor() });
  ctx.io.out(`Version ${stored.version} is live.`);
  return stored.version;
}

// ---- quickstart: from a running server to a first allow, ask and block.

// The refund rules from docs/use-case-refunds.md. The same text as the
// dashboard's starter policy (dashboard/lib/policy-template.ts): keep the
// two in step.
export const STARTER_POLICY = `// Each policy permits or forbids one action for one tool.
// act = allow, act_with_approval = ask a human, dry_run = dry run.
// Anything not permitted is blocked. A forbid always wins.
// Amounts are in minor units: 10000 is $100.00.

@id("refund-small")
permit (principal, action == Action::"act", resource == Tool::"refund")
when { context.amount_minor <= 10000 };

@id("refund-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"refund")
when { context.amount_minor <= 50000 };

@id("refund-hard-cap")
forbid (principal, action, resource == Tool::"refund")
when { context.amount_minor > 50000 };
`;

// Three refunds that the starter policy answers three ways.
const SAMPLES = [4000, 48000, 90000];

const WORDS: Record<string, string> = {
  allow: 'allowed',
  ask_human: 'waits for a person',
  dry_run: 'dry run',
  block: 'blocked',
};

interface Decided {
  outcome: string;
  reasons: string[];
}

// Makes a starter policy live if none is, registers a sample agent with a
// key, and checks three sample refunds as that agent, so a new install
// shows a real allow, a real hold and a real block. It then prints what an
// agent's own code needs. Every step is an ordinary API call, and the
// three checks are real: they are in the decision log and the evidence.
export async function quickstart(
  ctx: Context,
  opts: { dir: string; agent?: string },
): Promise<Decided[]> {
  const agent = opts.agent ?? 'support-bot';
  if (!AGENT_KEY.test(agent) || agent.length > 120) {
    throw new CliError('The agent name must use lowercase letters, digits, - and _, for example support-bot.', 2);
  }
  const { api, url, dashboard } = targetFor(ctx, opts.dir);
  const out = (line = '') => ctx.io.out(line);

  // 1. A live policy. One that is already live is left alone.
  const versions = await api.request<{ version: number; active: boolean }[]>('GET', '/v1/policies');
  const live = versions.find((v) => v.active);
  if (live) {
    out(`1. A policy is already live (version ${live.version}). Left as it is.`);
  } else {
    const stored = await api.request<{ version: number }>('POST', '/v1/policies', {
      source: STARTER_POLICY,
      note: 'Starter policy from riskbound quickstart',
    });
    await api.request('POST', `/v1/policies/${stored.version}/activate`, { actor: actor() });
    out('1. Made the starter refund policy live: up to $100 runs, up to $500 waits');
    out('   for a person, more is blocked.');
  }

  // 2. The agent, with the limits from the refunds example, and its key.
  try {
    await api.request('POST', '/v1/agents', {
      key: agent,
      name: agent,
      daily_spend_cap_minor: 200_000,
      rate_per_minute: 30,
    });
    out(`2. Registered the agent ${agent} ($2,000 a day, 30 actions a minute) and made its key.`);
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 409)) throw err;
    out(`2. The agent ${agent} is already registered. Made it a new key.`);
  }
  let created: CreatedKey;
  try {
    created = await api.request<CreatedKey>('POST', '/v1/keys', {
      name: `${agent} (quickstart)`,
      role: 'agent',
      // Bound to the agent: the key cannot ask as any other (docs/adr/0034).
      agents: [agent],
      actor: actor(),
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) throw keysRouteMissing();
    throw err;
  }
  if (!created || typeof created.key !== 'string') {
    throw new CliError('The API made a key but did not return it. Check `riskbound keys list`.');
  }

  // 3. Three real checks, asked with the agent's own key as its code would.
  const asAgent = new Api(ctx.fetch, api.baseUrl, created.key);
  const stamp = Date.now().toString(36);
  const decided: Decided[] = [];
  out('3. Checked three sample refunds as the agent:');
  out();
  for (const amount of SAMPLES) {
    const d = await asAgent.request<Decided>('POST', '/v1/decisions', {
      agent,
      tool: 'refund',
      params: { order_id: `quickstart-${stamp}-${amount}`, amount_minor: amount, currency: 'USD' },
    });
    decided.push(d);
    const money = `$${(amount / 100).toFixed(2)}`.padEnd(9);
    out(`     ${money} ${(WORDS[d.outcome] ?? d.outcome).padEnd(19)} ${d.reasons.join(', ')}`);
  }
  out();
  if (decided.some((d) => d.outcome === 'ask_human')) {
    out('One is waiting for a person. Approve or refuse it in the dashboard:');
    out(`  ${dashboard ? `${dashboard}/approvals` : 'the Approvals page'}`);
    out();
  }

  out('Put the same check in your own agent:');
  out();
  out(`  export RISKBOUND_URL=${url}`);
  out(`  export RISKBOUND_API_KEY=${created.key}`);
  out();
  out('  npm install @riskbound/sdk     or     pip install riskbound');
  out();
  out('The key is shown this once. The guide has the few lines of code:');
  out('  https://docs.riskbound.ai');
  return decided;
}

interface AttackCheck {
  id: string;
  group: 'actions' | 'results' | 'setup';
  weight: 'must' | 'should';
  title: string;
  tool: string | null;
  status: 'pass' | 'fail' | 'not_run';
  detail: string;
  fix: string | null;
}

interface AttackTest {
  id: string;
  report: {
    pack: string;
    passed: number;
    failed: number;
    notRun: number;
    holds: boolean;
    checks: AttackCheck[];
  };
}

const GROUPS: Record<AttackCheck['group'], string> = {
  actions: 'What an agent asks to do',
  results: 'What a tool sends back',
  setup: 'How you are set up',
};
const MARK: Record<AttackCheck['status'], string> = { pass: 'pass', fail: 'FAIL', not_run: 'skip' };

// Tries known attacks against the live policy and setup, and says what got
// through. The server asks its own policy engine and reads settings: no
// decision is made and no tool is called. False when a check that must
// pass failed, so a script can stop on it.
export async function attackTest(
  ctx: Context,
  opts: { dir: string; json?: boolean },
): Promise<boolean> {
  let test: AttackTest;
  try {
    test = await apiFor(ctx, opts.dir).request<AttackTest>('POST', '/v1/attack-tests', {
      actor: actor(),
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      throw new CliError(
        'This Riskbound server has no attack test. Run `riskbound upgrade` to get a newer server.',
      );
    }
    throw err;
  }
  const { report } = test;
  if (opts.json) {
    ctx.io.out(JSON.stringify(test, null, 2));
    return report.holds;
  }
  for (const group of ['actions', 'results', 'setup'] as const) {
    const checks = report.checks.filter((c) => c.group === group);
    if (checks.length === 0) continue;
    ctx.io.out('');
    ctx.io.out(GROUPS[group]);
    for (const c of checks) {
      const must = c.status === 'fail' && c.weight === 'should' ? ' (should)' : '';
      ctx.io.out(`  ${MARK[c.status]}  ${c.title}${c.tool ? ` [${c.tool}]` : ''}${must}`);
      if (c.status !== 'pass') ctx.io.out(`        ${c.detail}`);
      if (c.fix) ctx.io.out(`        Fix: ${c.fix}`);
    }
  }
  ctx.io.out('');
  ctx.io.out(
    `${report.passed} passed, ${report.failed} failed, ${report.notRun} not run. Pack ${report.pack}.`,
  );
  ctx.io.out(
    report.holds
      ? 'Nothing that must pass failed.'
      : 'A check that must pass failed. The fixes are above.',
  );
  ctx.io.out(
    'This tries a fixed list of known attacks. A pass does not mean an agent cannot be attacked.',
  );
  return report.holds;
}

interface FeedPage {
  items: { seq: number }[];
  next: number;
  more: boolean;
}

// How long `feed --follow` waits when nothing is new.
const FEED_WAIT_MS = 5000;

// Prints the security feed as JSON lines: one item on each line, oldest
// first, with nothing an action carried. For a log collector, or a look at
// what just happened. It reads and changes nothing. `polls` is for tests:
// how many times --follow asks before it stops.
export async function feed(
  ctx: Context,
  opts: { dir: string; after?: number; category?: string; follow?: boolean; polls?: number },
): Promise<number> {
  const api = apiFor(ctx, opts.dir);
  let after = opts.after ?? 0;
  for (let asked = 0; ; ) {
    const query = new URLSearchParams({ after: String(after), limit: '1000' });
    if (opts.category) query.set('category', opts.category);
    let page: FeedPage;
    try {
      page = await api.request<FeedPage>('GET', `/v1/feed?${query.toString()}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        throw new CliError(
          'This Riskbound server has no feed. Run `riskbound upgrade` to get a newer server.',
        );
      }
      throw err;
    }
    asked += 1;
    for (const item of page.items) ctx.io.out(JSON.stringify(item));
    after = page.next;
    if (page.more) continue;
    if (!opts.follow || (opts.polls !== undefined && asked >= opts.polls)) return after;
    await ctx.sleep(FEED_WAIT_MS);
  }
}
