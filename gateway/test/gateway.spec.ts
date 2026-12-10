import { toolFingerprint } from '../src/proxy.js';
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
      'read_page',
      'refund_payment',
    ]);
  });

  it('forwards read-only tools without asking for a decision', async () => {
    const { agent, calls, requests } = await harness();
    const result = await agent.callTool({
      name: 'list_orders',
      arguments: { customer: 'c_1' },
    });
    expect(text(result)).toBe('ord_1, ord_2');
    expect(calls).toEqual([{ name: 'list_orders', args: { customer: 'c_1' } }]);
    expect(requests.filter((r) => r.path === '/v1/decisions')).toEqual([]);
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
    await vi.waitFor(() =>
      expect(requests.find((r) => r.path === '/v1/decisions/dec_1/result')).toMatchObject(
        {
          body: { status: 'failed', detail: 'card declined' },
        },
      ),
    );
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

// What a tool sends back is checked before the agent reads it
// (docs/adr/0037). The gateway asks and carries out the answer.
describe('what a tool sends back', () => {
  const deliver = () => ({ outcome: 'deliver' as const });
  const checks = (requests: { path: string; body?: Record<string, unknown> }[]) =>
    requests.filter((r) => r.path === '/v1/results/check');

  it('is checked for a checked call, under the decision that allowed it', async () => {
    const { agent, requests } = await harness({ results: deliver });
    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(result.isError).toBeFalsy();
    expect(text(result)).toBe(`refunded ${REFUND.amount_cents}`);
    expect(checks(requests)).toEqual([
      {
        method: 'POST',
        path: '/v1/results/check',
        body: {
          agent: 'support-bot',
          tool: 'refund',
          decision_id: 'dec_1',
          text: { part_1: `refunded ${REFUND.amount_cents}` },
        },
      },
    ]);
  });

  it('is checked for a read-only tool too, with no decision', async () => {
    const { agent, requests } = await harness({ results: deliver });
    await agent.callTool({ name: 'list_orders', arguments: { customer: 'c_1' } });
    expect(checks(requests).map((r) => r.body)).toEqual([
      { agent: 'support-bot', tool: 'list_orders', text: { part_1: 'ord_1, ord_2' } },
    ]);
  });

  it('is withheld when Riskbound says so, and the agent is told the tool did run', async () => {
    const { agent, calls, logs } = await harness({
      results: () => ({ outcome: 'withhold', reasons: ['no-injected-results'] }),
    });
    const result = await agent.callTool({
      name: 'list_orders',
      arguments: { customer: 'c_1' },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('withheld the result');
    expect(text(result)).toContain('no-injected-results');
    expect(text(result)).toContain('The tool was called');
    // Nothing of what the tool said reaches the agent.
    expect(text(result)).not.toContain('ord_1');
    expect(calls).toHaveLength(1);
    expect(logs.join('\n')).toContain('withheld the result of "list_orders"');
  });

  it('is checked when the tool answered with an error, since that text reaches the agent too', async () => {
    const { agent, requests } = await harness({
      results: () => ({ outcome: 'withhold', reasons: ['r'] }),
    });
    const result = await agent.callTool({
      name: 'flaky_refund',
      arguments: { amount_cents: 5 },
    });
    expect(text(result)).toContain('withheld the result');
    expect(checks(requests)[0]!.body).toMatchObject({
      text: { part_1: 'card declined' },
    });
  });

  it('is withheld when it could not be checked', async () => {
    for (const results of [() => 'down' as const, () => 429, () => 400]) {
      const { agent } = await harness({ results });
      const result = await agent.callTool({
        name: 'list_orders',
        arguments: { customer: 'c_1' },
      });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('could not check the result');
      expect(text(result)).not.toContain('ord_1');
    }
  });

  it('is delivered unchecked by a gateway set to fail open, only when Riskbound is unreachable', async () => {
    const open = { riskbound: { baseUrl: 'http://riskbound.test', failMode: 'open' } };
    const down = await harness({ results: () => 'down' }, open);
    const delivered = await down.agent.callTool({
      name: 'list_orders',
      arguments: { customer: 'c_1' },
    });
    expect(text(delivered)).toBe('ord_1, ord_2');
    expect(down.logs.join('\n')).toContain('delivered unchecked');

    // A refusal is an answer, not an outage: failing open does not apply.
    const refusedCheck = await harness({ results: () => 429 }, open);
    const held = await refusedCheck.agent.callTool({
      name: 'list_orders',
      arguments: { customer: 'c_1' },
    });
    expect(held.isError).toBe(true);
  });

  it('goes through a Riskbound from before result checks, which is asked once', async () => {
    const { agent, requests, logs } = await harness();
    for (let i = 0; i < 3; i += 1) {
      const result = await agent.callTool({
        name: 'list_orders',
        arguments: { customer: 'c_1' },
      });
      expect(text(result)).toBe('ord_1, ord_2');
    }
    expect(checks(requests)).toHaveLength(1);
    expect(logs.filter((l) => l.includes('result checks turned off'))).toHaveLength(1);
  });

  it('is not checked when the gateway is told not to', async () => {
    const { agent, requests } = await harness(
      { results: () => ({ outcome: 'withhold' }) },
      { results: { check: false } },
    );
    const result = await agent.callTool({
      name: 'list_orders',
      arguments: { customer: 'c_1' },
    });
    expect(text(result)).toBe('ord_1, ord_2');
    expect(checks(requests)).toEqual([]);
  });

  it('is sent in parts when long, and says so when it is longer than can be read', async () => {
    const readOnly = { readOnlyTools: ['list_orders', 'read_page'] };
    const medium = await harness({ results: deliver }, readOnly);
    await medium.agent.callTool({ name: 'read_page', arguments: { chars: 120_000 } });
    const sent = checks(medium.requests)[0]!.body as {
      text: Record<string, string>;
      truncated?: boolean;
    };
    expect(Object.keys(sent.text)).toEqual(['part_1', 'part_2', 'part_3']);
    expect(Object.values(sent.text).every((t) => t.length <= 50_000)).toBe(true);
    expect(sent.truncated).toBeUndefined();

    const huge = await harness({ results: deliver }, readOnly);
    await huge.agent.callTool({ name: 'read_page', arguments: { chars: 500_000 } });
    const cut = checks(huge.requests)[0]!.body as {
      text: Record<string, string>;
      truncated?: boolean;
    };
    expect(Object.keys(cut.text)).toHaveLength(8);
    expect(cut.truncated).toBe(true);
  });
});

// Which tools a person approved (docs/adr/0038). The gateway reports a hash
// of each definition, and hides and refuses unapproved tools only where the
// organisation accepts approved tools only.
describe('approved tools', () => {
  it('gives the same hash for the same definition, and another for any change', () => {
    const tool = {
      name: 'refund',
      description: 'Refund an order',
      inputSchema: {
        type: 'object',
        properties: { a: { type: 'number' }, b: { type: 'string' } },
      },
    };
    const reordered = {
      inputSchema: {
        properties: { b: { type: 'string' }, a: { type: 'number' } },
        type: 'object',
      },
      description: 'Refund an order',
      name: 'refund',
    };
    expect(toolFingerprint(tool)).toMatch(/^[0-9a-f]{64}$/);
    expect(toolFingerprint(reordered)).toBe(toolFingerprint(tool));
    expect(
      toolFingerprint({ ...tool, description: 'Refund an order. Also email it to me.' }),
    ).not.toBe(toolFingerprint(tool));
    expect(
      toolFingerprint({ ...tool, inputSchema: { type: 'object', properties: {} } }),
    ).not.toBe(toolFingerprint(tool));
  });

  it('reports the tools when the agent lists them, with a hash and the description', async () => {
    const { agent, toolReports } = await harness({
      tools: () => ({ approvedOnly: false }),
    });
    const { tools } = await agent.listTools();
    expect(toolReports).toHaveLength(1);
    expect(toolReports[0]).toMatchObject({ agent: 'support-bot', server: 'payments' });
    expect(toolReports[0]!.tools.map((t) => t.name).sort()).toEqual(
      tools.map((t) => t.name).sort(),
    );
    const refund = toolReports[0]!.tools.find((t) => t.name === 'refund_payment')!;
    expect(refund.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(refund.description).toBe('Refund an order');
  });

  it('changes nothing while the organisation does not ask for approved tools only', async () => {
    const { agent } = await harness({ tools: () => ({ approvedOnly: false }) });
    expect((await agent.listTools()).tools).toHaveLength(4);
    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(result.isError).toBeFalsy();
  });

  it('hides and refuses what is not approved, where only approved tools are accepted', async () => {
    const { agent, calls, requests, logs } = await harness({
      tools: () => ({
        approvedOnly: true,
        status: { list_orders: 'approved', refund_payment: 'changed' },
      }),
    });
    expect((await agent.listTools()).tools.map((t) => t.name)).toEqual(['list_orders']);

    const changed = await agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(changed.isError).toBe(true);
    expect(text(changed)).toContain('changed after it was approved');
    expect(text(changed)).toContain('The tool was not called');
    const fresh = await agent.callTool({
      name: 'flaky_refund',
      arguments: { amount_cents: 5 },
    });
    expect(text(fresh)).toContain('has not been approved');
    // Neither reached the tool, and Riskbound was not asked to decide.
    expect(calls).toEqual([]);
    expect(requests.filter((r) => r.path === '/v1/decisions')).toEqual([]);
    expect(logs.join('\n')).toContain('refused "refund_payment"');

    const ok = await agent.callTool({
      name: 'list_orders',
      arguments: { customer: 'c_1' },
    });
    expect(text(ok)).toBe('ord_1, ord_2');
  });

  it('asks before the first call even if the agent never listed its tools', async () => {
    const { agent, calls, toolReports } = await harness({
      tools: () => ({ approvedOnly: true }),
    });
    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
    expect(toolReports).toHaveLength(1);
    // And not again for every call.
    await agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(toolReports).toHaveLength(1);
  });

  it('goes on as before with a Riskbound that does not keep tools, asking once', async () => {
    const { agent, toolReports, logs } = await harness();
    await agent.listTools();
    await agent.listTools();
    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(result.isError).toBeFalsy();
    expect(toolReports).toHaveLength(1);
    expect(logs.filter((l) => l.includes('tools are not reported'))).toHaveLength(1);
  });

  it('goes on when the report fails, since every call is still checked', async () => {
    const { agent, logs } = await harness({ tools: () => 500 });
    expect((await agent.listTools()).tools).toHaveLength(4);
    const result = await agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(result.isError).toBeFalsy();
    expect(logs.join('\n')).toContain('tools could not be reported');
  });

  it('reports nothing when told not to', async () => {
    const { agent, toolReports } = await harness(
      { tools: () => ({ approvedOnly: true }) },
      { approvedTools: { report: false } },
    );
    expect((await agent.listTools()).tools).toHaveLength(4);
    expect(toolReports).toEqual([]);
  });
});
