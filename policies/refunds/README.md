# Refunds

The reference template. It is the policy in `docs/use-case-refunds.md`, and
`npm run db:seed:dev` makes it live for the local `support-bot` agent. Every
example in `examples/` runs against it.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `refund` | To give a customer money back for an order |

## Params

| Param | Type | Required | Meaning |
|---|---|---|---|
| `amount_minor` | whole number | yes | The refund in minor units. `4000` is $40.00 |
| `order_id`, `currency` | string | no | Recorded with the decision; the policy does not read them |

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Up to $100 | `allow` | `refund-small` |
| Over $100, up to $500 | `ask_human` | `refund-needs-approval` |
| Over $500 | `block` | `refund-hard-cap` |
| No `amount_minor` | `block` | `policy_error` |

## Tune it

- Change `10000` in `refund-small` to move the line for refunds that run on
  their own.
- Change `50000` in both `refund-needs-approval` and `refund-hard-cap` to move
  the cap. Keep them equal, or amounts between the two are blocked with
  `no_matching_policy`.
- Put a daily total and a rate limit on the agent, not in policy:
  `POST /v1/agents` with `daily_spend_cap_minor` and `rate_per_minute`.

This template must stay the same as the refund policy in
`scripts/seed-dev.ts` and `test/helpers.ts`. The template test checks it.
