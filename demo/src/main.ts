// The live demo in one command. Seeds a fresh demo tenant, then runs two
// agents that act on their own through the real Riskbound gateway for a few
// minutes. See README.md for the presenter script.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  EXPECTED,
  LIMITS,
  Scenario,
  type AgentKey,
  type PlannedCall,
} from './scenario.ts';

const demoDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoDir = resolve(demoDir, '..');
const gatewayMain = join(repoDir, 'gateway', 'dist', 'main.js');

const baseUrl = process.env.RISKBOUND_URL ?? 'http://localhost:8200';
const dashboardUrl = process.env.DASHBOARD_URL ?? 'http://localhost:3210';
const minutes = Number(process.env.DEMO_MINUTES ?? 4);
const seed = Number(process.env.DEMO_SEED ?? 7);
const burstAtSeconds = Number(process.env.DEMO_BURST_AT ?? 75);
const maxPending = Number(process.env.DEMO_MAX_PENDING ?? 4);
// Under the backend's approval TTL (900 s by default), so the backend decides
// when an approval runs out, not the gateway.
const approvalWaitMs = 14 * 60 * 1000;

const tty = process.stdout.isTTY;
const paint = (code: number) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = paint(32);
const red = paint(31);
const yellow = paint(33);
const cyan = paint(36);
const dim = paint(2);
const bold = paint(1);

const say = (line: string) => console.log(line);
const clock = () => new Date().toTimeString().slice(0, 8);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fail(message: string): never {
  console.error(red(message));
  process.exit(1);
}

interface Seeded {
  tenantName: string;
  agentKey: string;
  adminKey: string;
  // The gateway decides with this key, bound to the demo agents (ADR 0012).
  gatewayKey: string;
}

// Runs scripts/seed-demo.ts in the backend and reads its last line.
async function seedTenant(): Promise<Seeded> {
  const child = spawn('npm', ['run', '--silent', 'db:seed:demo'], {
    cwd: repoDir,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  child.stdout.on('data', (d: Buffer) => (out += d.toString()));
  const code = await new Promise<number | null>((r) => child.on('close', r));
  const line = out.split('\n').find((l) => l.startsWith('RISKBOUND_DEMO '));
  if (code !== 0 || !line) {
    fail(`Seeding failed (exit ${code}). Is Postgres up and migrated?\n${out}`);
  }
  return JSON.parse(line.slice('RISKBOUND_DEMO '.length)) as Seeded;
}

async function checkBackend() {
  try {
    const res = await fetch(`${baseUrl}/health`);
    if (!res.ok) throw new Error(`status ${res.status}`);
  } catch (err) {
    fail(
      `The backend at ${baseUrl} is not answering (${(err as Error).message}).\n` +
        'Start it first: npm run start:dev in the repo root.',
    );
  }
}

// One gateway config per agent. The gateway starts its own copy of the demo
// tool server and hands it the credential.
async function writeGatewayConfig(dir: string, agent: AgentKey): Promise<string> {
  const config = {
    agent,
    riskbound: {
      baseUrl,
      apiKeyEnv: 'RISKBOUND_API_KEY',
      approvalTimeoutMs: approvalWaitMs,
      approvalPollMs: 1500,
    },
    upstream: {
      command: process.execPath,
      args: ['--import', 'tsx', join(demoDir, 'src', 'tool-server.ts')],
      cwd: demoDir,
      env: { DEMO_PAYMENTS_KEY: '${DEMO_PAYMENTS_KEY}' },
    },
    readOnlyTools: ['lookup_customer'],
    tools: {
      refund_payment: { tool: 'refund', params: { amount_minor: 'amount_cents' } },
      apply_account_credit: {
        tool: 'credit',
        params: { amount_minor: 'amount_cents' },
      },
    },
  };
  const path = join(dir, `${agent}.json`);
  await writeFile(path, JSON.stringify(config, null, 2));
  return path;
}

async function connectGateway(agent: AgentKey, configPath: string, gatewayKey: string) {
  const client = new Client({ name: `${agent} (demo agent)`, version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [gatewayMain, '--config', configPath],
      env: {
        ...getDefaultEnvironment(),
        RISKBOUND_API_KEY: gatewayKey,
        // Stands in for the payments credential. Only the gateway has it.
        DEMO_PAYMENTS_KEY: 'demo-only-not-a-real-key',
      },
      stderr: 'inherit',
    }),
  );
  return client;
}

const totals = new Map<string, number>();
const count = (label: string) => totals.set(label, (totals.get(label) ?? 0) + 1);

function describe(call: PlannedCall): string {
  const amount =
    call.amountMinor === null ? '' : `$${(call.amountMinor / 100).toFixed(2)}`;
  const target = String(call.args.order_id ?? call.args.customer_id ?? '');
  return `${call.agent.padEnd(11)} ${call.tool.padEnd(20)} ${amount.padStart(9)}  ${target.padEnd(10)}`;
}

function resultText(result: unknown): string {
  return ((result as { content?: Array<{ text?: string }> }).content ?? [])
    .map((c) => c.text ?? '')
    .join(' ');
}

// Lets one decision request through at a time, so the dashboard changes at
// an even pace. A slot is freed when the call ends, when it starts waiting
// for a person, or after two seconds, whichever comes first.
let laneTail: Promise<void> = Promise.resolve();
async function takeLane(): Promise<() => void> {
  const previous = laneTail;
  let release!: () => void;
  laneTail = new Promise<void>((resolve) => (release = resolve));
  await previous;
  let done = false;
  const free = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    release();
  };
  const timer = setTimeout(free, 2000);
  return free;
}

