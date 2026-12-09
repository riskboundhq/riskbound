// `npm run bench`: how long a check takes, measured against the real stack.
//
// It starts the same stack the end-to-end tests use (the production images
// from deploy/docker-compose.deploy.yml), makes a tenant with the refund
// policy, and times two paths at several load levels:
//
//   SDK      guard() from the call to the moment the action starts. That is
//            the decision round trip: key check, limits, screening, policy,
//            and the signed entry in the evidence log.
//   Gateway  a checked tool call (a small refund) next to a read-only tool
//            call, which the gateway forwards without a check. The
//            difference is what the check adds.
//
// Every call is a small refund the policy allows, so every call is a real
// decision that is written, chained and signed. A call that is not allowed,
// or fails, fails the run: a fast wrong answer is not a result.
//
//   npm run bench                         build, start, measure, tear down
//   E2E_SKIP_BUILD=1 npm run bench        reuse the images from the last run
//   BENCH_CALLS=5000 npm run bench        timed calls for each level (2000)
//   BENCH_LEVELS=1,4,16 npm run bench     callers at once (1,4,16)
//   BENCH_OUT=results.json npm run bench  also write the numbers as JSON
//
// With E2E_API_URL and E2E_ADMIN_KEY set, no stack is started and only the
// SDK path is measured, against that server. It writes real decisions to
// that tenant's log, so point it at a tenant made for the purpose.
//
// The numbers describe the machine they were taken on. docs/benchmark.md
// has the method and the results we publish.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRiskbound } from '@riskbound/sdk';
import { api, hasRoute, type Api } from './api';
import {
  GATEWAY_PORT,
  REPO_DIR,
  RUN_DIR,
  buildImages,
  createTenant,
  down,
  logs,
  startGateway,
  stopGateway,
  up,
  writeRunDir,
} from './stack';
import { apiUrl, isLocal } from './target';

const CALLS = intEnv('BENCH_CALLS', 2000);
const WARMUP = intEnv('BENCH_WARMUP', 200);
const LEVELS = (process.env.BENCH_LEVELS ?? '1,4,16')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isInteger(n) && n > 0);

// The refund rule from docs/use-case-refunds.md, as the tests use it.
const POLICY = `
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

function intEnv(name: string, fallback: number): number {
  const n = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a whole number above 0`);
  return n;
}

interface Stats {
  calls: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
  // Calls finished each second across all callers.
  perSecond: number;
}

function stats(ms: number[], wallMs: number): Stats {
  const sorted = [...ms].sort((a, b) => a - b);
  // Nearest rank: the smallest value with at least p of the calls at or
  // below it.
  const pick = (p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
  return {
    calls: sorted.length,
    p50: pick(0.5),
    p95: pick(0.95),
    p99: pick(0.99),
    max: sorted[sorted.length - 1]!,
    mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
    perSecond: (sorted.length / wallMs) * 1000,
  };
}

// A closed loop: `level` callers, each making its next call when its last
// one returns, until `total` calls are done. `one` returns the time to count
// for that call, in milliseconds.
async function load(
  level: number,
  total: number,
  one: (caller: number, i: number) => Promise<number>,
): Promise<{ ms: number[]; wallMs: number }> {
  const ms: number[] = [];
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: level }, async (_, caller) => {
      for (;;) {
        const i = next++;
        if (i >= total) return;
        ms.push(await one(caller, i));
      }
    }),
  );
  return { ms, wallMs: performance.now() - started };
}

async function measure(
  level: number,
  one: (caller: number, i: number) => Promise<number>,
): Promise<Stats> {
  await load(level, Math.max(WARMUP, level * 10), one);
  const { ms, wallMs } = await load(level, CALLS, one);
  return stats(ms, wallMs);
}

interface Row {
  path: string;
  level: number;
  stats: Stats;
  // How many rules the live policy had, where the run compares policy sizes.
  rules?: number;
  // How many decisions the agent had made in this run before the row.
  decisionsBefore?: number;
}

// Every policy template in policies/, joined into one policy. A stand-in for
// an organisation that governs many tools at once.
function allTemplates(): string {
  const dir = join(REPO_DIR, 'policies');
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, `${d.name}.cedar`)))
    .map((d) => readFileSync(join(dir, d.name, `${d.name}.cedar`), 'utf8'))
    .join('\n');
}

