import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ConfigError, parseConfig, resolveHeaders } from '../src/config.js';
import { hashKey, startHttpGateway } from '../src/http.js';
import { createGatewayServer } from '../src/proxy.js';
import { connectUpstream, describeUpstream, type Upstream } from '../src/upstream.js';
import {
  REFUND,
  riskboundStub,
  startHttpPaymentsServer,
  text,
  type StubOptions,
} from './harness.js';

const GATEWAY_KEY = 'rb_gateway_edge';
const AGENT_KEY = 'rb_agent_support';
const TOOL_TOKEN = 'tool-token-5f1c';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) {
    await close().catch(() => undefined);
  }
});

const base = {
  agent: 'support-bot',
  riskbound: { baseUrl: 'http://riskbound.test', approvalPollMs: 5 },
  readOnlyTools: ['list_orders'],
  tools: { refund_payment: { tool: 'refund', params: { amount_minor: 'amount_cents' } } },
};

// A real tool server on a local port, the gateway connected to it over
// Streamable HTTP, and an agent connected to the gateway in memory.
async function upstreamHarness(stub: StubOptions = {}) {
  const tool = await startHttpPaymentsServer({ token: TOOL_TOKEN });
  cleanup.push(() => tool.close());
  const config = parseConfig({
    ...base,
    upstream: { url: tool.url, headers: { Authorization: 'Bearer ${TOOL_TOKEN}' } },
  });
  const logs: string[] = [];
  const upstream = await connectUpstream(config.upstream, {
    env: { TOOL_TOKEN },
    log: (m) => logs.push(m),
  });
  cleanup.push(() => upstream.close());

  const riskbound = riskboundStub(stub);
  const gateway = createGatewayServer({
    config,
    upstream: upstream.client,
    apiKey: GATEWAY_KEY,
    fetch: riskbound.fetch,
    log: (m) => logs.push(m),
  });
  const [gatewaySide, agentSide] = InMemoryTransport.createLinkedPair();
  await gateway.connect(gatewaySide);
  const agent = new Client({ name: 'test-agent', version: '1.0.0' });
  await agent.connect(agentSide);
  cleanup.push(() => agent.close());

  return { agent, tool, upstream, config, logs, requests: riskbound.requests };
}

const refund = (agent: Client) =>
  agent.callTool({ name: 'refund_payment', arguments: REFUND });

describe('an upstream over Streamable HTTP', () => {
  it('looks like the real server to the agent', async () => {
    const { agent } = await upstreamHarness();
    expect(agent.getServerVersion()).toMatchObject({ name: 'payments' });
    const { tools } = await agent.listTools();
    expect(tools.map((t) => t.name)).toContain('refund_payment');
    const doc = await agent.readResource({ uri: 'docs://refunds' });
    expect(doc.contents[0]).toMatchObject({ text: 'Refunds within 30 days.' });
  });

  it('allow: checks the call, then forwards the exact arguments', async () => {
    const { agent, tool, requests } = await upstreamHarness();
    const result = await refund(agent);
    expect(result.isError).toBeFalsy();
    expect(text(result)).toBe('refunded 48000');
    expect(tool.calls).toEqual([{ name: 'refund_payment', args: REFUND }]);
    expect(requests[0]).toMatchObject({ method: 'POST', path: '/v1/decisions' });
    expect(requests[0]!.body).toMatchObject({
      agent: 'support-bot',
      tool: 'refund',
      via: 'gateway',
    });
  });

  it('block: nothing is forwarded', async () => {
    const { agent, tool } = await upstreamHarness({
      decide: () => ({ outcome: 'block', reasons: ['refund-hard-cap'] }),
    });
    const result = await refund(agent);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('refund-hard-cap');
    expect(tool.calls).toEqual([]);
  });

  it('a rejected approval means nothing is forwarded', async () => {
    const { agent, tool } = await upstreamHarness({
      decide: () => ({ outcome: 'ask_human' }),
      polls: ['pending_approval', 'rejected'],
    });
    expect((await refund(agent)).isError).toBe(true);
    expect(tool.calls).toEqual([]);
  });

  it('fails closed when Riskbound cannot be reached', async () => {
    const { agent, tool } = await upstreamHarness({ unreachable: true });
    const result = await refund(agent);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('was not called');
    expect(tool.calls).toEqual([]);
  });

  it('fails closed when Riskbound answers with an error', async () => {
    const { agent, tool } = await upstreamHarness({ decide: () => 500 });
    expect((await refund(agent)).isError).toBe(true);
    expect(tool.calls).toEqual([]);
  });
});

