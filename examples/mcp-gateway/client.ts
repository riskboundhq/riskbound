// Plays the part of the agent's MCP client. It starts the gateway the way
// an MCP client config would, then calls tools as a model would. Swap this
// file for Claude Desktop, Cursor or any MCP client: see README.md.
//
//   PAYMENTS_API_KEY=demo RISKBOUND_API_KEY=rb_gateway_... npm start
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'example-agent', version: '1.0.0' });
await client.connect(
  new StdioClientTransport({
    command: 'node',
    args: ['../../gateway/dist/main.js', '--config', 'gateway.json'],
    env: { ...getDefaultEnvironment(), ...(process.env as Record<string, string>) },
    stderr: 'inherit',
  }),
);

const text = (result: unknown) =>
  ((result as { content?: Array<{ text?: string }> }).content ?? [])
    .map((c) => c.text)
    .join(' ');

async function call(label: string, name: string, args: Record<string, unknown>) {
  const result = await client.callTool(
    { name, arguments: args },
    undefined,
    // A call that waits for a person reports progress, which keeps it alive.
    { timeout: 300_000, resetTimeoutOnProgress: true },
  );
  console.log(`${label}:`, result.isError ? `refused - ${text(result)}` : text(result));
}

console.log(
  'Tools the agent sees:',
  (await client.listTools()).tools.map((t) => t.name),
);
await call('Lookup (read-only, not checked)', 'list_orders', { customer: 'cus_42' });
await call('$40 refund', 'refund_payment', {
  order_id: 'ord_1001',
  amount_cents: 4000,
  currency: 'USD',
});
await call('$900 refund', 'refund_payment', {
  order_id: 'ord_1002',
  amount_cents: 90000,
  currency: 'USD',
});

if (process.env.ASK_FOR_APPROVAL === '1') {
  console.log('$480 refund waits for a person. Approve it in the dashboard,');
  console.log('or with the admin key: see examples/README.md.');
  await call('$480 refund', 'refund_payment', {
    order_id: 'ord_1003',
    amount_cents: 48000,
    currency: 'USD',
  });
}

await client.close();
