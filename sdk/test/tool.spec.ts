import {
  createRiskbound,
  refusalMessage,
  RiskboundBlockedError,
  RiskboundRequestError,
  type Decision,
} from '../src';

// `tool()`: the function of an agent framework's tool, made to ask
// Riskbound first.

const decision = (over: Partial<Decision>): Decision => ({
  id: 'dec_1',
  outcome: 'allow',
  status: 'allowed',
  reasons: ['refund-small'],
  agent: 'support-bot',
  tool: 'refund',
  policyVersion: 1,
  approval: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function backend(answer: (body: Record<string, unknown>) => Response) {
  const asked: Record<string, unknown>[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (path === '/v1/decisions') {
      asked.push(body);
      return answer(body);
    }
    return json(200, {});
  }) as typeof fetch;
  const rb = createRiskbound({
    apiKey: 'rb_agent_test',
    baseUrl: 'http://riskbound.test/',
    fetch: fetchImpl,
    sleep: async () => undefined,
  });
  return { asked, rb };
}

interface RefundArgs {
  orderId: string;
  amount: number;
}

describe('tool()', () => {
  it('asks with the arguments, runs the tool and gives back its answer', async () => {
    const { asked, rb } = backend(() => json(200, decision({})));
    const ran: RefundArgs[] = [];
    const refund = rb.tool(
      'refund',
      { agent: 'support-bot' },
      async (args: RefundArgs) => {
        ran.push(args);
        return { refunded: args.amount };
      },
    );

    expect(await refund({ orderId: 'ord_1', amount: 4000 })).toEqual({ refunded: 4000 });
    expect(ran).toEqual([{ orderId: 'ord_1', amount: 4000 }]);
    expect(asked[0]).toMatchObject({
      agent: 'support-bot',
      tool: 'refund',
      params: { orderId: 'ord_1', amount: 4000 },
    });
  });

  it('tells Riskbound what `params` says, in the names the policy reads', async () => {
    const { asked, rb } = backend(() => json(200, decision({})));
    const refund = rb.tool(
      'refund',
      {
        agent: 'support-bot',
        params: (a: RefundArgs) => ({
          order_id: a.orderId,
          amount_minor: a.amount,
          currency: 'USD',
        }),
      },
      (a) => `refunded ${a.orderId}`,
    );
    expect(await refund({ orderId: 'ord_2', amount: 900 })).toBe('refunded ord_2');
    expect(asked[0]!.params).toEqual({
      order_id: 'ord_2',
      amount_minor: 900,
      currency: 'USD',
    });
  });

  it('passes on what the framework hands the tool besides its arguments', async () => {
    const { rb } = backend(() => json(200, decision({})));
    // The Vercel AI SDK calls execute(args, options).
    const tool = rb.tool(
      'lookup',
      { agent: 'support-bot' },
      (args: { id: string }, options: { toolCallId: string }) =>
        `${args.id}:${options.toolCallId}`,
    );
    expect(await tool({ id: 'a' }, { toolCallId: 'call_7' })).toBe('a:call_7');
  });

  it('answers in words when the action is blocked, and does not run it', async () => {
    const { rb } = backend(() =>
      json(
        200,
        decision({ outcome: 'block', status: 'blocked', reasons: ['refund-hard-cap'] }),
      ),
    );
    let ran = false;
    const refund = rb.tool('refund', { agent: 'support-bot' }, () => {
      ran = true;
      return 'done';
    });
    const answer = await refund({ orderId: 'ord_3', amount: 90_000 });
    expect(answer).toBe(
      'Riskbound did not let this action run (refund-hard-cap). Nothing was done.',
    );
    expect(ran).toBe(false);
  });

  it('answers with what onRefused returns, given the error and the arguments', async () => {
    const { rb } = backend(() =>
      json(
        200,
        decision({ outcome: 'block', status: 'blocked', reasons: ['kill_switch'] }),
      ),
    );
    const refund = rb.tool(
      'refund',
      {
        agent: 'support-bot',
        onRefused: (error, args: RefundArgs) => ({
          ok: false,
          order: args.orderId,
          blocked: error instanceof RiskboundBlockedError ? error.reasons : [],
        }),
      },
      () => ({ ok: true, order: '', blocked: [] as string[] }),
    );
    expect(await refund({ orderId: 'ord_4', amount: 1 })).toEqual({
      ok: false,
      order: 'ord_4',
      blocked: ['kill_switch'],
    });
  });

  it('does not run when Riskbound cannot be reached, and says so', async () => {
    const { rb } = backend(() => json(503, { message: 'down' }));
    let ran = false;
    const refund = rb.tool('refund', { agent: 'support-bot' }, () => {
      ran = true;
    });
    expect(await refund({ orderId: 'ord_5', amount: 1 })).toBe(
      'Riskbound could not be reached, so this action was not run. Nothing was done.',
    );
    expect(ran).toBe(false);
  });

  it('throws on a request Riskbound rejects: that is a bug, not an answer', async () => {
    const { rb } = backend(() => json(401, { message: 'bad key' }));
    const refund = rb.tool('refund', { agent: 'support-bot' }, () => 'done');
    await expect(refund({ orderId: 'ord_6', amount: 1 })).rejects.toBeInstanceOf(
      RiskboundRequestError,
    );
  });

  it("lets the tool's own error through", async () => {
    const { rb } = backend(() => json(200, decision({})));
    const refund = rb.tool('refund', { agent: 'support-bot' }, () => {
      throw new Error('payments API is down');
    });
    await expect(refund({ orderId: 'ord_7', amount: 1 })).rejects.toThrow(
      'payments API is down',
    );
  });

  it('sends arguments that are not an object as `input`', async () => {
    const { asked, rb } = backend(() => json(200, decision({})));
    const search = rb.tool('search', { agent: 'support-bot' }, (q: string) => q.length);
    expect(await search('refund policy')).toBe(13);
    expect(asked[0]!.params).toEqual({ input: 'refund policy' });
  });

  it('has one sentence for each way an action does not run', () => {
    expect(refusalMessage(new RiskboundBlockedError(['a', 'b'], 'dec_1'))).toContain(
      '(a, b)',
    );
  });
});
