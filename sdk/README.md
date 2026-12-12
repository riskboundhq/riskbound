# Riskbound SDK (TypeScript)

The TypeScript SDK. It asks Riskbound before an AI agent acts, then carries out
the answer. It has no dependencies.

```sh
npm install @riskbound/sdk
```

```ts
import { createRiskbound, RiskboundBlockedError } from '@riskbound/sdk';

const riskbound = createRiskbound({
  apiKey: process.env.RISKBOUND_API_KEY!,
  baseUrl: 'http://localhost:8200',
});

const refund = riskbound.guard('refund', { agent: 'support-bot' });

try {
  const result = await refund(
    { order_id: 'ord_2291', amount_minor: 48000, currency: 'USD' },
    () => payments.refund('ord_2291', 48000),
  );
  // result.outcome is "allow" or "ask_human"; result.value is what the action returned.
} catch (err) {
  if (err instanceof RiskboundBlockedError) {
    // err.reasons says why: a policy id, "spend_cap", "kill_switch", ...
  }
}
```

## What happens for each outcome

| Outcome     | What the SDK does                                                   |
| ----------- | ------------------------------------------------------------------- |
| `allow`     | Runs the action and reports the result                              |
| `ask_human` | Waits for a person. Runs on approval; throws on rejection or expiry |
| `dry_run`   | Runs the `dryRun` handler you passed, never the real action         |
| `block`     | Throws `RiskboundBlockedError`. The action does not run             |

## When Riskbound cannot be reached

By default the guard fails closed: it throws `RiskboundUnavailableError` and the
action does not run. Pass `failMode: "open"` to a guard to run the action
unchecked instead. A rejected request, such as a bad key, is never treated as
unavailable.

## Saying what a tool exposes

Tell Riskbound what a tool reaches outside your organisation, so a policy
can treat it by who will see it and not only by its size:

```ts
const reply = riskbound.guard('send_reply', {
  agent: 'support-bot',
  exposes: ['customer'],
});
```

The four kinds are `customer` (a customer reads it), `public` (anyone can see
it), `money` (it moves or commits money) and `data` (it sends data out). A
policy reads them as `context.exposure`, for example
`when { context.exposure.outward }`. Left out, Riskbound reads the kinds from
the tool's name, which is a guess. An empty list says the tool exposes
nothing. `tool()` takes the same option.

## Reporting the result

After the action runs, the SDK tells Riskbound whether it worked. By default the
guard waits for that report before it returns. Pass `reportResult:
"background"` to `createRiskbound` to return as soon as the action does and send
the report after. This saves one round trip for a caller that is waiting. A
failed report goes to `onError` in both modes and never changes the result.
In background mode, keep the process alive long enough for the report to go
out.

## Screening text

Riskbound reads every string in the params for secrets, personal data and
wording that tries to take over a model, and tells the policy what it found.
To have other text read with the action, such as a model's output before it
is sent, pass it as `screen`:

```ts
const reply = riskbound.guard('send_reply', { agent: 'support-bot' });

await reply({ ticket_id: 'T-1042' }, () => send(draft), {
  screen: { output: draft },
});
```

Text in `screen` is read and never stored. A policy decides what a finding
means, for example `forbid ... when { context.screening.secrets };`. Without
such a rule nothing changes. The `screening` template in `../policies/`
holds the rules to start from, and the starter policy already has them.
See `../docs/adr/0027-content-screening.md`.

## Checking what a tool sent back

Wording that tries to take over a model usually arrives in something the
agent read. Before you hand a tool's result to the model, ask:

```ts
const page = await fetchPage(url);
const check = await riskbound.checkResult({
  agent: 'research-bot',
  tool: 'fetch_page',
  text: { page },
});
if (check.outcome === 'withhold') {
  // Do not give `page` to the model. check.reasons names the rule.
}
```

Your rules for `Action::"receive"` decide; with none, the answer is
`deliver` and what was found is still recorded. It throws when Riskbound
cannot be reached, and then the result was not checked. Up to 8 texts of
50,000 characters, read and never stored. The gateway does this for every
tool call without code. See `../docs/adr/0037-screening-what-tools-return.md`.

## In an agent framework

Agent frameworks call a tool as a function of its arguments. `tool()` wraps
that function, so the tool asks Riskbound before it runs:

```ts
const refundOrder = riskbound.tool(
  'refund',
  {
    agent: 'support-bot',
    // What the policy reads. Left out, the arguments are sent as they are.
    params: (args: { orderId: string; amountMinor: number }) => ({
      order_id: args.orderId,
      amount_minor: args.amountMinor,
      currency: 'USD',
    }),
  },
  async ({ orderId, amountMinor }) => payments.refund(orderId, amountMinor),
);
```

