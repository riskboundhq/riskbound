# Riskbound: rules for coding agents

For Riskbound 0.10. Give this file to a coding assistant that is adding
Riskbound to an agent, so it writes the guard and the policy correctly.

Riskbound checks an AI agent's action before it runs. A policy decides one
of four outcomes: `allow`, `ask_human`, `dry_run` or `block`. Every
decision goes into a signed log.

## The rules that matter most

1. **Put the side effect inside the guard.** The second argument is the
   action. It runs only if the policy allows it. Never call the real
   function before or beside the guard.
2. **Limits live in the policy, not in the agent's code.** Do not write
   `if (amount > 500)` around a guard. Write a Cedar rule.
3. **Never catch a blocked error and run the action anyway.** A block is
   the answer.
4. **Amounts are whole numbers in minor units.** `amount_minor: 48000` is
   $480.00. No floats.
5. **Send every param the policy reads.** A missing one blocks the call.
6. **Leave `failMode` alone.** The default fails closed. Set `"open"`
   only if the user asks for it in words.
7. **Say what a tool exposes when you know.** Pass `exposes` to the guard:
   `customer` for a message a customer reads, `public` for a post, `money`
   for a payment or refund, `data` for an export. Do not understate it.
8. **The agent's key comes from the environment.** Never write a key into
   code, a config file or a prompt. Never give an agent an admin key.

## TypeScript

```sh
npm install @riskbound/sdk
```

```ts
import { createRiskbound, RiskboundBlockedError } from "@riskbound/sdk";

const riskbound = createRiskbound({
  apiKey: process.env.RISKBOUND_API_KEY!,
  baseUrl: process.env.RISKBOUND_API_URL!,
});

// One guard for each tool. The first argument is the tool's name in the
// policy. `agent` is the agent's registered name.
const refund = riskbound.guard("refund", { agent: "support-bot" });

try {
  const result = await refund(
    { order_id: orderId, amount_minor: amountMinor, currency: "USD" },
    () => payments.refund(orderId, amountMinor),
  );
  // result.outcome is "allow" or "ask_human". result.value is what the
  // action returned.
} catch (err) {
  if (err instanceof RiskboundBlockedError) {
    // err.reasons says why: a policy id, "spend_cap", "kill_switch", ...
    // Tell the user. Do not retry with a smaller amount to get under a rule.
  } else {
    throw err;
  }
}
```

Options on a call, as the third argument:

| Option | Use |
|---|---|
| `dryRun: () => ...` | A version of the action with no side effects. Without it, policy never offers a dry run |
| `idempotencyKey` | The same key gets the same answer, not a new decision. Use it when a call may be retried |
| `screen: { output: text }` | Extra text to read for secrets, personal data and injected wording, such as a model's reply before it is sent |

Errors, all from `@riskbound/sdk`:

| Error | Meaning | What to do |
|---|---|---|
| `RiskboundBlockedError` | Policy or a limit said no, or a person rejected it | Stop. Report `err.reasons` |
| `RiskboundApprovalTimeoutError` | Nobody answered in time | Stop. The action did not run |
| `RiskboundUnavailableError` | Riskbound could not be reached | Stop. The action did not run |
| `RiskboundRequestError` | The request was refused, such as a bad key | Fix the code or the key |

`ask_human` waits inside the call until a person approves or rejects. Do
not build a second approval flow around it.

Inside an agent framework, wrap the tool's function with `tool()` and hand
the result to the framework as the tool's `execute` or handler:

```ts
const refundOrder = riskbound.tool(
  "refund",
  {
    agent: "support-bot",
    params: (a: { orderId: string; amountMinor: number }) => ({
      order_id: a.orderId,
      amount_minor: a.amountMinor,
      currency: "USD",
    }),
  },
  async ({ orderId, amountMinor }) => payments.refund(orderId, amountMinor),
);
```

A wrapped tool does not throw when the action may not run. It answers with
a sentence for the model that says why. Pass that on to the user. In
Python, `rb.tool("refund", agent="support-bot", params=...)` is a decorator
for the tool's function, put under the framework's own, such as
`@function_tool` or `@tool`.

`createRiskbound({ reportResult: "background" })` returns as soon as the
action does and reports the result after. Use it when a caller is waiting,
and keep the process alive long enough to send the report.

## Python

```sh
pip install riskbound
```

```python
import os
from riskbound import Riskbound, RiskboundBlockedError

rb = Riskbound(
    api_key=os.environ["RISKBOUND_API_KEY"],
    base_url=os.environ["RISKBOUND_API_URL"],
)
refund = rb.guard("refund", agent="support-bot")

try:
    result = refund(
        {"order_id": order_id, "amount_minor": amount_minor, "currency": "USD"},
        lambda: payments.refund(order_id, amount_minor),
    )
except RiskboundBlockedError as err:
    ...  # err.reasons says why. Stop.
```