describe('when the HTTP upstream is down', () => {
  it('does not start', async () => {
    const tool = await startHttpPaymentsServer();
    await tool.close();
    const config = parseConfig({ ...base, upstream: { url: tool.url } });
    await expect(connectUpstream(config.upstream, { env: {} })).rejects.toThrow(
      ConfigError,
    );
  });

  it('fails the call, forwards nothing, and reports the decision as failed', async () => {
    const { agent, tool, requests } = await upstreamHarness();
    await tool.close();
    await expect(refund(agent)).rejects.toThrow();
    expect(tool.calls).toEqual([]);
    await vi.waitFor(() =>
      expect(requests.find((r) => r.path.endsWith('/result'))?.body).toMatchObject({
        status: 'failed',
      }),
    );
  });

  it('fails a read-only call too', async () => {
    const { agent, tool } = await upstreamHarness();
    await tool.close();
    await expect(
      agent.callTool({ name: 'list_orders', arguments: { customer: 'c1' } }),
    ).rejects.toThrow();
    expect(tool.calls).toEqual([]);
  });

  it('closes the upstream client when the upstream has lost the session', async () => {
    const { agent, tool, upstream, logs } = await upstreamHarness();
    const closed = new Promise<void>((resolve) => {
      upstream.client.onclose = () => resolve();
    });
    tool.forgetSessions();
    await expect(refund(agent)).rejects.toThrow();
    await closed;
    expect(tool.calls).toEqual([]);
    expect(upstream.client.transport).toBeUndefined();
    expect(logs.some((l) => l.includes('no longer has this session'))).toBe(true);
  });
});

describe('upstream headers', () => {
  it('come from the environment and go on every request', async () => {
    const { agent, tool } = await upstreamHarness();
    await refund(agent);
    expect(tool.seen.length).toBeGreaterThan(2);
    for (const request of tool.seen) {
      expect(request.headers.authorization).toBe(`Bearer ${TOOL_TOKEN}`);
    }
  });

  it('never reach the agent or the logs', async () => {
    const { agent, logs } = await upstreamHarness();
    const result = await refund(agent);
    expect(JSON.stringify(result)).not.toContain(TOOL_TOKEN);
    expect(logs.join('\n')).not.toContain(TOOL_TOKEN);
  });

  it('refuse to start when the variable is missing or empty', async () => {
    const tool = await startHttpPaymentsServer({ token: TOOL_TOKEN });
    cleanup.push(() => tool.close());
    const config = parseConfig({
      ...base,
      upstream: { url: tool.url, headers: { Authorization: 'Bearer ${TOOL_TOKEN}' } },
    });
    await expect(connectUpstream(config.upstream, { env: {} })).rejects.toThrow(
      'upstream.headers.Authorization needs TOOL_TOKEN, which is not set',
    );
    await expect(
      connectUpstream(config.upstream, { env: { TOOL_TOKEN: '' } }),
    ).rejects.toThrow('which is empty');
    expect(tool.seen).toEqual([]);
  });

  it('refuse a value with a line break, without repeating it', () => {
    const attempt = () =>
      resolveHeaders({ 'X-Api-Key': '${KEY}' }, { KEY: 'secret\r\nX-Evil: 1' });
    expect(attempt).toThrow(ConfigError);
    try {
      attempt();
    } catch (err) {
      expect(String(err)).not.toContain('secret');
    }
  });

  it('does not start when the upstream refuses the credential', async () => {
    const tool = await startHttpPaymentsServer({ token: TOOL_TOKEN });
    cleanup.push(() => tool.close());
    const config = parseConfig({
      ...base,
      upstream: { url: tool.url, headers: { Authorization: 'Bearer ${TOOL_TOKEN}' } },
    });
    const attempt = connectUpstream(config.upstream, { env: { TOOL_TOKEN: 'wrong' } });
    await expect(attempt).rejects.toThrow(ConfigError);
    await attempt.catch((err) => expect(String(err)).not.toContain('wrong'));
  });

  it('are not sent to another origin on a redirect', async () => {
    const elsewhere: string[] = [];
    const other = await listen((req, res) => {
      elsewhere.push(req.headers.authorization ?? '');
      res.writeHead(200).end();
    });
    const redirecting = await listen((_req, res) => {
      res.writeHead(307, { location: `${other.url}/mcp` }).end();
    });
    const config = parseConfig({
      ...base,
      upstream: {
        url: `${redirecting.url}/mcp`,
        headers: { Authorization: 'Bearer ${TOOL_TOKEN}' },
      },
    });
    await expect(
      connectUpstream(config.upstream, { env: { TOOL_TOKEN } }),
    ).rejects.toThrow(ConfigError);
    expect(elsewhere).toEqual([]);
  });
});

