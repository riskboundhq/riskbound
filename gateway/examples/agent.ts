// Plays the part of an agent. It talks to the payments server twice: once
// directly and once through the gateway, so the cost of the check can be
// measured. Needs a running backend and RISKBOUND_API_KEY, a gateway key bound
// to support-bot (npm run db:seed:dev prints one).
//
//   PAYMENTS_API_KEY=demo RISKBOUND_API_KEY=rb_gateway_... npx tsx examples/agent.ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';

const env = { ...getDefaultEnvironment(), ...(process.env as Record<string, string>) };

async function connect(label: string, command: string, args: string[]) {
  const client = new Client({ name: `example-agent (${label})`, version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({ command, args, env, stderr: 'inherit' }),
  );
  return client;
}

const text = (result: unknown) =>
  ((result as { content?: Array<{ text?: string }> }).content ?? [])
    .map((c) => c.text)
    .join(' ');

async function time(client: Client, runs: number, amountCents: number) {
  const ms: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    await client.callTool({
      name: 'refund_payment',
      arguments: { order_id: `ord_t${i}`, amount_cents: amountCents, currency: 'USD' },
    });
    ms.push(performance.now() - started);
  }
  ms.sort((a, b) => a - b);
  const pick = (p: number) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))]!;
  return { p50: pick(0.5), p95: pick(0.95) };
}

const direct = await connect('direct', 'node', [
  '--import',
  'tsx',
  'examples/payments-server.ts',
]);
const gated = await connect('gateway', 'node', [
  'dist/main.js',
  '--config',
  'examples/gateway.json',
]);

console.log(
  'Tools through the gateway:',
  (await gated.listTools()).tools.map((t) => t.name),
);
console.log(
  'Read-only lookup:',
  text(
    await gated.callTool({
      name: 'list_orders',
      arguments: { customer: 'cus_42' },
    }),
  ),
);

for (const [label, cents] of [
  ['$40 refund', 4000],
  ['$900 refund', 90000],
] as const) {
  const result = await gated.callTool({
    name: 'refund_payment',
    arguments: { order_id: 'ord_1001', amount_cents: cents, currency: 'USD' },
  });
  console.log(`${label}:`, result.isError ? `refused - ${text(result)}` : text(result));
}

// Warm both paths, then time small refunds that policy allows.
await time(direct, 3, 100);
await time(gated, 3, 100);
const runs = Number(process.env.RUNS ?? 20);
const d = await time(direct, runs, 100);
const g = await time(gated, runs, 100);
console.log(
  `Direct:  p50 ${d.p50.toFixed(1)} ms, p95 ${d.p95.toFixed(1)} ms (${runs} calls)`,
);
console.log(
  `Gateway: p50 ${g.p50.toFixed(1)} ms, p95 ${g.p95.toFixed(1)} ms (${runs} calls)`,
);
console.log(`Added by the check: p50 ${(g.p50 - d.p50).toFixed(1)} ms`);

if (process.env.ASK_FOR_APPROVAL === '1') {
  console.log('$480 refund: waiting for someone to approve it in the dashboard...');
  const result = await gated.callTool(
    {
      name: 'refund_payment',
      arguments: { order_id: 'ord_1003', amount_cents: 48000, currency: 'USD' },
    },
    undefined,
    { timeout: 120_000, resetTimeoutOnProgress: true },
  );
  console.log(
    '$480 refund:',
    result.isError ? `refused - ${text(result)}` : text(result),
  );
}

await direct.close();
await gated.close();