For asyncio use `AsyncRiskbound` and `await refund(...)`. The call takes
`dry_run=`, `idempotency_key=` and `screen=`. With
`report_result="background"` on `AsyncRiskbound`, call `await rb.drain()`
before the program exits.

## Traces

A run records the steps that led to an action. Use it when the user wants
a reviewer to see why the agent acted.

```ts
const run = riskbound.run({ agent: "support-bot", name: "ticket-8812" });

const docs = await run.step("retrieval", "kb_search", async (s) => {
  const found = await search(question);
  s.set({ doc_count: found.length });
  s.io({ query: question });
  return found;
});

await run.guard("refund")({ amount_minor: 4000, currency: "USD" }, doRefund);
await run.end();
```

- Use `run.guard`, not `riskbound.guard`, inside a run.
- Always end the run. In Python, `with rb.run(...) as run:` does it.
- `s.io` sends a hash, not the text. Do not add `content: "screen"` or
  `content: "store"` unless the user asks: they send text to the server.
- Step kinds: `model`, `retrieval`, `tool`, `guardrail`, `agent`, `other`.
- Do not put customer data in a run's `name`.

## Writing a policy

Policies are Cedar. One organisation has one live policy set.

```cedar
// up to $100 runs, up to $500 asks a person, above that never runs
@id("refund-small")
permit (principal, action == Action::"act", resource == Tool::"refund")
when { context.amount_minor <= 10000 };

@id("refund-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"refund")
when { context.amount_minor <= 50000 };

@id("refund-hard-cap")
forbid (principal, action, resource == Tool::"refund")
when { context.amount_minor > 50000 };
```

| Cedar action | Outcome if permitted |
|---|---|
| `Action::"act"` | `allow` |
| `Action::"act_with_approval"` | `ask_human` |
| `Action::"dry_run"` | `dry_run`, only when the call passed a dry-run handler |
| none | `block` |

- **Every policy has a unique `@id`.** It is the reason a caller and the
  log see.
- **Scope every policy to its tool** with `resource == Tool::"name"`. The
  name is the first argument of `guard`.
- **The principal is the agent:** `principal == Agent::"support-bot"`.
- **The params are `context`.** `amount_minor` in the call is
  `context.amount_minor`.
- **A `forbid` beats every `permit`.** A hard limit is a `forbid` with no
  action in its scope. A `forbid` on `Action::"act"` alone sends the call
  to a person in place of blocking it.
- **No rule means block.** A tool no policy names is blocked.
- **No floats.** Compare whole numbers.
- Riskbound adds `context.tool`, `context.agent`,
  `context.spent_today_minor`, `context.behaviour`,
  `context.screening` and `context.run`. A call cannot overwrite them. Their keys are in
  `policies/README.md`.
- What a tool sends back is screened too, when calls go through the
  gateway. A rule about results names `Action::"receive"` and sees only
  `context.tool`, `context.agent` and `context.screening`. With no such
  rule a result is delivered.
- Start from a template in `policies/` when one fits.

Test a policy before it goes live, and write the cases down:

```sh
riskbound policy test refunds.cedar --cases cases.json
riskbound policy push refunds.cedar --note "refund limits"
```

```json
[
  { "name": "refund $40", "tool": "refund", "params": { "amount_minor": 4000 }, "expect": "allow" },
  { "name": "refund $480", "tool": "refund", "params": { "amount_minor": 48000 }, "expect": "ask_human" },
  { "name": "refund $900", "tool": "refund", "params": { "amount_minor": 90000 }, "expect": "block" }
]
```

Before changing a policy that is already live, replay the new file against
what really happened and read what would change:

```sh
riskbound policy replay refunds.cedar --days 30
```

Write a case on each side of every limit. `policy push` makes the policy
live for the whole organisation: ask the user before running it.

## The gateway

If the agent calls its tools over MCP, the gateway can check them with no
change to agent code. Do not also wrap those tools in an SDK guard.

- `tools` maps an MCP tool to a policy tool and its params:
  `{ "refund_payment": { "tool": "refund", "params": { "amount_minor": "amount_cents" } } }`.
- `readOnlyTools` are forwarded with no check. Keep the list short, and
  never put a tool that changes something in it.
- Credentials for the tool server go in the gateway's environment and are
  named in the config as `${NAME}`. Never write them into the config file.

`gateway/README.md` has the full config.

## Do not

- Do not call the action outside the guard "to be safe" or as a fallback.
- Do not turn a block into a warning.
- Do not split one action into smaller ones to get under a limit.
- Do not set `via`. The SDK and the gateway set it.
- Do not invent API routes, options or context keys. If it is not in this
  file or the READMEs it names, it does not exist.
- Do not claim an action is safe because it was checked. The policy
  decides what is allowed, and a person wrote the policy.
