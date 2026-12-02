# Food delivery

A support agent for a food delivery app. It refunds orders, credits wallets,
pays delivery partners small incentives and cancels orders. Amounts are in
paise (₹1 = 100 paise), so `50000` is ₹500.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `refund_order` | A missing item, a wrong order, a late or cold delivery |
| `credit_wallet` | To say sorry with app credit |
| `pay_partner_incentive` | A bonus for a delivery partner, such as for rain or a long wait |
| `cancel_order` | To cancel an order the customer no longer wants |

## Params

`refund_order`:

| Param | Type | Required | Meaning |
|---|---|---|---|
| `amount_minor` | whole number | yes | The refund in paise |
| `currency` | string | yes | `INR` |
| `reason` | string | yes | `missing_item`, `wrong_item`, `late`, `quality` or `not_delivered` |
| `delivery_confirmed` | boolean | yes | `true` if the partner's app marked the order delivered. From your order system |
| `customer_refunds_7d` | whole number | yes | This customer's refunds in the last 7 days, from your records |

`credit_wallet` and `pay_partner_incentive`: `amount_minor`, `currency`.
`cancel_order`: `restaurant_accepted`, `food_prepared` (both boolean).

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Refund up to ₹500 | `allow` | `food-refund-small` |
| Refund up to ₹3,000 | `ask_human` | `food-refund-needs-approval` |
| "Not delivered" on an order the partner marked delivered | `ask_human` | `food-refund-contested-delivery` stops the automatic path |
| A customer's fourth refund in 7 days | `ask_human` | `food-refund-frequent-refunder` stops the automatic path |
| Refund over ₹3,000 | `block` | `food-refund-hard-cap` |
| Refund in another currency | `block` | `food-refund-currency` |
| Refunds today would pass ₹2,00,000 | `block` | `food-refund-daily-budget` |
| Wallet credit up to ₹100 / up to ₹500 / over | `allow` / `ask_human` / `block` | `food-wallet-*` |
| Partner incentive up to ₹200 / up to ₹1,000 / over | `allow` / `ask_human` / `block` | `food-incentive-*` |
| Cancel before the restaurant accepts | `allow` | `food-cancel-before-accept` |
| Cancel after it accepts, before cooking | `ask_human` | `food-cancel-before-prep` |
| Cancel once the food is prepared | `dry_run` if the caller has one, else `block` | `food-cancel-prepared-preview` |

## Tune it

- "Not delivered" on a delivered order is the most common refund abuse in
  food delivery. If your partners' app records a photo on delivery, add it
  as a param and let photo-backed claims through.
- The dry run on prepared food lets the agent show the customer what a
  cancellation would cost the restaurant before anyone decides.
