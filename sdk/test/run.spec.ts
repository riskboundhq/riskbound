import { createHash } from 'node:crypto';
import { createRiskbound, RiskboundBlockedError } from '../src';

// Traces in the SDK: steps are recorded and sent in the background, texts
// are hashed here and never sent, and a trace never changes what a guard
// does.

interface Sent {
  path: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read request fields one by one
  body: Record<string, any>;
}

function backend(options: { failSteps?: boolean; outcome?: string } = {}) {
  const sent: Sent[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    sent.push({ path, body });
    const json = (status: number, value: unknown) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    if (path === '/v1/runs/steps') {
      if (options.failSteps) return json(503, { message: 'down' });
      return json(202, {
        accepted: body.steps.length,
        run: {
          id: body.run.id,
          status: body.end ? 'ok' : 'open',
          digest: body.end ? 'd'.repeat(64) : null,
        },
      });
    }
    if (path === '/v1/decisions') {
      const outcome = options.outcome ?? 'allow';
      return json(200, {
        id: 'dec_1',
        outcome,
        status: outcome === 'allow' ? 'allowed' : 'blocked',
        reasons: outcome === 'allow' ? ['refund-small'] : ['refund-hard-cap'],
        agent: body.agent,
        tool: body.tool,
        policyVersion: 1,
        approval: null,
        createdAt: new Date().toISOString(),
      });
    }
    return json(200, {});
  }) as typeof fetch;
  const stepsSent = () =>
    sent.filter((s) => s.path === '/v1/runs/steps').flatMap((s) => s.body.steps);
  return { sent, fetchImpl, stepsSent };
}

const client = (fetchImpl: typeof fetch, onError?: (e: unknown) => void) =>
  createRiskbound({
    apiKey: 'rb_agent_test',
    baseUrl: 'http://riskbound.test',
    fetch: fetchImpl,
    onError,
  });

