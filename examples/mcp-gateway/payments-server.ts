// An ordinary MCP tool server for a fake payments API. It knows nothing
// about Riskbound. The gateway sits in front of it, so this file never
// changes to add the checks.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

// Stands in for a real credential. Only the gateway holds it and passes it
// in, so the agent never sees it.
if (!process.env.PAYMENTS_API_KEY) {
  console.error('PAYMENTS_API_KEY is not set');
  process.exit(1);
}

const server = new McpServer({ name: 'fake-payments', version: '1.0.0' });

server.registerTool(
  'list_orders',
  {
    description: 'List recent orders for a customer',
    inputSchema: { customer: z.string() },
  },
  async ({ customer }) => ({
    content: [{ type: 'text', text: `${customer}: ord_1001, ord_1002, ord_1003` }],
  }),
);

server.registerTool(
  'refund_payment',
  {
    description: 'Refund an order. The amount is in cents.',
    inputSchema: {
      order_id: z.string(),
      amount_cents: z.number().int().positive(),
      currency: z.string().length(3),
    },
  },
  async ({ order_id, amount_cents, currency }) => ({
    content: [
      {
        type: 'text',
        text: `Refunded ${(amount_cents / 100).toFixed(2)} ${currency} on ${order_id}`,
      },
    ],
  }),
);

await server.connect(new StdioServerTransport());