const ruleCount = (source: string) => (source.match(/@id\(/g) ?? []).length;

// guard(), timed from the call to the moment the action starts. The result
// report goes out after, in the background, as a waiting caller would have
// it. Each call still costs the server a decision and a report.
async function benchSdk(
  agentKey: string,
  agent: string,
  runId: string,
  path = 'sdk',
  levels = LEVELS,
  label = 'SDK check',
): Promise<Row[]> {
  const failures: unknown[] = [];
  const riskbound = createRiskbound({
    apiKey: agentKey,
    baseUrl: apiUrl,
    reportResult: 'background',
    onError: (err: unknown) => failures.push(err),
  });
  const refund = riskbound.guard('refund', { agent });
  const rows: Row[] = [];
  for (const level of levels) {
    const s = await measure(level, async (caller, i) => {
      const started = performance.now();
      let actionAt = 0;
      const result = await refund(
        { order_id: `ord_${runId}_${path}${level}_${caller}_${i}`, amount_minor: 100, currency: 'USD' },
        () => {
          actionAt = performance.now();
          return 'refunded';
        },
      );
      if (result.outcome !== 'allow' || !actionAt) {
        throw new Error(`SDK call was not allowed: ${JSON.stringify(result)}`);
      }
      return actionAt - started;
    });
    rows.push({ path, level, stats: s });
    console.log(line(label, level, s));
  }
  // Let the last reports go out before anything is torn down.
  await new Promise((r) => setTimeout(r, 1500));
  if (failures.length) {
    throw new Error(`${failures.length} result reports failed, first: ${String(failures[0])}`);
  }
  return rows;
}

// Two more comparisons through the SDK, each with one caller.
//
// Policy size: the three refund rules, then every template joined. Each is
// measured with an agent that has done nothing yet, so only the policy
// differs.
//
// History: the agent that made every call above, measured again. Each check
// adds up the agent's spend today and counts its actions in the last hour,
// so an agent with a long day behind it waits longer.
async function benchPolicySize(admin: Api, agentKey: string, agent: string, runId: string): Promise<Row[]> {
  const rows: Row[] = [];
  const activate = async (name: string, source: string) => {
    const stored = await admin.post('/v1/policies', { source, note: `bench ${runId} ${name}` });
    await admin.post(`/v1/policies/${stored.version}/activate`, { actor: 'Benchmark' });
  };
  const fresh = async (name: string) => {
    const key = `${agent}-${name}`;
    await admin.post('/v1/agents', { key, name: `Benchmark agent, ${name}` });
    return key;
  };

  await activate('small', POLICY);
  const [small] = await benchSdk(agentKey, await fresh('small'), `${runId}small`, 'sdk-policy-size', [1], 'SDK, 3 rules');
  rows.push({ ...small!, rules: ruleCount(POLICY) });

  // Every decision the first agent made before this point.
  const each = (level: number) => Math.max(WARMUP, level * 10) + CALLS;
  const before = LEVELS.reduce((n, level) => n + each(level), 0) * 2;
  const [busy] = await benchSdk(agentKey, agent, `${runId}busy`, 'sdk-history', [1], 'SDK, busy agent');
  rows.push({ ...busy!, decisionsBefore: before });

  const large = allTemplates();
  await activate('large', large);
  const [big] = await benchSdk(agentKey, await fresh('large'), `${runId}large`, 'sdk-policy-size', [1], `SDK, ${ruleCount(large)} rules`);
  rows.push({ ...big!, rules: ruleCount(large) });
  return rows;
}

type ToolResult = { isError?: boolean; content?: Array<{ type: string; text?: string }> };
const text = (r: unknown) => ((r as ToolResult).content ?? []).map((c) => c.text ?? '').join(' ');

// The gateway in HTTP mode, in its own container, in front of the stand-in
// tool server. One MCP session for each caller.
async function benchGateway(admin: Api, agentKey: string, agent: string, runId: string): Promise<Row[]> {
  const gatewayEnv: Record<string, string> = { PAYMENTS_API_KEY: 'e2e-payments-key' };
  if (await hasRoute(admin, '/v1/gateway-keys')) {
    const made = await admin.post('/v1/gateway-keys', { name: `bench gateway ${runId}`, agents: [agent] });
    gatewayEnv.RISKBOUND_API_KEY = made.key;
  }
  startGateway(
    {
      riskbound: { baseUrl: 'http://api:8000' },
      upstream: {
        command: 'node',
        args: ['/app/gateway/e2e/payments.mjs'],
        env: { PAYMENTS_API_KEY: '${PAYMENTS_API_KEY}' },
      },
      readOnlyTools: ['list_orders', 'list_calls'],
      tools: { refund_payment: { tool: 'refund', params: { amount_minor: 'amount_cents' } } },
      listen: {
        host: '0.0.0.0',
        port: 8310,
        path: '/mcp',
        agents: [{ agent, keySha256: createHash('sha256').update(agentKey).digest('hex') }],
      },
    },
    gatewayEnv,
  );

  const url = new URL(`http://127.0.0.1:${GATEWAY_PORT}/mcp`);
  const clients: Client[] = [];
  const rows: Row[] = [];
  try {
    for (let i = 0; i < Math.max(...LEVELS); i++) {
      const client = new Client({ name: `bench-agent-${i}`, version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { authorization: `Bearer ${agentKey}` } },
        }),
      );
      clients.push(client);
    }

    for (const level of LEVELS) {
      // Read-only: the gateway forwards it to the tool with no check.
      const plain = await measure(level, async (caller) => {
        const started = performance.now();
        const r = await clients[caller]!.callTool({ name: 'list_orders', arguments: { customer: 'cus_1' } });
        const took = performance.now() - started;
        if ((r as ToolResult).isError) throw new Error(`list_orders failed: ${text(r)}`);
        return took;
      });
      rows.push({ path: 'gateway-unchecked', level, stats: plain });
      console.log(line('Gateway, no check', level, plain));

      const checked = await measure(level, async (caller, i) => {
        const started = performance.now();
        const r = await clients[caller]!.callTool({
          name: 'refund_payment',
          arguments: { order_id: `ord_${runId}_g${level}_${caller}_${i}`, amount_cents: 100, currency: 'USD' },
        });
        const took = performance.now() - started;
        if ((r as ToolResult).isError || !text(r).startsWith('Refunded')) {
          throw new Error(`refund_payment was not allowed: ${text(r)}`);
        }
        return took;
      });
      rows.push({ path: 'gateway-checked', level, stats: checked });
      console.log(line('Gateway, checked', level, checked));
    }
  } catch (err) {
    console.log('[bench] Gateway logs:\n' + logs('gateway', 60));
    throw err;
  } finally {
    await Promise.all(clients.map((c) => c.close().catch(() => undefined)));
    stopGateway();
  }
  return rows;
}