describe('a run', () => {
  it('records steps with timing, order and nesting, and closes with a digest', async () => {
    const b = backend();
    const run = client(b.fetchImpl).run({ agent: 'support-bot', name: 'ticket-8812' });

    const docs = await run.step('retrieval', 'kb_search', async (s) => {
      s.set({ doc_count: 2 });
      await s.step('model', 'rerank', (inner) => inner.set({ model: 'small' }));
      return ['a', 'b'];
    });
    expect(docs).toEqual(['a', 'b']);
    expect(await run.end()).toEqual({ digest: 'd'.repeat(64) });

    const [call] = b.sent;
    expect(call!.body.run).toMatchObject({
      id: run.id,
      agent: 'support-bot',
      name: 'ticket-8812',
    });
    expect(call!.body.end).toEqual({ status: 'ok' });
    const steps = b.stepsSent();
    const outer = steps.find((s) => s.name === 'kb_search');
    const inner = steps.find((s) => s.name === 'rerank');
    expect(outer).toMatchObject({
      kind: 'retrieval',
      status: 'ok',
      parent_id: null,
      attrs: { doc_count: 2 },
    });
    expect(inner).toMatchObject({
      kind: 'model',
      parent_id: outer.id,
      attrs: { model: 'small' },
    });
    expect(outer.id).toMatch(/^[0-9a-f]{16}$/);
    expect(outer.seq).toBeLessThan(inner.seq);
    expect(Date.parse(outer.ended_at)).toBeGreaterThanOrEqual(
      Date.parse(outer.started_at),
    );
  });

  it('hashes texts here and never sends them', async () => {
    const b = backend();
    const run = client(b.fetchImpl).run({ agent: 'support-bot' });
    const secret = 'the customer wrote: my card is 4242 4242 4242 4242';
    await run.step('model', 'draft_reply', (s) => s.io({ input: secret }));
    await run.end();

    expect(b.stepsSent()[0].io).toEqual([
      {
        name: 'input',
        chars: secret.length,
        sha256: createHash('sha256').update(secret).digest('hex'),
      },
    ]);
    expect(JSON.stringify(b.sent)).not.toContain('4242');
  });

  it('counts characters the way every SDK does, not UTF-16 units', async () => {
    const b = backend();
    const run = client(b.fetchImpl).run({ agent: 'support-bot' });
    await run.step('model', 'draft', (s) => s.io({ output: 'ok 👍 naïve' }));
    await run.end();
    expect(b.stepsSent()[0].io[0].chars).toBe(10);
  });

  it('records a step that throws as an error, and still throws', async () => {
    const b = backend();
    const run = client(b.fetchImpl).run({ agent: 'support-bot' });
    await expect(
      run.step('tool', 'lookup', () => {
        throw new TypeError('no such order');
      }),
    ).rejects.toThrow('no such order');
    await run.end('error');
    expect(b.stepsSent()[0]).toMatchObject({
      status: 'error',
      attrs: { error_type: 'TypeError' },
    });
    expect(b.sent.at(-1)!.body.end).toEqual({ status: 'error' });
  });

  it('ties a guarded action to the run and records it as a tool step', async () => {
    const b = backend();
    const run = client(b.fetchImpl).run({ agent: 'support-bot' });
    const refund = run.guard('refund');
    const result = await refund({ amount_minor: 4000 }, () => 'refunded');
    expect(result).toMatchObject({ ran: true, outcome: 'allow', value: 'refunded' });
    await run.end();

    const decision = b.sent.find((s) => s.path === '/v1/decisions')!.body;
    const [step] = b.stepsSent();
    expect(decision).toMatchObject({
      agent: 'support-bot',
      run_id: run.id,
      step_id: step.id,
    });
    expect(step).toMatchObject({ kind: 'tool', name: 'refund', status: 'ok' });
  });

  it('records a blocked action as a failed step, and the action does not run', async () => {
    const b = backend({ outcome: 'block' });
    const run = client(b.fetchImpl).run({ agent: 'support-bot' });
    const action = vi.fn();
    await expect(
      run.guard('refund')({ amount_minor: 90000 }, action),
    ).rejects.toBeInstanceOf(RiskboundBlockedError);
    expect(action).not.toHaveBeenCalled();
    await run.end();
    expect(b.stepsSent()[0]).toMatchObject({
      status: 'error',
      attrs: { error_type: 'RiskboundBlockedError' },
    });
  });

  it('ties a decision to a step recorded by another client', async () => {
    const b = backend();
    const run = client(b.fetchImpl).run({ agent: 'support-bot' });
    await run.step('tool', 'refund', async (s) => {
      // A second client, as the gateway makes for each call.
      await client(b.fetchImpl).guard('refund', { agent: 'support-bot' })({}, () => 1, {
        trace: { runId: run.id, stepId: s.id },
      });
    });
    await run.end();
    const decision = b.sent.find((s) => s.path === '/v1/decisions')!.body;
    expect(decision).toMatchObject({ run_id: run.id, step_id: b.stepsSent()[0].id });
    expect(b.stepsSent()).toHaveLength(1);
  });

  it('an ordinary guard sends no run', async () => {
    const b = backend();
    await client(b.fetchImpl).guard('refund', { agent: 'support-bot' })({}, () => 1);
    expect(b.sent[0]!.body).not.toHaveProperty('run_id');
    expect(b.sent[0]!.body).not.toHaveProperty('step_id');
  });
});

