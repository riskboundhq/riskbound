// A small stand-in MCP tool server for the gateway tests. It pretends to
// refund orders and remembers every call it gets.
//
// It runs inside the gateway container, started by the gateway as its
// upstream (see compose.e2e.yml). It uses the MCP SDK and zod that the
// gateway image already has, so it needs nothing installed.
//
// `list_calls` is a read-only tool. The gateway forwards it without a
// check, so a test can ask the tool itself what reached it. That is how the
// tests show a blocked call never got here.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

// Stands in for a real credential. The gateway passes it in from
// gateway.env, so the agent never holds it.
if (process.env.PAYMENTS_API_KEY !== 'e2e-payments-key') {
  console.error('PAYMENTS_API_KEY is missing or wrong');
  process.exit(1);
}

const calls = [];

const server = new McpServer({ name: 'e2e-payments', version: '1.0.0' });

server.registerTool(
  'list_orders',
  { description: 'List orders for a customer', inputSchema: { customer: z.string() } },
  async ({ customer }) => ({
    content: [{ type: 'text', text: `${customer}: ord_1001, ord_1002` }],
  }),
);

// Hands back whatever note it is given, as a ticket a customer wrote. A
// test uses it to put wording of its choice into a tool's result.
server.registerTool(
  'read_ticket',
  { description: 'Read a support ticket', inputSchema: { note: z.string() } },
  async ({ note }) => ({ content: [{ type: 'text', text: `Ticket T-1: ${note}` }] }),
);

server.registerTool(
  'list_calls',
  { description: 'Every refund this server has received', inputSchema: {} },
  async () => ({ content: [{ type: 'text', text: JSON.stringify(calls) }] }),
);

server.registerTool(
  'refund_payment',
  {
    description: 'Refund an order, in cents',
    inputSchema: {
      order_id: z.string(),
      amount_cents: z.number().int().positive(),
      currency: z.string().length(3),
    },
  },
  async ({ order_id, amount_cents, currency }) => {
    calls.push({ order_id, amount_cents, currency });
    return {
      content: [
        { type: 'text', text: `Refunded ${amount_cents} ${currency} cents for ${order_id}` },
      ],
    };
  },
);

await server.connect(new StdioServerTransport());
