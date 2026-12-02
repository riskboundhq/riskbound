import { harness, REFUND, text } from './harness.js';

describe('pass-through', () => {
  it('looks like the real server to the agent', async () => {
    const { agent } = await harness();
    expect(agent.getServerVersion()).toEqual({ name: 'payments', version: '2.1.0' });
    expect(agent.getInstructions()).toBe('Refunds and order lookups.');
    const { tools } = await agent.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'flaky_refund',
      'list_orders',
      'refund_payment',
    ]);
  });

  it('forwards read-only tools without asking Riskbound', async () => {
    const { agent, calls, requests } = await harness();
    const result = await agent.callTool({
      name: 'list_orders',
      arguments: { customer: 'c_1' },
    });
    expect(text(result)).toBe('ord_1, ord_2');
    expect(calls).toEqual([{ name: 'list_orders', args: { customer: 'c_1' } }]);
    expect(requests).toEqual([]);
  });

  it('passes resources through', async () => {
    const { agent } = await harness();
    const { resources } = await agent.listResources();
    expect(resources.map((r) => r.uri)).toEqual(['docs://refunds']);
    const read = await agent.readResource({ uri: 'docs://refunds' });
    expect(read.contents[0]).toMatchObject({ text: 'Refunds within 30 days.' });
  });
});

describe('checked tool calls', () => {
  it('allow: forwards the exact arguments and reports the result', async () => {
    const { agent, calls, requests, timings } = await harness({
      decide: () => ({ outcome: 'allow', reasons: ['refund-small'] }),
    });

    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });

    expect(text(result)).toBe('refunded 48000');
    expect(calls).toEqual([{ name: 'refund_payment', args: REFUND }]);
    // Policy sees the tool under its policy name, with the amount mapped.
    expect(requests[0]).toMatchObject({
      method: 'POST',
      path: '/v1/decisions',
      body: {
        agent: 'support-bot',
        tool: 'refund',
        params: { ...REFUND, amount_minor: 48000 },
        dry_run_supported: false,
        via: 'gateway',
      },
    });
    expect(requests[1]).toMatchObject({
      path: '/v1/decisions/dec_1/result',
      body: { status: 'executed' },
    });
    expect(timings).toEqual([
      expect.objectContaining({ tool: 'refund_payment', outcome: 'allow' }),
    ]);
  });

  it('block: the tool is never called and the agent is told why', async () => {
    const { agent, calls } = await harness({
      decide: () => ({ outcome: 'block', reasons: ['refund-hard-cap'] }),
    });

    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/blocked this action \(refund-hard-cap\)/);
    expect(calls).toEqual([]);
  });

  it('ask a human: holds the call, then runs it once approved', async () => {
    const { agent, calls, requests } = await harness({
      decide: () => ({ outcome: 'ask_human', reasons: ['refund-needs-approval'] }),
      polls: ['pending_approval', 'pending_approval', 'approved'],
    });

    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });

    expect(text(result)).toBe('refunded 48000');
    expect(calls).toHaveLength(1);
    expect(requests.filter((r) => r.method === 'GET')).toHaveLength(3);
  });

  it('ask a human: a rejection means the tool is never called', async () => {
    const { agent, calls } = await harness({
      decide: () => ({ outcome: 'ask_human' }),
      polls: ['rejected'],
    });

    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/approval_rejected/);
    expect(calls).toEqual([]);
  });

  it('ask a human: reports progress while waiting, to callers that ask for it', async () => {
    const { agent } = await harness({
      decide: () => ({ outcome: 'ask_human' }),
      polls: ['pending_approval', 'pending_approval', 'approved'],
    });
    const progress: string[] = [];

    await agent.callTool({ name: 'refund_payment', arguments: REFUND }, undefined, {
      onprogress: (p) => progress.push(p.message ?? ''),
    });

    expect(progress.length).toBeGreaterThanOrEqual(2);
    expect(progress[0]).toBe('Waiting for approval');
  });

  it('ask a human: a caller that gives up stops the wait, and nothing runs', async () => {
    const { agent, calls, requests } = await harness({
      decide: () => ({ outcome: 'ask_human' }),
      polls: ['pending_approval'],
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 40);

    await expect(
      agent.callTool({ name: 'refund_payment', arguments: REFUND }, undefined, {
        signal: controller.signal,
      }),
    ).rejects.toThrow();

    const pollsAtAbort = requests.length;
    await new Promise((r) => setTimeout(r, 60));
    expect(requests.length).toBe(pollsAtAbort);
    expect(calls).toEqual([]);
  });

  it('a tool error is passed back as it was, and reported as failed', async () => {
    const { agent, requests } = await harness({ decide: () => ({ outcome: 'allow' }) });

    const result = await agent.callTool({
      name: 'flaky_refund',
      arguments: { amount_cents: 5 },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toBe('card declined');
    expect(requests.at(-1)).toMatchObject({
      path: '/v1/decisions/dec_1/result',
      body: { status: 'failed', detail: 'card declined' },
    });
  });

  it('an unmapped tool is checked under its own name with its arguments as params', async () => {
    const { agent, requests } = await harness({ decide: () => ({ outcome: 'block' }) });
    await agent.callTool({ name: 'flaky_refund', arguments: { amount_cents: 5 } });
    expect(requests[0]?.body).toMatchObject({
      tool: 'flaky_refund',
      params: { amount_cents: 5 },
    });
  });
});

describe('when Riskbound cannot answer', () => {
  it('fails closed by default: the tool is not called', async () => {
    const { agent, calls, logs } = await harness({ unreachable: true });

    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/could not be reached/);
    expect(calls).toEqual([]);
    expect(logs.some((l) => l.includes('unreachable'))).toBe(true);
  });

  it('fails open only when configured to', async () => {
    const { agent, calls } = await harness(
      { unreachable: true },
      {
        riskbound: { baseUrl: 'http://riskbound.test', failMode: 'open' },
      },
    );

    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });

    expect(text(result)).toBe('refunded 48000');
    expect(calls).toHaveLength(1);
  });

  it('a rejected key is refused, even when failing open', async () => {
    const { agent, calls } = await harness(
      { decide: () => 401 },
      { riskbound: { baseUrl: 'http://riskbound.test', failMode: 'open' } },
    );

    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/rejected the request \(401\)/);
    expect(calls).toEqual([]);
  });
});