describe('sending text', () => {
  it('sends the text only when the run asks, and says what to do with it', async () => {
    const b = backend();
    const run = client(b.fetchImpl).run({ agent: 'support-bot', content: 'store' });
    await run.step('model', 'draft', (s) =>
      s.io({ output: 'your refund is on its way' }),
    );
    await run.end();
    const call = b.sent.find((s) => s.path === '/v1/runs/steps')!;
    expect(call.body.content).toBe('store');
    expect(call.body.steps[0].io[0]).toMatchObject({
      name: 'output',
      chars: 25,
      text: 'your refund is on its way',
    });

    const plain = backend();
    const quiet = client(plain.fetchImpl).run({ agent: 'support-bot' });
    await quiet.step('model', 'draft', (s) =>
      s.io({ output: 'your refund is on its way' }),
    );
    await quiet.end();
    expect(plain.sent[0]!.body).not.toHaveProperty('content');
    expect(plain.stepsSent()[0].io[0]).not.toHaveProperty('text');
  });

  it('cuts a long text short, with the length and hash of the whole', async () => {
    const b = backend();
    const run = client(b.fetchImpl).run({ agent: 'support-bot', content: 'screen' });
    const long = '👍'.repeat(20_000);
    await run.step('retrieval', 'doc', (s) => s.io({ document: long }));
    await run.end();
    const sent = b.stepsSent()[0].io[0];
    expect(sent.chars).toBe(20_000);
    expect(sent.sha256).toBe(createHash('sha256').update(long).digest('hex'));
    expect([...sent.text]).toHaveLength(16_000);
    expect(sent.text.endsWith('👍')).toBe(true);
  });

  it('keeps each request to a bounded amount of text', async () => {
    const b = backend();
    const run = client(b.fetchImpl).run({ agent: 'support-bot', content: 'store' });
    for (let i = 0; i < 40; i++) {
      await run.step('retrieval', `doc${i}`, (s) =>
        s.io({ document: 'x'.repeat(16_000) }),
      );
    }
    await run.end();
    const calls = b.sent.filter((s) => s.path === '/v1/runs/steps');
    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) {
      const text = c.body.steps.reduce(
        (n: number, s: { io: { text: string }[] }) => n + s.io[0]!.text.length,
        0,
      );
      expect(text).toBeLessThanOrEqual(200_000);
    }
    expect(b.stepsSent().map((s) => s.name)).toEqual(
      Array.from({ length: 40 }, (_, i) => `doc${i}`),
    );
    expect(calls.filter((c) => c.body.end)).toHaveLength(1);
  });

  it('refuses a content mode it does not know', () => {
    expect(() =>
      client(backend().fetchImpl).run({ agent: 'a', content: 'everything' as never }),
    ).toThrow(/content/);
  });
});

describe('when traces cannot be sent', () => {
  it('reports it through onError and changes nothing else', async () => {
    const b = backend({ failSteps: true });
    const errors: unknown[] = [];
    const run = client(b.fetchImpl, (e) => errors.push(e)).run({ agent: 'support-bot' });

    const value = await run.step('model', 'draft', () => 42);
    const result = await run.guard('refund')({ amount_minor: 4000 }, () => 'refunded');
    expect(value).toBe(42);
    expect(result).toMatchObject({ ran: true, value: 'refunded' });

    expect(await run.end()).toEqual({ digest: null });
    expect(errors.length).toBeGreaterThan(0);
  });

  it('sends in batches of at most 100, and ends once', async () => {
    const b = backend();
    const run = client(b.fetchImpl).run({ agent: 'support-bot' });
    for (let i = 0; i < 230; i++) await run.step('other', `s${i}`, () => i);
    const first = run.end();
    expect(run.end()).toBe(first);
    await first;

    const calls = b.sent.filter((s) => s.path === '/v1/runs/steps');
    expect(calls.every((c) => c.body.steps.length <= 100)).toBe(true);
    expect(b.stepsSent()).toHaveLength(230);
    expect(calls.filter((c) => c.body.end)).toHaveLength(1);
    expect(calls.at(-1)!.body.end).toEqual({ status: 'ok' });
    // Steps made after the end are not sent.
    await run.step('other', 'late', () => 1);
    await run.flush();
    expect(b.stepsSent()).toHaveLength(230);
  });

  it('needs an agent', () => {
    expect(() => client(backend().fetchImpl).run({ agent: '' })).toThrow(/agent/);
  });
});