const f = (n: number) => n.toFixed(1);

function line(label: string, level: number, s: Stats): string {
  return (
    `[bench] ${label.padEnd(18)} ${String(level).padStart(2)} at once: ` +
    `p50 ${f(s.p50)} ms, p95 ${f(s.p95)} ms, p99 ${f(s.p99)} ms, ${Math.round(s.perSecond)}/s`
  );
}

function table(rows: Row[]): string {
  const out: string[] = [];
  const by = (path: string) => rows.filter((r) => r.path === path);
  const head = '| Callers at once | Median | 95th | 99th | Slowest | Calls a second |\n|---|---|---|---|---|---|';
  const body = (rs: Row[]) =>
    rs
      .map(
        ({ level, stats: s }) =>
          `| ${level} | ${f(s.p50)} ms | ${f(s.p95)} ms | ${f(s.p99)} ms | ${f(s.max)} ms | ${Math.round(s.perSecond)} |`,
      )
      .join('\n');

  out.push('SDK: time from calling guard() to the action starting\n', head, body(by('sdk')), '');
  const checked = by('gateway-checked');
  if (checked.length) {
    out.push('Gateway: a checked tool call, end to end\n', head, body(checked), '');
    out.push('Gateway: a tool call forwarded with no check, for comparison\n', head, body(by('gateway-unchecked')), '');
    out.push(
      'Gateway: what the check adds (checked minus unchecked)\n',
      '| Callers at once | Median | 95th | 99th |\n|---|---|---|---|',
      checked
        .map((c) => {
          const u = by('gateway-unchecked').find((r) => r.level === c.level)!.stats;
          return `| ${c.level} | ${f(c.stats.p50 - u.p50)} ms | ${f(c.stats.p95 - u.p95)} ms | ${f(c.stats.p99 - u.p99)} ms |`;
        })
        .join('\n'),
      '',
    );
  }
  const sizes = by('sdk-policy-size');
  if (sizes.length) {
    out.push(
      'SDK: the same check with a small and a large policy, one caller at a time\n',
      '| Rules in the policy | Median | 95th | 99th |\n|---|---|---|---|',
      sizes.map(({ rules, stats: s }) => `| ${rules} | ${f(s.p50)} ms | ${f(s.p95)} ms | ${f(s.p99)} ms |`).join('\n'),
      '',
    );
  }
  const busy = by('sdk-history')[0];
  const fresh = sizes[0];
  if (busy && fresh) {
    const r = (label: string, s: Stats) => `| ${label} | ${f(s.p50)} ms | ${f(s.p95)} ms | ${f(s.p99)} ms |`;
    out.push(
      'SDK: the same check for a new agent and for a busy one, one caller at a time\n',
      '| Agent | Median | 95th | 99th |\n|---|---|---|---|',
      r('No decisions yet', fresh.stats),
      r(`${busy.decisionsBefore} decisions in the last hour`, busy.stats),
      '',
    );
  }
  return out.join('\n');
}