// Sends one call and prints what happened. Resolves when the call is over,
// which for an approval means when a person has decided.
async function run(client: Client, call: PlannedCall, pending: Set<PlannedCall>) {
  let waiting = false;
  const free = await takeLane();
  try {
    const result = await client.callTool(
      { name: call.tool, arguments: call.args },
      undefined,
      {
        timeout: approvalWaitMs + 60_000,
        resetTimeoutOnProgress: true,
        onprogress: () => {
          free();
          if (waiting) return;
          waiting = true;
          pending.add(call);
          count('asked a person');
          say(
            `${dim(clock())}  ${describe(call)} ${yellow('WAITING')}  for a person to approve in the dashboard`,
          );
        },
      },
    );
    const text = resultText(result);
    if (result.isError) {
      const reason = /\(([^)]+)\)/.exec(text)?.[1] ?? text;
      const label = waiting ? 'REJECTED' : 'BLOCKED ';
      count(waiting ? 'rejected or expired' : `blocked: ${reason}`);
      say(`${dim(clock())}  ${describe(call)} ${red(label)}  ${reason}`);
    } else {
      count(waiting ? 'approved' : 'allowed');
      const label = waiting ? green('APPROVED') : green('ALLOWED ');
      say(`${dim(clock())}  ${describe(call)} ${label}  ${dim(text)}`);
    }
  } catch (err) {
    count('errors');
    say(
      `${dim(clock())}  ${describe(call)} ${red('ERROR   ')}  ${(err as Error).message}`,
    );
  } finally {
    free();
    pending.delete(call);
  }
}

// One agent acting on its own until the deadline.
async function agentLoop(
  agent: AgentKey,
  client: Client,
  scenario: Scenario,
  pending: Set<PlannedCall>,
  started: number,
  deadline: number,
  inFlight: Promise<void>[],
) {
  let burstDone = agent !== 'billing-bot';
  while (Date.now() < deadline) {
    // Once, show the rate limit: a retry loop gone wrong. Sent well inside a
    // minute so the whole burst lands in one rate-limit window.
    const second = new Date().getSeconds();
    if (!burstDone && Date.now() - started > burstAtSeconds * 1000 && second < 40) {
      burstDone = true;
      say(cyan(`${clock()}  ${agent} gets stuck in a retry loop and sends a burst...`));
      for (const call of scenario.burst(agent)) inFlight.push(run(client, call, pending));
    } else {
      const call = scenario.next(agent, pending.size);
      inFlight.push(run(client, call, pending));
    }
    await sleep(scenario.delayMs(agent));
  }
}

