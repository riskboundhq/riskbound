import { ConfigError, parseConfig, resolveEnv } from '../src/config.js';
import { toDecisionRequest } from '../src/mapping.js';

const minimal = {
  agent: 'support-bot',
  riskbound: { baseUrl: 'http://localhost:8200' },
  upstream: { command: 'node', args: ['server.js'] },
};

describe('config', () => {
  it('fills in safe defaults', () => {
    const config = parseConfig(minimal);
    expect(config.riskbound).toMatchObject({
      apiKeyEnv: 'RISKBOUND_API_KEY',
      failMode: 'closed',
      timeoutMs: 3000,
    });
    expect(config.readOnlyTools).toEqual([]);
  });

  it('says which field is wrong', () => {
    expect(() =>
      parseConfig({ ...minimal, riskbound: { baseUrl: 'not a url' } }),
    ).toThrow(/riskbound\.baseUrl/);
  });

  it('refuses a tool that is both read-only and mapped', () => {
    expect(() =>
      parseConfig({
        ...minimal,
        readOnlyTools: ['refund'],
        tools: { refund: { tool: 'x' } },
      }),
    ).toThrow(ConfigError);
  });

  it('needs an agent name for stdio, but not with listen', () => {
    const noAgent: Record<string, unknown> = { ...minimal };
    delete noAgent.agent;
    expect(() => parseConfig(noAgent)).toThrow(/agent is required/);
    const listen = {
      port: 0,
      agents: [{ agent: 'support-bot', keySha256: 'AB'.repeat(32) }],
    };
    const config = parseConfig({ ...noAgent, listen });
    expect(config.listen).toMatchObject({
      host: '127.0.0.1',
      path: '/mcp',
      agents: [{ agent: 'support-bot', keySha256: 'ab'.repeat(32) }],
      keyCheckIntervalMs: 60_000,
      idleTimeoutMs: 900_000,
    });
    expect(() =>
      parseConfig({ ...noAgent, listen: { ...listen, idleTimeoutMs: 0 } }),
    ).toThrow(/idleTimeoutMs/);
  });

  it('refuses a key hash that is not SHA-256, or one listed twice', () => {
    const entry = { agent: 'a', keySha256: 'ab'.repeat(32) };
    expect(() =>
      parseConfig({
        ...minimal,
        listen: { port: 0, agents: [{ agent: 'a', keySha256: 'rb_agent_x' }] },
      }),
    ).toThrow(/keySha256/);
    expect(() =>
      parseConfig({
        ...minimal,
        listen: { port: 0, agents: [entry, { ...entry, agent: 'b' }] },
      }),
    ).toThrow(/repeats a key/);
  });

  it('fills credentials from the gateway environment, and refuses a missing one', () => {
    expect(resolveEnv({ KEY: 'Bearer ${PAY_KEY}' }, { PAY_KEY: 'sk_test' })).toEqual({
      KEY: 'Bearer sk_test',
    });
    expect(() => resolveEnv({ KEY: '${MISSING}' }, {})).toThrow(/needs MISSING/);
  });
});

describe('passports', () => {
  const base = {
    riskbound: { baseUrl: 'http://riskbound.test' },
    upstream: { command: 'node' },
  };

  it('lets a gateway admit outside agents on a passport, with or without its own agents', () => {
    const config = parseConfig({
      ...base,
      listen: {
        port: 8300,
        passports: { audience: 'https://tools.example/mcp', agent: 'visitors' },
      },
    });
    expect(config.listen?.agents).toEqual([]);
    expect(config.listen?.passports).toEqual({
      audience: 'https://tools.example/mcp',
      agent: 'visitors',
    });
  });

  it('refuses a listener that serves nobody, and passports with no place or agent', () => {
    expect(() => parseConfig({ ...base, listen: { port: 8300 } })).toThrow(
      /agents, passports, or both/,
    );
    expect(() =>
      parseConfig({ ...base, listen: { port: 8300, passports: { agent: 'visitors' } } }),
    ).toThrow(/audience/);
    expect(() =>
      parseConfig({
        ...base,
        listen: { port: 8300, passports: { audience: 'https://tools.example/mcp' } },
      }),
    ).toThrow(/agent/);
  });
});

describe('mapping', () => {
  it('copies mapped arguments, including nested ones, and renames the tool', () => {
    expect(
      toDecisionRequest(
        'refund_payment',
        { order: { id: 'o1', total: { cents: 4800 } } },
        {
          tool: 'refund',
          params: { order_id: 'order.id', amount_minor: 'order.total.cents' },
        },
      ),
    ).toEqual({
      tool: 'refund',
      params: {
        order: { id: 'o1', total: { cents: 4800 } },
        order_id: 'o1',
        amount_minor: 4800,
      },
    });
  });

  it('carries what a tool exposes, and nothing when the config does not say', () => {
    const stated = toDecisionRequest(
      'send_reply',
      {},
      { params: {}, exposes: ['customer'] },
    );
    expect(stated.exposes).toEqual(['customer']);
    // An empty list is kept: it says the tool exposes nothing.
    expect(toDecisionRequest('t', {}, { params: {}, exposes: [] }).exposes).toEqual([]);
    expect(toDecisionRequest('t', {}, { params: {} })).not.toHaveProperty('exposes');
    expect(toDecisionRequest('t', {}, undefined)).not.toHaveProperty('exposes');
  });

  it('refuses a kind of exposure that is not one of the four', () => {
    expect(() =>
      parseConfig({ ...minimal, tools: { t: { exposes: ['everyone'] } } }),
    ).toThrow(ConfigError);
    expect(
      parseConfig({ ...minimal, tools: { t: { exposes: ['public', 'money'] } } }).tools.t,
    ).toMatchObject({ exposes: ['public', 'money'] });
  });

  it('leaves out a mapped param whose argument is missing', () => {
    const request = toDecisionRequest('t', {}, { params: { amount_minor: 'amount' } });
    expect(request.params).toEqual({});
  });
});
