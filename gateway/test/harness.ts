import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { parseConfig } from '../src/config.js';
import { createGatewayServer } from '../src/proxy.js';

export interface UpstreamCall {
  name: string;
  args: Record<string, unknown>;
}

export interface RiskboundRequest {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}

type Outcome = 'allow' | 'ask_human' | 'dry_run' | 'block';

export interface StubOptions {
  // Decides each POST /v1/decisions. Return a status number to fail it.
  decide?: (
    body: Record<string, unknown>,
  ) => { outcome: Outcome; reasons?: string[] } | number;
  // Statuses returned, in order, while an approval is polled. The last repeats.
  polls?: string[];
  // Throw for every request, as if the network were down.
  unreachable?: boolean;
  // How POST /v1/runs/steps answers. Left out, the stub is a Riskbound
  // from before traces and answers 404.
  traces?: 'ok' | number;
  // How POST /v1/results/check answers. Return a status number to fail it,
  // or 'down' as if the network failed for this route only. Left out, the
  // stub is a Riskbound from before result checks and answers 404.
  results?: (
    body: Record<string, unknown>,
  ) => { outcome: 'deliver' | 'withhold'; reasons?: string[] } | number | 'down';
  // How POST /v1/tools/seen answers: whether only approved tools may be
  // used, and the standing of each tool by name (others are "new"). Return
  // a status number to fail it. Left out, the stub is a Riskbound from
  // before approved tools and answers 404.
  tools?: () => { approvedOnly: boolean; status?: Record<string, string> } | number;
  // How POST /v1/passports/check answers a passport. Return 'down' as if
  // the network failed for this route only. Left out, the stub is a
  // Riskbound from before passports and answers 404.
  passports?: (body: { passport: string; audience: string }) =>
    | {
        admitted: boolean;
        reason?: string;
        org?: string;
        agent?: string;
        expiresAt?: string;
      }
    | 'down';
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

// A stand-in for the Riskbound API: records every request and answers from
// the options.
export function riskboundStub(options: StubOptions = {}) {
  const requests: RiskboundRequest[] = [];
  // Key checks are kept apart from the decision traffic tests look at.
  const keyChecks: string[] = [];
  // Tool reports are kept apart too.
  const toolReports: Array<{
    agent: string;
    server: string;
    tools: { name: string; hash: string; description?: string }[];
  }> = [];
  // Passports shown, kept apart as well.
  const passportChecks: Array<{ passport: string; audience: string }> = [];
  // Keys Riskbound treats as revoked, and whether the key check route is
  // down. Tests change these while sessions are open.
  const revoked = new Set<string>();
  const keyCheck = { down: false, status: 200 };
  // What a live key is. A key starting rb_gateway_ is a gateway key bound
  // to `gatewayAgents`; others are agent keys. Tests can change roles and
  // tenants per key.
  const keys = {
    gatewayAgents: ['support-bot', 'billing-bot'],
    roles: new Map<string, string>(),
    tenants: new Map<string, string>(),
  };
  const polls = [...(options.polls ?? ['approved'])];
  let pending: Record<string, unknown> | null = null;

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (options.unreachable) throw new TypeError('fetch failed');
    const url = new URL(String(input));
    if (url.pathname === '/v1/auth/key') {
      const key = (new Headers(init?.headers).get('authorization') ?? '').replace(
        /^Bearer /,
        '',
      );
      keyChecks.push(key);
      if (keyCheck.down) throw new TypeError('fetch failed');
      if (revoked.has(key)) return json(401, { message: 'Unknown or revoked API key' });
      if (keyCheck.status !== 200) return json(keyCheck.status, { message: 'stub' });
      const role =
        keys.roles.get(key) ?? (key.startsWith('rb_gateway_') ? 'gateway' : 'agent');
      return json(200, {
        tenantId: keys.tenants.get(key) ?? 'tenant_1',
        role,
        ...(role === 'gateway' ? { agents: keys.gatewayAgents } : {}),
      });
    }
    if (url.pathname === '/v1/passports/check') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      passportChecks.push(body);
      if (!options.passports) return json(404, { message: 'not found' });
      const answer = options.passports(body);
      if (answer === 'down') throw new TypeError('fetch failed');
      return json(200, {
        admitted: answer.admitted,
        reason: answer.admitted ? null : (answer.reason ?? 'org_not_listed'),
        passport: {
          org: { id: answer.org ?? 'org_partner', name: 'Partner Co' },
          agent: { name: answer.agent ?? 'their-bot' },
          expiresAt: answer.expiresAt ?? new Date(Date.now() + 15 * 60_000).toISOString(),
        },
      });
    }
    if (url.pathname === '/v1/tools/seen') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      toolReports.push(body);
      const answer = options.tools?.();
      if (answer === undefined) return json(404, { message: 'not found' });
      if (typeof answer === 'number') return json(answer, { message: 'stub failure' });
      return json(200, {
        approvedOnly: answer.approvedOnly,
        tools: body.tools.map((t: { name: string }) => ({
          name: t.name,
          status: answer.status?.[t.name] ?? 'new',
        })),
      });
    }
    const request: RiskboundRequest = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    requests.push(request);

    if (request.method === 'POST' && request.path === '/v1/decisions') {
      const answer = options.decide?.(request.body ?? {}) ?? {
        outcome: 'allow' as const,
      };
      if (typeof answer === 'number') return json(answer, { message: 'stub failure' });
      const decision = {
        id: 'dec_1',
        outcome: answer.outcome,
        status: {
          allow: 'allowed',
          ask_human: 'pending_approval',
          dry_run: 'dry_run',
          block: 'blocked',
        }[answer.outcome],
        reasons: answer.reasons ?? [],
        agent: request.body?.agent,
        tool: request.body?.tool,
        policyVersion: 1,
        approval: null,
        createdAt: new Date().toISOString(),
      };
      pending = decision;
      return json(200, decision);
    }
    if (request.method === 'GET' && request.path.startsWith('/v1/decisions/')) {
      const status = polls.length > 1 ? polls.shift()! : polls[0]!;
      return json(200, { ...pending, status });
    }
    if (request.method === 'POST' && request.path.endsWith('/result')) {
      return json(200, { ...pending, status: request.body?.status });
    }
    if (request.method === 'POST' && request.path === '/v1/runs/steps') {
      if (options.traces === 'ok') {
        const body = request.body as {
          steps: unknown[];
          end?: unknown;
          run: { id: string };
        };
        return json(202, {
          accepted: body.steps.length,
          run: { id: body.run.id, status: body.end ? 'ok' : 'open', digest: null },
        });
      }
      if (typeof options.traces === 'number') {
        return json(options.traces, { message: 'stub failure' });
      }
    }
    if (
      request.method === 'POST' &&
      request.path === '/v1/results/check' &&
      options.results
    ) {
      const answer = options.results(request.body ?? {});
      if (answer === 'down') throw new TypeError('fetch failed');
      if (typeof answer === 'number') {
        return json(answer, { code: 'stub', message: 'stub failure' });
      }
      return json(200, {
        outcome: answer.outcome,
        reasons: answer.reasons ?? [],
        findings: [],
        recorded: answer.outcome === 'withhold',
      });
    }
    return json(404, { message: 'not found' });
  }) as typeof fetch;

  return {
    requests,
    keyChecks,
    toolReports,
    passportChecks,
    revoked,
    keyCheck,
    keys,
    fetch: fetchImpl,
  };
}

