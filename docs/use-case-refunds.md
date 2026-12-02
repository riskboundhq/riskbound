# First use case: refunds by a support agent

Phase 1 is built around one real action, so every design choice can be tested
against it.

## The situation

A support agent can issue refunds through a payments API. Today the only limit
is its prompt.

## The rule, in plain words

- Refunds up to $100 go through.
- Refunds over $100 and up to $500 wait for a person in finance.
- Refunds over $500 never run.
- The agent can refund at most $2,000 in a day and act at most 30 times a minute.
- Anyone on call can stop the agent, or every agent, at once.

## The same rule as policy

Amounts are in minor units (cents), so there are no fractions.

```cedar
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

The daily cap and the rate limit are settings on the agent, not policy text,
because they depend on history the policy does not see.

## The same rule in the agent's code

```ts
const riskbound = createRiskbound({ apiKey, baseUrl });
const refund = riskbound.guard("refund", { agent: "support-bot" });

// What the agent wants to do, then the action itself.
await refund(
  { order_id: "ord_2291", amount_minor: 48000, currency: "USD" },
  () => payments.refund("ord_2291", 48000),
);
```

## Expected behaviour

| Request | Outcome | Reason recorded |
|---|---|---|
| Refund $40 | `allow` | `refund-small` |
| Refund $480 | `ask_human` | `refund-needs-approval` |
| Refund $900 | `block` | `refund-hard-cap` |
| Refund $40 after $1,980 already refunded today | `block` | `spend_cap` |
| 31st action in a minute | `block` | `rate_limited` |
| Any action while the agent is paused | `block` | `agent_paused` |
| Any action with the tenant kill switch on | `block` | `kill_switch` |
| Any action when the backend cannot be reached | The SDK throws; the action does not run | fail closed |

These rows are the acceptance tests for Phase 1. Each one is a test in
`test/` or `sdk/test/`.

## Done when

A design partner runs this action behind the guard in production, and the
decision log shows each of the first three outcomes at least once.