function tryRun(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'unknown';
  }
}

function machine() {
  return {
    date: new Date().toISOString(),
    commit: tryRun('git', ['-C', REPO_DIR, 'rev-parse', '--short', 'HEAD']),
    target: isLocal ? 'local stack (docker compose, production images)' : new URL(apiUrl).host,
    cpu: cpus()[0]?.model ?? 'unknown',
    cores: cpus().length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    docker: isLocal ? tryRun('docker', ['info', '--format', '{{.ServerVersion}}, {{.NCPU}} CPUs, {{.OperatingSystem}}']) : 'n/a',
    node: process.version,
    calls: CALLS,
    warmup: WARMUP,
    levels: LEVELS,
  };
}

function buildSdk(): void {
  const sdk = join(REPO_DIR, 'sdk');
  const run = (args: string[]) => {
    const r = spawnSync('npm', args, { cwd: sdk, stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`npm ${args.join(' ')} failed in sdk`);
  };
  if (!existsSync(join(sdk, 'node_modules'))) run(['ci', '--no-audit', '--no-fund']);
  run(['run', 'build']);
}

async function main(): Promise<void> {
  if (!LEVELS.length) throw new Error('BENCH_LEVELS must list at least one number');
  buildSdk();

  const runId = Date.now().toString(36);
  const agent = `bench-bot-${runId}`;
  let adminKey = process.env.E2E_ADMIN_KEY ?? '';

  if (isLocal) {
    down();
    rmSync(RUN_DIR, { recursive: true, force: true });
    if (process.env.E2E_SKIP_BUILD !== '1') buildImages();
    writeRunDir();
    up();
    const made = createTenant([`Bench ${runId}`]);
    adminKey = /Admin key: (\S+)/.exec(made.stdout)?.[1] ?? '';
    if (made.code !== 0 || !adminKey) throw new Error(`create-tenant failed: ${made.stderr}`);
  } else if (!adminKey) {
    throw new Error('E2E_API_URL is set, so E2E_ADMIN_KEY must be too');
  }

  try {
    const admin = api(adminKey);
    if (isLocal) {
      const stored = await admin.post('/v1/policies', { source: POLICY, note: `bench ${runId}` });
      await admin.post(`/v1/policies/${stored.version}/activate`, { actor: 'Benchmark' });
    }
    // No rate limit and no daily cap: the benchmark measures the check, not
    // a limit doing its job.
    await admin.post('/v1/agents', { key: agent, name: 'Benchmark agent' });
    const key = await admin.post('/v1/keys', { name: `bench agent ${runId}`, role: 'agent', actor: 'Benchmark' });

    const rows = await benchSdk(key.key, agent, runId);
    if (isLocal) rows.push(...(await benchGateway(admin, key.key, agent, runId)));
    if (isLocal) rows.push(...(await benchPolicySize(admin, key.key, agent, runId)));

    // The log every one of those decisions went into still checks out.
    const verify = await admin.get('/v1/events/verify');
    if (verify.ok !== true) throw new Error(`The evidence log does not verify: ${JSON.stringify(verify)}`);

    const info = machine();
    console.log('\n' + JSON.stringify(info, null, 2) + '\n');
    console.log(table(rows));
    console.log('The evidence log verifies after the run.');
    if (process.env.BENCH_OUT) {
      writeFileSync(process.env.BENCH_OUT, JSON.stringify({ ...info, rows }, null, 2) + '\n');
    }
  } finally {
    if (isLocal && process.env.E2E_KEEP !== '1') down();
  }
}

main().catch((err) => {
  console.error(`[bench] ${(err as Error).message}`);
  process.exitCode = 1;
});