// A small payments server standing in for a real MCP tool server.
function paymentsServer(calls: UpstreamCall[]): McpServer {
  const server = new McpServer(
    { name: 'payments', version: '2.1.0' },
    { instructions: 'Refunds and order lookups.' },
  );
  server.registerTool(
    'list_orders',
    { description: 'List recent orders', inputSchema: { customer: z.string() } },
    async (args) => {
      calls.push({ name: 'list_orders', args });
      return { content: [{ type: 'text', text: 'ord_1, ord_2' }] };
    },
  );
  server.registerTool(
    'refund_payment',
    {
      description: 'Refund an order',
      inputSchema: {
        order_id: z.string(),
        amount_cents: z.number().int(),
        currency: z.string(),
      },
    },
    async (args) => {
      calls.push({ name: 'refund_payment', args });
      return { content: [{ type: 'text', text: `refunded ${args.amount_cents}` }] };
    },
  );
  server.registerTool(
    'flaky_refund',
    {
      description: 'A refund that the processor declines',
      inputSchema: { amount_cents: z.number() },
    },
    async (args) => {
      calls.push({ name: 'flaky_refund', args });
      return { isError: true, content: [{ type: 'text', text: 'card declined' }] };
    },
  );
  server.registerTool(
    'read_page',
    { description: 'Read a web page', inputSchema: { chars: z.number().int() } },
    async (args) => {
      calls.push({ name: 'read_page', args });
      return { content: [{ type: 'text', text: 'x'.repeat(args.chars) }] };
    },
  );
  server.registerResource(
    'policy-doc',
    'docs://refunds',
    { description: 'Refund rules' },
    async () => ({
      contents: [{ uri: 'docs://refunds', text: 'Refunds within 30 days.' }],
    }),
  );
  return server;
}

