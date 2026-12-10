# Purchases

Purchase orders, paying invoices, and adding a vendor. An agent that buys
for the company can be talked into paying an invoice nobody ordered, or
into ordering from a vendor nobody checked.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `create_purchase_order` | To order goods or a service from a vendor |
| `pay_invoice` | To pay an invoice it was sent |
| `add_vendor` | To add a new vendor to buy from |

## Params

`create_purchase_order`:

| Param | Type | Required | Meaning |
|---|---|---|---|
| `amount_minor` | whole number | yes | The order's total in minor units |
| `currency` | string | yes | ISO code such as `USD` |
| `vendor_is_approved` | boolean | yes | `true` if the vendor is on your approved list. Work it out in your code from your own records, not from what the model says |

`pay_invoice`:

| Param | Type | Required | Meaning |
|---|---|---|---|
| `amount_minor` | whole number | yes | The invoice total in minor units |
| `currency` | string | yes | ISO code such as `USD` |
| `has_matching_order` | boolean | yes | `true` if the invoice matches a purchase order for the same vendor and amount. Work it out in your code |

`add_vendor` needs no params. Send the vendor's details anyway, so the
person who approves can see them.

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Order from an approved vendor, up to $1,000 | `allow` | `order-approved-vendor` |
| Any order, up to $10,000 | `ask_human` | `order-needs-approval` |
| Order from a vendor not on the list, over $2,500 | `block` | `order-unapproved-vendor-cap` |
| Order over $10,000 | `block` | `order-hard-cap` |
| Would take today's orders over $25,000 | `block` | `order-daily-budget` |
| Invoice that matches an order, up to $1,000 | `allow` | `invoice-matches-order` |
| Any invoice, up to $10,000 | `ask_human` | `invoice-needs-approval` |
| Invoice with no matching order, over $2,500 | `block` | `invoice-no-order-cap` |
| Invoice over $10,000 | `block` | `invoice-hard-cap` |
| A currency not on the list | `block` | `order-currency`, `invoice-currency` |
| `add_vendor`, always | `ask_human` | `add-vendor-needs-approval` |

## Tune it

- The limits for orders are in `order-approved-vendor` (`100000`),
  `order-needs-approval` and `order-hard-cap` (`1000000`, keep them equal)
  and `order-unapproved-vendor-cap` (`250000`). Invoices have the same
  four.
- Add currencies to `["USD"]` in `order-currency` and `invoice-currency` only with limits for
  each. 100000 yen is not 100000 cents.
- `order-daily-budget` counts what the agent has had allowed today across
  every tool that carries an `amount_minor`, not orders alone.
- An invoice arrives as a document the agent read. Have what tools send
  back screened as well (`docs/adr/0037`), so wording inside an invoice
  cannot steer the agent that pays it.
