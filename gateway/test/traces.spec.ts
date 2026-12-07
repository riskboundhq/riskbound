import { createHash } from 'node:crypto';
import { endGatewayTrace } from '../src/proxy.js';
import { harness, REFUND, text } from './harness.js';

// The gateway records each tool call as a step of a run (docs/adr/0029).
// The record is best effort: nothing about it may change, delay or stop a
// call.

const sha = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

type Step = {
  id: string;
  kind: string;
  name: string;
  status: string;
  attrs: Record<string, unknown>;
  io: Array<{ name: string; chars: number; sha256: string; text?: string }>;
};

const stepCalls = (requests: Array<{ path: string; body?: Record<string, unknown> }>) =>
  requests.filter((r) => r.path === '/v1/runs/steps').map((r) => r.body!);
const stepsOf = (requests: Parameters<typeof stepCalls>[0]) =>
  stepCalls(requests).flatMap((b) => b.steps as Step[]);

describe('the gateway records tool calls', () => {
  it('records a checked call as a step, and the decision names it', async () => {
    const h = await harness({ traces: 'ok', decide: () => ({ outcome: 'allow' }) });
    const result = await h.agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(text(result)).toBe('refunded 48000');
    await endGatewayTrace(h.gateway);

    const [step] = stepsOf(h.requests);
    expect(step).toMatchObject({
      kind: 'tool',
      name: 'refund_payment',
      status: 'ok',
      attrs: { tool: 'refund_payment' },
    });
    // What went in and what came out, as hashes. The text stays here.
    expect(step!.io.map((t) => t.name)).toEqual(['arguments', 'result']);
    expect(step!.io[0]).toMatchObject({ sha256: sha(REFUND) });
    expect(step!.io.every((t) => t.text === undefined)).toBe(true);
    expect(JSON.stringify(stepCalls(h.requests))).not.toContain('ord_2291');

    const [batch] = stepCalls(h.requests);
    const decision = h.requests.find((r) => r.path === '/v1/decisions')!.body!;
    expect(decision).toMatchObject({
      run_id: (batch!.run as { id: string }).id,
      step_id: step!.id,
    });
    expect(batch!.run).toMatchObject({ agent: 'support-bot' });
    expect(batch).not.toHaveProperty('content');
    // The run was ended with the session.
    expect(stepCalls(h.requests).at(-1)!.end).toEqual({ status: 'ok' });
  });

  it('records a read-only call too, which Riskbound is not asked about', async () => {
    const h = await harness({ traces: 'ok' });
    await h.agent.callTool({ name: 'list_orders', arguments: { customer: 'c_1' } });
    await endGatewayTrace(h.gateway);

    expect(h.requests.filter((r) => r.path === '/v1/decisions')).toEqual([]);
    expect(stepsOf(h.requests)).toMatchObject([
      { kind: 'tool', name: 'list_orders', status: 'ok' },
    ]);
  });

  it('records a blocked call as a failed step, and the tool is not called', async () => {
    const h = await harness({
      traces: 'ok',
      decide: () => ({ outcome: 'block', reasons: ['refund-hard-cap'] }),
    });
    const result = await h.agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(text(result)).toMatch(/blocked/);
    expect(h.calls).toEqual([]);
    await endGatewayTrace(h.gateway);

    const [step] = stepsOf(h.requests);
    expect(step).toMatchObject({ name: 'refund_payment', status: 'error' });
    expect(step!.io.map((t) => t.name)).toEqual(['arguments']);
  });

  it('sends steps soon after a call, without waiting for the session to end', async () => {
    const h = await harness({ traces: 'ok' }, {}, { traceFlushMs: 10 });
    await h.agent.callTool({ name: 'list_orders', arguments: { customer: 'c_1' } });
    await h.agent.callTool({ name: 'list_orders', arguments: { customer: 'c_2' } });
    await vi.waitFor(() => expect(stepsOf(h.requests)).toHaveLength(2));
    // Still open: nothing has ended the run.
    expect(stepCalls(h.requests).some((b) => b.end)).toBe(false);
  });

  it('sends the text only when the config asks for it', async () => {
    const h = await harness({ traces: 'ok' }, { traces: { content: 'screen' } });
    await h.agent.callTool({ name: 'list_orders', arguments: { customer: 'c_1' } });
    await endGatewayTrace(h.gateway);
    const [batch] = stepCalls(h.requests);
    expect(batch!.content).toBe('screen');
    expect((batch!.steps as Step[])[0]!.io[1]!.text).toContain('ord_1, ord_2');
  });

  it('records nothing when traces are turned off', async () => {
    const h = await harness({ traces: 'ok' }, { traces: { enabled: false } });
    await h.agent.callTool({ name: 'refund_payment', arguments: REFUND });
    await endGatewayTrace(h.gateway);
    expect(stepCalls(h.requests)).toEqual([]);
    const decision = h.requests.find((r) => r.path === '/v1/decisions')!.body!;
    expect(decision).not.toHaveProperty('run_id');
  });
});

describe('when the record cannot be kept', () => {
  it('a Riskbound from before traces: calls work, and it stops trying', async () => {
    const h = await harness(
      { decide: () => ({ outcome: 'allow' }) },
      {},
      { traceFlushMs: 5 },
    );
    const first = await h.agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(text(first)).toBe('refunded 48000');
    await vi.waitFor(() =>
      expect(h.logs.some((l) => l.includes('traces turned off'))).toBe(true),
    );
    const tries = stepCalls(h.requests).length;

    const second = await h.agent.callTool({ name: 'refund_payment', arguments: REFUND });
    expect(text(second)).toBe('refunded 48000');
    await endGatewayTrace(h.gateway);
    expect(stepCalls(h.requests)).toHaveLength(tries);
    expect(h.logs.filter((l) => l.includes('traces turned off'))).toHaveLength(1);
    expect(h.calls).toHaveLength(2);
  });

  it('a Riskbound that fails to take the steps: calls are unchanged', async () => {
    const h = await harness(
      { traces: 500, decide: () => ({ outcome: 'allow' }) },
      {},
      { traceFlushMs: 5 },
    );
    for (let i = 0; i < 3; i++) {
      const result = await h.agent.callTool({
        name: 'refund_payment',
        arguments: REFUND,
      });
      expect(text(result)).toBe('refunded 48000');
    }
    await endGatewayTrace(h.gateway);
    expect(h.calls).toHaveLength(3);
    // Ending twice is safe.
    await endGatewayTrace(h.gateway);
  });

  it('a tool that fails: the agent gets the tool own error, and the step says so', async () => {
    const h = await harness({ traces: 'ok', decide: () => ({ outcome: 'allow' }) });
    const result = (await h.agent.callTool({
      name: 'flaky_refund',
      arguments: REFUND,
    })) as { isError?: boolean };
    expect(result.isError).toBe(true);
    await endGatewayTrace(h.gateway);
    expect(stepsOf(h.requests)).toMatchObject([
      { name: 'flaky_refund', status: 'error' },
    ]);
  });
});
