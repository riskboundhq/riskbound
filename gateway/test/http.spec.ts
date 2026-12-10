import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { parseConfig } from '../src/config.js';
import { hashKey, startHttpGateway, type HttpGateway } from '../src/http.js';
import {
  REFUND,
  riskboundStub,
  startPaymentsServer,
  text,
  type StubOptions,
} from './harness.js';

const SUPPORT_KEY = 'rb_agent_support';
const BILLING_KEY = 'rb_agent_billing';
// The gateway's own key. Every decision is made with it (ADR 0012).
const GATEWAY_KEY = 'rb_gateway_edge';

const open: HttpGateway[] = [];
const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)));
  await Promise.all(open.splice(0).map((g) => g.close()));
});

// A gateway on a real local port, with two agent keys allowed.
async function httpHarness(
  stub: StubOptions = {},
  listenOverrides: Record<string, unknown> = {},
  now?: () => number,
) {
  const { calls, upstream } = await startPaymentsServer();
  const riskbound = riskboundStub(stub);
  const authHeaders: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).endsWith('/v1/auth/key')) {
      authHeaders.push(new Headers(init?.headers).get('authorization') ?? '');
    }
    return riskbound.fetch(input, init);
  }) as typeof fetch;
  const logs: string[] = [];

  const config = parseConfig({
    riskbound: { baseUrl: 'http://riskbound.test', approvalPollMs: 5 },
    upstream: { command: 'unused-in-tests' },
    readOnlyTools: ['list_orders'],
    tools: { refund_payment: { tool: 'refund' } },
    listen: {
      port: 0,
      agents: [
        { agent: 'support-bot', keySha256: hashKey(SUPPORT_KEY) },
        {
          agent: 'billing-bot',
          keySha256: hashKey(BILLING_KEY),
          allowedTools: ['list_orders'],
        },
      ],
      ...listenOverrides,
    },
  });
  const gateway = await startHttpGateway({
    config,
    upstream,
    apiKey: GATEWAY_KEY,
    fetch: fetchImpl,
    log: (m) => logs.push(m),
    now,
  });
  open.push(gateway);
  return {
    gateway,
    upstream,
    calls,
    requests: riskbound.requests,
    passportChecks: riskbound.passportChecks,
    keyChecks: riskbound.keyChecks,
    revoked: riskbound.revoked,
    keyCheck: riskbound.keyCheck,
    keys: riskbound.keys,
    authHeaders,
    logs,
  };
}

async function connect(url: string, key?: string) {
  const client = new Client({ name: 'http-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: key ? { headers: { authorization: `Bearer ${key}` } } : undefined,
  });
  await client.connect(transport);
  clients.push(client);
  return { client, transport };
}