export async function startPaymentsServer() {
  const calls: UpstreamCall[] = [];
  const server = paymentsServer(calls);

  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const upstream = new Client({ name: 'riskbound-gateway', version: '0.1.0' });
  await upstream.connect(clientSide);
  return { calls, upstream };
}

// The same payments server, served over MCP Streamable HTTP on a real local
// port. It stands in for a remote tool server. It records the headers of
// every request it gets, and can demand a Bearer token.
export async function startHttpPaymentsServer(options: { token?: string } = {}) {
  const calls: UpstreamCall[] = [];
  // One entry per request: its method and its headers.
  const seen: Array<{ method: string; headers: IncomingHttpHeaders }> = [];
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  const httpServer = createServer((req, res) => {
    void (async () => {
      seen.push({ method: req.method ?? '', headers: req.headers });
      if (options.token && req.headers.authorization !== `Bearer ${options.token}`) {
        res.writeHead(401).end('no');
        return;
      }
      const id = req.headers['mcp-session-id'];
      if (typeof id === 'string') {
        const transport = sessions.get(id);
        if (!transport) {
          res.writeHead(404).end('Session not found');
          return;
        }
        return transport.handleRequest(req, res);
      }
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => void sessions.set(sid, transport),
      });
      await paymentsServer(calls).connect(transport);
      await transport.handleRequest(req, res);
    })().catch(() => res.end());
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    seen,
    // As if the server had restarted: it knows no session any more.
    forgetSessions: () => sessions.clear(),
    async close() {
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

export async function harness(
  stub: StubOptions = {},
  configOverrides: Record<string, unknown> = {},
  gatewayOptions: { traceFlushMs?: number; traceStepsPerRun?: number } = {},
) {
  const { calls, upstream } = await startPaymentsServer();
  const riskbound = riskboundStub(stub);
  const logs: string[] = [];
  const timings: Array<{ tool: string; decisionMs: number; outcome: string }> = [];

  const config = parseConfig({
    agent: 'support-bot',
    riskbound: {
      baseUrl: 'http://riskbound.test',
      approvalPollMs: 5,
      approvalTimeoutMs: 2000,
    },
    upstream: { command: 'unused-in-tests' },
    readOnlyTools: ['list_orders'],
    tools: {
      refund_payment: { tool: 'refund', params: { amount_minor: 'amount_cents' } },
    },
    ...configOverrides,
  });

  const gateway = createGatewayServer({
    config,
    upstream,
    apiKey: 'rb_gateway_test',
    fetch: riskbound.fetch,
    log: (m) => logs.push(m),
    onTiming: (t) => timings.push(t),
    ...gatewayOptions,
  });

  const [gatewaySide, agentSide] = InMemoryTransport.createLinkedPair();
  await gateway.connect(gatewaySide);
  const agent = new Client({ name: 'test-agent', version: '1.0.0' });
  await agent.connect(agentSide);

  return {
    agent,
    gateway,
    calls,
    requests: riskbound.requests,
    toolReports: riskbound.toolReports,
    logs,
    timings,
  };
}

export const REFUND = { order_id: 'ord_2291', amount_cents: 48000, currency: 'USD' };

export function text(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> })
    .content;
  return content?.find((c) => c.type === 'text')?.text ?? '';
}