Hand `refundOrder` to the framework wherever it takes the tool's function:
the `execute` of a tool in the Vercel AI SDK or the OpenAI Agents SDK, the
function given to LangChain's `tool()`, a handler of an MCP server. Anything
else the framework passes after the arguments reaches your function too.

When the action may not run, the tool does not throw into the agent loop. It
answers with a sentence for the model, such as `Riskbound did not let this
action run (refund-hard-cap). Nothing was done.`, so the model can tell the
person. Pass `onRefused: (error, args) => ...` to answer with something else.
A request Riskbound rejects, such as a bad key, is still thrown: that is a
bug to fix, not an answer.

`tool()` is `guard()` with the framework's shape around it. It decides
nothing itself. It has no dry run: use `guard()` for a tool that has one.
This wrapper is tested on its own, not inside each framework.

## Passports

A passport is a short signed statement from Riskbound about an agent, to
show another organisation on the same Riskbound server before it lets the
agent use its tools (ADR 0041).

```ts
const { passport } = await riskbound.passport({
  agent: 'support-bot',
  audience: 'https://tools.partner.example/mcp',
});
// Send it as the Bearer token to the other side's Riskbound gateway.
```

It lasts 15 minutes unless you pass `minutes`, 60 at most, and works only
at the place it was made for. Ask for a new one before it runs out.

The side that is shown one asks Riskbound whether it is admitted. The
gateway does this for you. Without it:

```ts
const answer = await riskbound.checkPassport({ passport, audience });
if (!answer.admitted) throw new Error(`Not admitted: ${answer.reason}`);

const refund = riskbound.guard('refund', {
  agent: 'visitors',
  passport: { token: passport, audience },
});
```

The passport gets the agent in. Your policy still decides each action, and
reads the passport as `context.passport`.

## Traces

A run records the steps that led to an action, so a reviewer can see why
the agent tried it.

```ts
const run = riskbound.run({ agent: 'support-bot', name: 'ticket-8812' });

const docs = await run.step('retrieval', 'kb_search', async (s) => {
  const found = await search(question);
  s.set({ doc_count: found.length });
  s.io({ query: question });
  return found;
});

const refund = run.guard('refund');
await refund({ amount_minor: 4000, currency: 'USD' }, doRefund);

await run.end();
```

- **By default, text never leaves your process.** `s.io` hashes each text
  here and sends only its name, length and SHA-256.
- **`content` changes that, per run.** `run({ agent, content: "screen" })`
  also sends each text to Riskbound, which reads it for secrets, personal
  data and injected wording, records what it found, and drops it.
  `content: "store"` also keeps the text for a reviewer, but only if your
  organisation has turned storing on. A text with a secret in it is never
  kept, and kept text is deleted after the number of days your
  organisation chose.
- **Steps never change what a guard does.** They are sent in the
  background. If they cannot be sent, `onError` is called and nothing else
  changes.
- **`run.guard` tells Riskbound which run the action is in.** So the
  agent's budget for one run applies, and a person can stop this run
  without stopping the agent. A guard in a run over its budget is blocked
  with `run_action_cap`, `run_spend_cap` or `run_time_cap`, and one in a
  stopped run with `run_stopped`. Begin a new run to go on. See
  `../docs/adr/0033-run-controls.md`.
- **`run.end()` seals the run** in the evidence log and returns its digest,
  or `null` if Riskbound could not be reached. It never throws.
- Step attributes are limited to `model`, `provider`, `input_tokens`,
  `output_tokens`, `doc_count`, `tool` and `error_type`.

See `../docs/adr/0029-traces.md`.

## How requests are labelled

Every decision request carries `via: "sdk"`. The risk score counts how much
of an agent's traffic comes through the gateway, which the agent cannot go
around (`../docs/adr/0010-risk-score.md`). The gateway sets `via: "gateway"`
itself. Agent code leaves `via` unset. Riskbound believes `"gateway"` only
from a gateway key. From any other key the request is blocked with the
reason `via_not_trusted` (`../docs/adr/0012-gateway-keys.md`).

## Amounts

Send amounts as whole numbers in minor units (`amount_minor: 48000` for
$480.00). Fractions are rejected.

## Develop

```bash
npm install
npm run lint && npm run typecheck && npm test && npm run build
```

Try it against a local backend:

```bash
RISKBOUND_API_KEY=<agent key from db:seed:dev> npx ts-node examples/refund.ts
```