describe('Streamable HTTP', () => {
  it('serves the real server to an agent with an allowed key', async () => {
    const { gateway } = await httpHarness();
    const { client } = await connect(gateway.url, SUPPORT_KEY);

    expect(client.getServerVersion()).toEqual({ name: 'payments', version: '2.1.0' });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'flaky_refund',
      'list_orders',
      'read_page',
      'refund_payment',
    ]);
    expect(gateway.sessionCount()).toBe(1);
  });

  it('checks each call with the gateway key and the agent name of that session', async () => {
    const { gateway, calls, requests, authHeaders } = await httpHarness({
      decide: () => ({ outcome: 'allow' }),
    });
    const { client } = await connect(gateway.url, SUPPORT_KEY);

    const result = await client.callTool({ name: 'refund_payment', arguments: REFUND });

    expect(text(result)).toBe('refunded 48000');
    expect(calls).toEqual([{ name: 'refund_payment', args: REFUND }]);
    expect(requests[0]?.body).toMatchObject({
      agent: 'support-bot',
      tool: 'refund',
      via: 'gateway',
    });
    // The agent's key says who is calling. It never makes the decision.
    expect(authHeaders[0]).toBe(`Bearer ${GATEWAY_KEY}`);
  });

  it('keeps agents apart: each gets its own name, key and tool list', async () => {
    const { gateway, requests, authHeaders, calls } = await httpHarness({
      decide: () => ({ outcome: 'block', reasons: ['refund-hard-cap'] }),
    });
    const support = await connect(gateway.url, SUPPORT_KEY);
    const billing = await connect(gateway.url, BILLING_KEY);

    expect((await billing.client.listTools()).tools.map((t) => t.name)).toEqual([
      'list_orders',
    ]);
    const refused = await billing.client.callTool({
      name: 'refund_payment',
      arguments: REFUND,
    });
    expect(text(refused)).toMatch(/not available to this agent/);
    expect(requests).toEqual([]);

    await support.client.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(requests[0]?.body).toMatchObject({ agent: 'support-bot' });
    // Every request to Riskbound, whatever it is for, carries the gateway's key.
    expect([...new Set(authHeaders)]).toEqual([`Bearer ${GATEWAY_KEY}`]);
    expect(calls).toEqual([]);
    expect(gateway.sessionCount()).toBe(2);
  });

  it('reports progress over HTTP while a call waits for approval', async () => {
    const { gateway, calls } = await httpHarness({
      decide: () => ({ outcome: 'ask_human' }),
      polls: ['pending_approval', 'pending_approval', 'approved'],
    });
    const { client } = await connect(gateway.url, SUPPORT_KEY);
    const progress: string[] = [];

    const result = await client.callTool(
      { name: 'refund_payment', arguments: REFUND },
      undefined,
      { onprogress: (p) => progress.push(p.message ?? '') },
    );

    expect(text(result)).toBe('refunded 48000');
    expect(progress[0]).toBe('Waiting for approval');
    expect(calls).toHaveLength(1);
  });

  it('refuses a request with no key', async () => {
    const { gateway, calls } = await httpHarness();
    await expect(connect(gateway.url)).rejects.toThrow(/401|Bearer/);

    const res = await fetch(gateway.url, { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer/);
    expect(gateway.sessionCount()).toBe(0);
    expect(calls).toEqual([]);
  });

  it('refuses a key that is not on the list, before any session opens', async () => {
    const { gateway, requests } = await httpHarness();
    await expect(connect(gateway.url, 'rb_agent_wrong')).rejects.toThrow(
      /401|not allowed/,
    );
    expect(gateway.sessionCount()).toBe(0);
    expect(requests).toEqual([]);
  });

  it('refuses a session used with a different key', async () => {
    const { gateway, calls } = await httpHarness();
    const { transport } = await connect(gateway.url, SUPPORT_KEY);

    const res = await fetch(gateway.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${BILLING_KEY}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-session-id': transport.sessionId!,
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name: 'list_orders', arguments: { customer: 'c_1' } },
      }),
    });

    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it('answers 404 for an unknown session or another path', async () => {
    const { gateway } = await httpHarness();
    const headers = { authorization: `Bearer ${SUPPORT_KEY}` };
    const unknown = await fetch(gateway.url, {
      method: 'POST',
      headers: { ...headers, 'mcp-session-id': 'nope' },
      body: '{}',
    });
    expect(unknown.status).toBe(404);
    const other = await fetch(new URL('/other', gateway.url), { headers });
    expect(other.status).toBe(404);
  });

  it('opens no session for a first request that is not initialize', async () => {
    const { gateway } = await httpHarness();
    const res = await fetch(gateway.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${SUPPORT_KEY}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(400);
    expect(gateway.sessionCount()).toBe(0);
  });

  it('closes the session when the agent ends it', async () => {
    const { gateway } = await httpHarness();
    const { transport } = await connect(gateway.url, SUPPORT_KEY);
    expect(gateway.sessionCount()).toBe(1);
    await transport.terminateSession();
    expect(gateway.sessionCount()).toBe(0);
  });
});

