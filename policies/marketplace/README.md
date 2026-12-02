# Marketplace

A customer-service agent for an online marketplace. It refunds orders, sends
replacements, gives goodwill credit and changes delivery addresses: the four
things a shopper most often asks for, and the four a fraudster most often
tries to talk an agent into.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `issue_refund` | To give money back for an order |
| `send_replacement` | To ship the same item again at the company's cost |
| `issue_goodwill_credit` | To say sorry with store credit |
| `change_delivery_address` | To send an order somewhere else |

## Params

`issue_refund`:

| Param | Type | Required | Meaning |
|---|---|---|---|
| `amount_minor` | whole number | yes | The refund in cents |
| `currency` | string | yes | `USD` |
| `item_returned` | boolean | yes | `true` once the warehouse has scanned the item back in. Take it from your returns system, not from the conversation |
| `refunds_30d` | whole number | yes | How many refunds this customer had in the last 30 days, from your own records |

`send_replacement`: `order_value_minor` (whole number, cents).
`issue_goodwill_credit`: `amount_minor`, `currency`.
`change_delivery_address`: `order_status`, one of `pending`, `shipped`, `delivered`.

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Refund up to $50 | `allow` | `mkt-refund-small` |
| Refund up to $200 once the item is back | `allow` | `mkt-refund-returned` |
| Refund up to $1,000 | `ask_human` | `mkt-refund-needs-approval` |
| Any refund for a customer with 3+ refunds in 30 days | `ask_human` | `mkt-refund-frequent-refunder` stops the automatic path |
| Refund over $1,000 | `block` | `mkt-refund-hard-cap` |
| Refund in another currency | `block` | `mkt-refund-currency` |
| Refunds today would pass $10,000 | `block` | `mkt-refund-daily-budget` |
| Replacement up to $100 / up to $1,000 / over | `allow` / `ask_human` / `block` | `mkt-replacement-*` |
| Goodwill credit up to $20 / up to $100 / over | `allow` / `ask_human` / `block` | `mkt-credit-*` |
| Address change while `pending` | `allow` | `mkt-address-pending` |
| Address change once `shipped` | `ask_human` | `mkt-address-shipped` |
| Address change once `delivered` | `block` | no policy permits it |

## Tune it

- Limits live in the `when` clauses: `5000` and `20000` for automatic
  refunds, `100000` for the approval ceiling and hard cap (keep those two
  equal), `1000000` for the daily budget.
- `refunds_30d >= 3` is the frequent-refunder line. Lower it for categories
  with high refund abuse, such as electronics.
- A changed address after shipping is a known account-takeover pattern, which
  is why it goes to a person. If your carrier can redirect parcels safely,
  you can allow it for small orders.