async function main() {
  if (!existsSync(gatewayMain)) {
    fail(
      'The gateway is not built. Run this once:\n' +
        '  (cd ../sdk && npm install && npm run build)\n' +
        '  (cd ../gateway && npm install && npm run build)',
    );
  }
  await checkBackend();

  let gatewayKey = process.env.RISKBOUND_GATEWAY_KEY;
  if (!gatewayKey) {
    say(dim('Creating a fresh demo tenant...'));
    const seeded = await seedTenant();
    gatewayKey = seeded.gatewayKey;
    say('');
    say(bold(`Demo tenant ready: ${seeded.tenantName}`));
    say(`  Dashboard:  ${dashboardUrl}`);
    say(`  Admin key:  ${bold(seeded.adminKey)}`);
    say(dim('  Sign in with the admin key and your name. The key is shown only now.'));
    say(
      dim(
        `  To run the agents again on this tenant: RISKBOUND_GATEWAY_KEY=${seeded.gatewayKey} npm run demo`,
      ),
    );
    say('');
  }

  for (const [agent, l] of Object.entries(LIMITS)) {
    say(
      dim(
        `  ${agent}: ${l.tool} allowed up to $${l.allowUpToMinor / 100}, ` +
          `a person approves up to $${l.approvalUpToMinor / 100}, ` +
          `blocked above. ${l.ratePerMinute} calls a minute.`,
      ),
    );
  }
  say('');

  if (process.stdin.isTTY && process.env.DEMO_NO_WAIT !== '1') {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    await rl.question(
      bold('Sign in to the dashboard, then press Enter to start the agents. '),
    );
    rl.close();
  }

  const dir = await mkdtemp(join(tmpdir(), 'riskbound-demo-'));
  const agents: AgentKey[] = ['support-bot', 'billing-bot'];
  const clients = new Map<AgentKey, Client>();
  for (const agent of agents) {
    clients.set(
      agent,
      await connectGateway(agent, await writeGatewayConfig(dir, agent), gatewayKey),
    );
  }

  const shutdown = async (code: number) => {
    await Promise.all([...clients.values()].map((c) => c.close().catch(() => undefined)));
    process.exit(code);
  };
  const stop = () => {
    say('');
    say(dim('Stopped. Anything still waiting stays in the dashboard until it expires.'));
    void shutdown(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const scenario = new Scenario({ seed, maxPending });
  const pending = new Set<PlannedCall>();
  const inFlight: Promise<void>[] = [];
  const started = Date.now();
  const deadline = started + minutes * 60 * 1000;
  say(bold(`Agents running for ${minutes} minutes. Expected answers:`));
  for (const [kind, expected] of Object.entries(EXPECTED))
    say(dim(`  ${kind}: ${expected}`));
  say('');

  await Promise.all(
    [...clients].map(([agent, client]) =>
      agentLoop(agent, client, scenario, pending, started, deadline, inFlight),
    ),
  );

  if (pending.size > 0) {
    say('');
    say(
      bold(
        `The agents are done. ${pending.size} action(s) still wait for a person. ` +
          'Approve or reject them in the dashboard. Ctrl-C to stop.',
      ),
    );
  }
  await Promise.all(inFlight);

  say('');
  say(bold('Summary'));
  for (const [label, n] of [...totals.entries()].sort((a, b) => b[1] - a[1])) {
    say(`  ${String(n).padStart(4)}  ${label}`);
  }
  await shutdown(0);
}

await main();