// Waits for a condition that a gateway timer makes true.
async function eventually(check: () => boolean, ms = 2000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

// A raw tools/call on an open session, to see the status the gateway answers.
async function rawCall(url: string, key: string, sessionId: string) {
  return fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-session-id': sessionId,
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'list_orders', arguments: { customer: 'c_1' } },
    }),
  });
}

describe('revoked keys', () => {
  it('checks the agent key and the gateway key with Riskbound before a session opens', async () => {
    const { gateway, keyChecks } = await httpHarness();
    await connect(gateway.url, SUPPORT_KEY);
    expect(keyChecks).toEqual([SUPPORT_KEY, GATEWAY_KEY]);
    expect(gateway.sessionCount()).toBe(1);
  });

  it('refuses a session for a revoked key, even though its hash is listed', async () => {
    const { gateway, revoked, calls, requests, logs } = await httpHarness();
    revoked.add(SUPPORT_KEY);

    await expect(connect(gateway.url, SUPPORT_KEY)).rejects.toThrow(/401|revoked/);
    expect(gateway.sessionCount()).toBe(0);
    expect(calls).toEqual([]);
    expect(requests).toEqual([]);
    expect(logs.join('\n')).toMatch(/refused a session for agent "support-bot"/);
  });

  it('refuses a session when Riskbound cannot be reached to check the key', async () => {
    const { gateway, keyCheck } = await httpHarness();
    keyCheck.down = true;
    await expect(connect(gateway.url, SUPPORT_KEY)).rejects.toThrow(/503|reached/);

    keyCheck.down = false;
    keyCheck.status = 500;
    await expect(connect(gateway.url, SUPPORT_KEY)).rejects.toThrow(/503|reached/);
    expect(gateway.sessionCount()).toBe(0);
  });

  it('cuts off a key revoked mid-session, read-only tools included', async () => {
    const { gateway, revoked, calls } = await httpHarness({}, { keyCheckIntervalMs: 30 });
    const support = await connect(gateway.url, SUPPORT_KEY);
    const billing = await connect(gateway.url, BILLING_KEY);
    const sessionId = support.transport.sessionId!;

    await support.client.callTool({ name: 'list_orders', arguments: { customer: 'c' } });
    expect(calls).toHaveLength(1);

    revoked.add(SUPPORT_KEY);
    await eventually(() => gateway.sessionCount() === 1);

    // The session is gone, so even a read-only call does not reach the tool.
    const res = await rawCall(gateway.url, SUPPORT_KEY, sessionId);
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(1);
    // A new session is refused too.
    await expect(connect(gateway.url, SUPPORT_KEY)).rejects.toThrow(/401|revoked/);

    // The other agent's key is still live and keeps its session.
    await billing.client.callTool({ name: 'list_orders', arguments: { customer: 'c' } });
    expect(calls).toHaveLength(2);
  });

  it('closes sessions when Riskbound cannot vouch for the key mid-session', async () => {
    const { gateway, keyCheck, logs } = await httpHarness({}, { keyCheckIntervalMs: 30 });
    await connect(gateway.url, SUPPORT_KEY);
    keyCheck.down = true;
    await eventually(() => gateway.sessionCount() === 0);
    expect(logs.join('\n')).toMatch(/could not confirm the (gateway )?key/);
  });
});