describe('upstream config', () => {
  const parse = (upstream: unknown) => parseConfig({ ...base, upstream });

  it('still takes a command, as before', () => {
    const config = parse({ command: 'node', env: { KEY: '${KEY}' } });
    expect(config.upstream).toEqual({
      command: 'node',
      args: [],
      env: { KEY: '${KEY}' },
    });
  });

  it('takes an https URL, or plain http on loopback only', () => {
    for (const url of [
      'https://tools.example.com/mcp',
      'http://localhost:9000/mcp',
      'http://127.0.0.1:9000/mcp',
      'http://[::1]:9000/mcp',
    ]) {
      expect(parse({ url }).upstream).toMatchObject({ url, headers: {} });
    }
    for (const url of [
      'http://tools.example.com/mcp',
      'http://10.0.0.5:9000/mcp',
      'http://localhost.example.com/mcp',
      'http://0.0.0.0:9000/mcp',
      'ws://localhost:9000/mcp',
      'file:///etc/passwd',
      'not a url',
    ]) {
      expect(() => parse({ url }), url).toThrow(/upstream\.url: must be/);
    }
  });

  it('refuses a URL that holds a user name or password', () => {
    expect(() => parse({ url: 'https://user:pass@tools.example.com/mcp' })).toThrow(
      /upstream\.url: must not hold/,
    );
  });

  it('refuses a header written into the file', () => {
    expect(() =>
      parse({
        url: 'https://t.example.com/mcp',
        headers: { Authorization: 'Bearer abc' },
      }),
    ).toThrow(/upstream\.headers\.Authorization: must take its value/);
  });

  it('refuses a header the gateway sets itself, or a bad header name', () => {
    for (const name of ['Mcp-Session-Id', 'Host', 'content-type', 'bad name']) {
      expect(
        () => parse({ url: 'https://t.example.com/mcp', headers: { [name]: '${X}' } }),
        name,
      ).toThrow(ConfigError);
    }
  });

  it('refuses a mix of the two kinds, or neither', () => {
    expect(() => parse({ command: 'node', url: 'https://t.example.com/mcp' })).toThrow(
      /upstream: give command or url, not both/,
    );
    expect(() => parse({})).toThrow(/upstream: needs a command or a url/);
    expect(() => parse({ url: 'https://t.example.com/mcp', env: { A: 'b' } })).toThrow(
      /env cannot be used with url/,
    );
    expect(() => parse({ command: 'node', headers: { A: '${B}' } })).toThrow(
      /headers cannot be used with command/,
    );
  });

  it('logs the URL without its query string', () => {
    const config = parse({ url: 'https://t.example.com/mcp?key=abc' });
    expect(describeUpstream(config.upstream)).toBe('https://t.example.com/mcp');
    expect(describeUpstream(parse({ command: 'node' }).upstream)).toBe('node');
  });
});

describe('HTTP on both sides', () => {
  async function bothSides() {
    const tool = await startHttpPaymentsServer({ token: TOOL_TOKEN });
    cleanup.push(() => tool.close());
    const config = parseConfig({
      riskbound: base.riskbound,
      readOnlyTools: base.readOnlyTools,
      tools: base.tools,
      upstream: { url: tool.url, headers: { Authorization: 'Bearer ${TOOL_TOKEN}' } },
      listen: {
        port: 0,
        agents: [{ agent: 'support-bot', keySha256: hashKey(AGENT_KEY) }],
      },
    });
    const upstream: Upstream = await connectUpstream(config.upstream, {
      env: { TOOL_TOKEN },
      log: () => undefined,
    });
    cleanup.push(() => upstream.close());
    const riskbound = riskboundStub();
    const gateway = await startHttpGateway({
      config,
      upstream: upstream.client,
      apiKey: GATEWAY_KEY,
      fetch: riskbound.fetch,
      log: () => undefined,
    });
    cleanup.push(() => gateway.close());
    return { tool, gateway, requests: riskbound.requests };
  }

  const initialize = (url: string, headers: Record<string, string>) =>
    fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'raw', version: '1' },
        },
      }),
    });

  it('serves a remote agent in front of a remote tool server', async () => {
    const { tool, gateway, requests } = await bothSides();
    const agent = new Client({ name: 'remote-agent', version: '1.0.0' });
    await agent.connect(
      new StreamableHTTPClientTransport(new URL(gateway.url), {
        requestInit: { headers: { authorization: `Bearer ${AGENT_KEY}` } },
      }),
    );
    cleanup.push(() => agent.close());
    expect(text(await refund(agent))).toBe('refunded 48000');
    expect(tool.calls).toEqual([{ name: 'refund_payment', args: REFUND }]);
    expect(requests[0]!.body).toMatchObject({ agent: 'support-bot', via: 'gateway' });
    // The agent's key stays at the gateway. The tool server sees only its own.
    for (const request of tool.seen) {
      expect(request.headers.authorization).toBe(`Bearer ${TOOL_TOKEN}`);
    }
  });

  it('refuses a caller with no Bearer token, or a wrong one', async () => {
    const { tool, gateway, requests } = await bothSides();
    expect((await initialize(gateway.url, {})).status).toBe(401);
    expect(
      (await initialize(gateway.url, { authorization: 'Bearer rb_agent_wrong' })).status,
    ).toBe(401);
    // The tool server's own token is not a way in either.
    expect(
      (await initialize(gateway.url, { authorization: `Bearer ${TOOL_TOKEN}` })).status,
    ).toBe(401);
    expect(gateway.sessionCount()).toBe(0);
    expect(tool.calls).toEqual([]);
    expect(requests).toEqual([]);
  });
});

// A bare local HTTP server for the redirect test.
async function listen(handler: Parameters<typeof createServer>[1]) {
  const server: HttpServer = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