describe('allowedTools', () => {
  const only = { allowedTools: ['refund_payment', 'list_orders'] };

  it('lists only the allowed tools', async () => {
    const { agent } = await harness({}, only);
    const { tools } = await agent.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['list_orders', 'refund_payment']);
  });

  it('refuses any other tool without asking Riskbound or calling the tool', async () => {
    const { agent, calls, requests, logs } = await harness({}, only);

    const result = await agent.callTool({
      name: 'flaky_refund',
      arguments: { amount_cents: 5 },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/"flaky_refund" is not available to this agent/);
    expect(calls).toEqual([]);
    expect(requests).toEqual([]);
    expect(logs.some((l) => l.includes('not in allowedTools'))).toBe(true);
  });

  it('applies to read-only tools too', async () => {
    const { agent, calls } = await harness({}, { allowedTools: ['refund_payment'] });

    const { tools } = await agent.listTools();
    expect(tools.map((t) => t.name)).toEqual(['refund_payment']);
    const result = await agent.callTool({
      name: 'list_orders',
      arguments: { customer: 'c_1' },
    });
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it('still checks an allowed tool with Riskbound', async () => {
    const { agent, calls } = await harness(
      { decide: () => ({ outcome: 'block', reasons: ['refund-hard-cap'] }) },
      only,
    );
    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(text(result)).toMatch(/blocked/);
    expect(calls).toEqual([]);
  });
});