describe("the gateway's own key", () => {
  it('refuses every session while the gateway key is revoked', async () => {
    const { gateway, revoked, logs, calls } = await httpHarness();
    revoked.add(GATEWAY_KEY);
    await expect(connect(gateway.url, SUPPORT_KEY)).rejects.toThrow(/503|cannot act/);
    expect(gateway.sessionCount()).toBe(0);
    expect(calls).toEqual([]);
    expect(logs.join('\n')).toMatch(/gateway key is revoked/);
  });

  it('refuses a session when the gateway key is really an agent key', async () => {
    const { gateway, keys, logs } = await httpHarness();
    keys.roles.set(GATEWAY_KEY, 'agent');
    await expect(connect(gateway.url, SUPPORT_KEY)).rejects.toThrow(/503|cannot act/);
    expect(logs.join('\n')).toMatch(/needs a gateway key/);
  });

  it('serves only the agents the gateway key is bound to', async () => {
    const { gateway, keys, logs } = await httpHarness();
    keys.gatewayAgents = ['support-bot'];
    await connect(gateway.url, SUPPORT_KEY);
    await expect(connect(gateway.url, BILLING_KEY)).rejects.toThrow(/503|cannot act/);
    expect(gateway.sessionCount()).toBe(1);
    expect(logs.join('\n')).toMatch(/not bound to: billing-bot/);
  });

  it('refuses an agent key from another tenant', async () => {
    const { gateway, keys, requests } = await httpHarness();
    keys.tenants.set(SUPPORT_KEY, 'tenant_2');
    await expect(connect(gateway.url, SUPPORT_KEY)).rejects.toThrow(
      /401|another Riskbound tenant/,
    );
    expect(gateway.sessionCount()).toBe(0);
    expect(requests).toEqual([]);
  });

  it('closes every session when the gateway key is revoked mid-session', async () => {
    const { gateway, revoked, calls, logs } = await httpHarness(
      {},
      { keyCheckIntervalMs: 30 },
    );
    const support = await connect(gateway.url, SUPPORT_KEY);
    await connect(gateway.url, BILLING_KEY);
    revoked.add(GATEWAY_KEY);
    await eventually(() => gateway.sessionCount() === 0);
    const res = await rawCall(gateway.url, SUPPORT_KEY, support.transport.sessionId!);
    expect(res.status).toBe(404);
    expect(calls).toEqual([]);
    expect(logs.join('\n')).toMatch(/gateway key is revoked/);
  });
});

describe('idle sessions', () => {
  it('closes a session idle longer than the timeout, and keeps an active one', async () => {
    let clock = 1_000_000;
    const { gateway, calls } = await httpHarness({}, { idleTimeoutMs: 40 }, () => clock);
    const idle = await connect(gateway.url, SUPPORT_KEY);
    const busy = await connect(gateway.url, BILLING_KEY);
    expect(gateway.sessionCount()).toBe(2);

    clock += 30;
    await busy.client.callTool({ name: 'list_orders', arguments: { customer: 'c' } });
    clock += 20;
    await eventually(() => gateway.sessionCount() === 1);

    const res = await rawCall(gateway.url, SUPPORT_KEY, idle.transport.sessionId!);
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(1);

    await busy.client.callTool({ name: 'list_orders', arguments: { customer: 'c' } });
    expect(calls).toHaveLength(2);
  });

  it('keeps a session open while a call waits for approval, then closes it once idle', async () => {
    let clock = 1_000_000;
    const { gateway, calls } = await httpHarness(
      {
        decide: () => ({ outcome: 'ask_human' }),
        polls: [...Array<string>(30).fill('pending_approval'), 'approved'],
      },
      { idleTimeoutMs: 40 },
      () => clock,
    );
    const { client } = await connect(gateway.url, SUPPORT_KEY);
    const pending = client.callTool({ name: 'refund_payment', arguments: REFUND });

    // Far past the timeout while the call waits, and the session stays.
    await new Promise((r) => setTimeout(r, 20));
    clock += 1000;
    await new Promise((r) => setTimeout(r, 60));
    expect(gateway.sessionCount()).toBe(1);

    expect(text(await pending)).toBe('refunded 48000');
    expect(calls).toHaveLength(1);

    // Once the call is done, idle time counts again.
    clock += 1000;
    await eventually(() => gateway.sessionCount() === 0);
  });

  it('stops a wait for approval when its session is closed for a revoked key', async () => {
    const { gateway, revoked, requests, calls, logs } = await httpHarness(
      { decide: () => ({ outcome: 'ask_human' }), polls: ['pending_approval'] },
      { keyCheckIntervalMs: 30 },
    );
    const { client } = await connect(gateway.url, SUPPORT_KEY);
    void client
      .callTool({ name: 'refund_payment', arguments: REFUND }, undefined, {
        timeout: 3000,
      })
      .catch(() => undefined);
    const polls = () => requests.filter((r) => r.method === 'GET').length;
    await eventually(() => polls() > 0);

    revoked.add(SUPPORT_KEY);
    await eventually(() => gateway.sessionCount() === 0);
    expect(logs.join('\n')).toMatch(/key is revoked/);

    // The gateway stops asking about the approval, and the tool never runs.
    await new Promise((r) => setTimeout(r, 30));
    const after = polls();
    await new Promise((r) => setTimeout(r, 60));
    expect(polls()).toBe(after);
    expect(calls).toEqual([]);
  });
});

