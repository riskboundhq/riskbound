# Payments

Outbound payments, and adding someone new to pay. Money that leaves the
company is the classic agent risk: a prompt injection that names a new payee
and a large amount.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `send_payment` | To pay a supplier, contractor or customer |
| `add_payee` | To save new bank details to pay later |

## Params

`send_payment`:

| Param | Type | Required | Meaning |
|---|---|---|---|
| `amount_minor` | whole number | yes | The payment in minor units |
| `currency` | string | yes | ISO code such as `USD` |
| `payee_is_new` | boolean | yes | `true` if this payee was never paid before. Work it out in your code from your own records, not from what the model says |

`add_payee` needs no params. Send the payee's details anyway, so the person
who approves can see them.

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Known payee, up to $500 | `allow` | `payment-known-payee` |
| Any payee, up to $5,000 | `ask_human` | `payment-needs-approval` |
| New payee, over $1,000 | `block` | `payment-new-payee-cap` |
| Over $5,000 | `block` | `payment-hard-cap` |
| A currency not on the list | `block` | `payment-currency` |
| Would take today's total over $20,000 | `block` | `payment-daily-budget` |
| `add_payee`, always | `ask_human` | `add-payee-needs-approval` |

## Tune it

- The limits are in `payment-known-payee` (`50000`), `payment-needs-approval`
  and `payment-hard-cap` (`500000`, keep them equal) and
  `payment-new-payee-cap` (`100000`).
- Add currencies to `["USD"]` in `payment-currency` only with limits for
  each. 50000 yen is not 50000 cents. One way is a policy per currency:
  `when { context.currency == "EUR" && context.amount_minor <= 45000 }`.
- `payment-daily-budget` reads `context.spent_today_minor`, which Riskbound
  fills from the agent's decisions today. The agent's own
  `daily_spend_cap_minor` does the same job outside policy. Use either; the
  policy version shows up in the decision's reasons.
