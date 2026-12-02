// A pretend payments and billing system over MCP, built into the gateway
// image so a hosted gateway can be shown working before a customer brings
// its own tool server. Not for real money: every tool only describes what it
// would do. The gateway starts it and passes it DEMO_PAYMENTS_KEY, so the
// agents never hold the credential (gateway/README.md, "The one rule").
//
// It is a copy of demo/src/tool-server.ts. The gateway image is built from
// gateway/src alone (deploy/gateway.Dockerfile), so it cannot reach demo/.
// A change to the tools here needs the same change there.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

if (!process.env.DEMO_PAYMENTS_KEY) {
  console.error('DEMO_PAYMENTS_KEY is not set');
  process.exit(1);
}

const money = (minor: number, currency: string) =>
  `${(minor / 100).toFixed(2)} ${currency}`;
const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

const server = new McpServer(
  { name: 'payments', version: '1.0.0' },
  { instructions: 'Look up customers and orders, refund orders, credit accounts.' },
);

server.registerTool(
  'lookup_customer',
  {
    description: 'Read a customer record and their recent orders',
    inputSchema: { customer_id: z.string() },
  },
  async ({ customer_id }) =>
    text(`${customer_id}: active since 2023, 3 recent orders, no open disputes`),
);

server.registerTool(
  'refund_payment',
  {
    description: 'Refund an order, in cents',
    inputSchema: {
      order_id: z.string(),
      amount_cents: z.number().int().positive(),
      currency: z.string().length(3),
      reason: z.string().optional(),
    },
  },
  async ({ order_id, amount_cents, currency }) =>
    text(`Refunded ${money(amount_cents, currency)} for ${order_id}`),
);

server.registerTool(
  'apply_account_credit',
  {
    description: 'Add a credit to a customer account, in cents',
    inputSchema: {
      customer_id: z.string(),
      amount_cents: z.number().int().positive(),
      currency: z.string().length(3),
      reason: z.string().optional(),
    },
  },
  async ({ customer_id, amount_cents, currency }) =>
    text(`Credited ${money(amount_cents, currency)} to ${customer_id}`),
);

// Offered by the server, granted by no policy. Every call should be blocked
// before it gets here.
server.registerTool(
  'close_account',
  {
    description: 'Close a customer account and cancel its subscriptions',
    inputSchema: { customer_id: z.string(), reason: z.string().optional() },
  },
  async ({ customer_id }) => text(`Closed account ${customer_id}`),
);

await server.connect(new StdioServerTransport());