describe('health route', () => {
  it('answers without a key, and says only whether the gateway is up', async () => {
    const { gateway, keyChecks } = await httpHarness();
    const url = new URL('/health', gateway.url);

    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', upstream: 'connected' });
    expect((await fetch(url, { method: 'HEAD' })).status).toBe(200);
    expect((await fetch(url, { method: 'POST' })).status).toBe(405);
    // No session and no call to Riskbound.
    expect(gateway.sessionCount()).toBe(0);
    expect(keyChecks).toEqual([]);
  });

  it('reports 503 once the upstream tool server is gone', async () => {
    const { gateway, upstream } = await httpHarness();
    await upstream.close();
    const res = await fetch(new URL('/health', gateway.url));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'unavailable', upstream: 'disconnected' });
  });

  it('cannot be used as the MCP path', () => {
    expect(() =>
      parseConfig({
        riskbound: { baseUrl: 'http://riskbound.test' },
        upstream: { command: 'x' },
        listen: {
          port: 0,
          path: '/health',
          agents: [{ agent: 'a', keySha256: 'a'.repeat(64) }],
        },
      }),
    ).toThrow(/cannot be \/health/);
  });
});

// Outside agents, admitted on a passport (ADR 0041). Riskbound says whether
// a passport is admitted. The gateway carries the answer.
describe('passports', () => {
  const AUDIENCE = 'https://tools.example/mcp';
  const PASSPORT = 'rbp1.first-passport';
  const admitting = { passports: { audience: AUDIENCE, agent: 'visitors' } };

  async function passportHarness(
    stub: StubOptions = {},
    listenOverrides: Record<string, unknown> = admitting,
  ) {
    const h = await httpHarness(
      { passports: () => ({ admitted: true }), ...stub },
      listenOverrides,
    );
    h.keys.gatewayAgents = ['support-bot', 'billing-bot', 'visitors'];
    return h;
  }

  it('admits an agent Riskbound admits, as the local agent for visitors', async () => {
    const { gateway, requests, passportChecks, calls, logs } = await passportHarness({
      decide: () => ({ outcome: 'allow' }),
    });
    const { client } = await connect(gateway.url, PASSPORT);
    // The passport was shown to Riskbound with the place it must be for.
    expect(passportChecks[0]).toEqual({ passport: PASSPORT, audience: AUDIENCE });
    expect(logs.join('\n')).toContain('on a passport of org_partner/their-bot');

    const result = await client.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(text(result)).toBe('refunded 48000');
    expect(calls).toHaveLength(1);
    // The decision is made for the local agent, and carries the passport.
    const decision = requests.find((r) => r.path === '/v1/decisions');
    expect(decision?.body).toMatchObject({
      agent: 'visitors',
      via: 'gateway',
      passport: { token: PASSPORT, audience: AUDIENCE },
    });
  });

  it('refuses a passport Riskbound does not admit, and says why', async () => {
    const { gateway } = await passportHarness({
      passports: () => ({ admitted: false, reason: 'org_not_listed' }),
    });
    const res = await fetch(gateway.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${PASSPORT}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(res.status).toBe(401);
    const refused = (await res.json()) as { error: { message: string } };
    expect(refused.error.message).toContain('org_not_listed');
    expect(gateway.sessionCount()).toBe(0);
  });

  it('refuses every passport when the gateway admits none, or cannot reach Riskbound', async () => {
    const none = await passportHarness({}, {});
    await expect(connect(none.gateway.url, PASSPORT)).rejects.toThrow();
    expect(none.passportChecks).toHaveLength(0);

    const down = await passportHarness({ passports: () => 'down' });
    const res = await fetch(down.gateway.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${PASSPORT}`,
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(res.status).toBe(503);
  });

  it('refuses when its own key is not bound to the agent visitors act as', async () => {
    const h = await passportHarness();
    h.keys.gatewayAgents = ['support-bot'];
    await expect(connect(h.gateway.url, PASSPORT)).rejects.toThrow();
    expect(h.gateway.sessionCount()).toBe(0);
  });

  it('keeps the session for a newer passport of the same agent, and not for another agent', async () => {
    const seen: string[] = [];
    const { gateway, requests } = await passportHarness({
      decide: () => ({ outcome: 'allow' }),
      passports: (body) => {
        seen.push(body.passport);
        return {
          admitted: true,
          agent: body.passport.includes('other') ? 'other-bot' : 'their-bot',
        };
      },
    });
    const { client, transport } = await connect(gateway.url, PASSPORT);
    const sessionId = transport.sessionId!;
    const post = (token: string) =>
      fetch(gateway.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'mcp-session-id': sessionId,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }),
      });

    // Another agent's passport does not get this session.
    expect((await post('rbp1.other-agent')).status).toBe(403);
    // A newer passport of the same agent does. Riskbound was asked about it.
    expect((await post('rbp1.second-passport')).status).toBe(200);
    expect(seen).toEqual([PASSPORT, 'rbp1.other-agent', 'rbp1.second-passport']);
    expect(gateway.sessionCount()).toBe(1);

    // Each decision carries the passport the agent showed last.
    await client.callTool({ name: 'refund_payment', arguments: REFUND });
    const sent = requests.filter((r) => r.path === '/v1/decisions');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ passport: { token: PASSPORT } });
  });

  it('closes the session when the passport stops being admitted', async () => {
    let admitted = true;
    const { gateway, logs } = await passportHarness(
      { passports: () => ({ admitted, reason: 'holder_stopped' }) },
      { ...admitting, keyCheckIntervalMs: 20 },
    );
    await connect(gateway.url, PASSPORT);
    expect(gateway.sessionCount()).toBe(1);
    admitted = false;
    await vi.waitFor(() => expect(gateway.sessionCount()).toBe(0));
    expect(logs.join('\n')).toContain('no longer admitted (holder_stopped)');
  });

  it('closes the session when the passport runs out', async () => {
    const { gateway, logs } = await passportHarness(
      {
        passports: () => ({
          admitted: true,
          expiresAt: new Date(Date.now() + 60).toISOString(),
        }),
      },
      { ...admitting, keyCheckIntervalMs: 20 },
    );
    await connect(gateway.url, PASSPORT);
    await vi.waitFor(() => expect(gateway.sessionCount()).toBe(0));
    expect(logs.join('\n')).toContain('its passport ran out');
  });

  it('never fails open for an outside agent', async () => {
    const h = await httpHarness(
      { passports: () => ({ admitted: true }), decide: () => 503 },
      admitting,
    );
    h.keys.gatewayAgents = ['visitors'];
    const { client } = await connect(h.gateway.url, PASSPORT);
    const result = await client.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(result.isError).toBe(true);
    expect(h.calls).toHaveLength(0);
  });
});
