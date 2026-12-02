// The HTTP version of examples/agent.ts. It starts the gateway in HTTP mode,
// then connects to it over the network as a remote agent would, with its
// agent key as a Bearer token. The gateway decides with its own gateway key.
// It times read-only calls (no check) against checked calls on the same
// connection, so the difference is the check. Needs a running backend, an
// agent key and a gateway key bound to support-bot (npm run db:seed:dev
// prints both).
//
//   PAYMENTS_API_KEY=demo RISKBOUND_AGENT_KEY=rb_agent_... \
//     RISKBOUND_GATEWAY_KEY=rb_gateway_... npx tsx examples/agent-http.ts
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const key = process.env.RISKBOUND_AGENT_KEY;
if (!key) throw new Error('RISKBOUND_AGENT_KEY is not set');
const gatewayKey = process.env.RISKBOUND_GATEWAY_KEY;
if (!gatewayKey) throw new Error('RISKBOUND_GATEWAY_KEY is not set');
const port = Number(process.env.PORT ?? 8310);

// The stdio example config plus a listen block that allows this one key.
// Only the key's hash goes in the file.
const config = JSON.parse(await readFile('examples/gateway.json', 'utf8'));
delete config.agent;
config.listen = {
  port,
  agents: [
    {
      agent: 'support-bot',
      keySha256: createHash('sha256').update(key).digest('hex'),
    },
  ],
};
const configFile = join(
  await mkdtemp(join(tmpdir(), 'riskbound-gateway-')),
  'gateway.json',
);
await writeFile(configFile, JSON.stringify(config, null, 2));

// The gateway holds its own key. The agent's key stays with the agent.
const gatewayEnv: NodeJS.ProcessEnv = { ...process.env, RISKBOUND_API_KEY: gatewayKey };
delete gatewayEnv.RISKBOUND_AGENT_KEY;
const gateway = spawn('node', ['dist/main.js', '--config', configFile], {
  env: gatewayEnv,
  stdio: ['ignore', 'inherit', 'pipe'],
});
await new Promise<void>((resolve, reject) => {
  gateway.once('exit', (code) => reject(new Error(`gateway exited with ${code}`)));
  gateway.stderr!.on('data', (chunk: Buffer) => {
    process.stderr.write(chunk);
    if (chunk.toString().includes('ready:')) resolve();
  });
});
const url = new URL(`http://127.0.0.1:${port}/mcp`);

const text = (result: unknown) =>
  ((result as { content?: Array<{ text?: string }> }).content ?? [])
    .map((c) => c.text)
    .join(' ');

// Without a key the gateway refuses to talk at all.
const anonymous = new Client({ name: 'no-key', version: '1.0.0' });
await anonymous
  .connect(new StreamableHTTPClientTransport(url))
  .then(() => console.log('No key: connected (unexpected)'))
  .catch((err: Error) => console.log('No key: refused -', err.message));

const agent = new Client({ name: 'example-agent (http)', version: '1.0.0' });
await agent.connect(
  new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
  }),
);

console.log(
  'Tools over HTTP:',
  (await agent.listTools()).tools.map((t) => t.name),
);
for (const [label, cents] of [
  ['$40 refund', 4000],
  ['$900 refund', 90000],
] as const) {
  const result = await agent.callTool({
    name: 'refund_payment',
    arguments: { order_id: 'ord_1001', amount_cents: cents, currency: 'USD' },
  });
  console.log(`${label}:`, result.isError ? `refused - ${text(result)}` : text(result));
}

async function time(
  name: string,
  args: (i: number) => Record<string, unknown>,
  runs: number,
) {
  const ms: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    await agent.callTool({ name, arguments: args(i) });
    ms.push(performance.now() - started);
  }
  ms.sort((a, b) => a - b);
  const pick = (p: number) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))]!;
  return { p50: pick(0.5), p95: pick(0.95) };
}

const lookup = () => ({ customer: 'cus_42' });
const refund = (i: number) => ({
  order_id: `ord_h${i}`,
  amount_cents: 100,
  currency: 'USD',
});
await time('list_orders', lookup, 3);
await time('refund_payment', refund, 3);
const runs = Number(process.env.RUNS ?? 20);
const u = await time('list_orders', lookup, runs);
const c = await time('refund_payment', refund, runs);
console.log(
  `Unchecked over HTTP: p50 ${u.p50.toFixed(1)} ms, p95 ${u.p95.toFixed(1)} ms (${runs} calls)`,
);
console.log(
  `Checked over HTTP:   p50 ${c.p50.toFixed(1)} ms, p95 ${c.p95.toFixed(1)} ms (${runs} calls)`,
);
console.log(`Added by the check: p50 ${(c.p50 - u.p50).toFixed(1)} ms`);

await agent.close();
gateway.kill('SIGTERM');
