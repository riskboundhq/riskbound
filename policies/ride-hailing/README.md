# Ride-hailing

A support agent for a ride-hailing app. It fixes fares for riders, waives
cancellation fees, adjusts drivers' pay and, with a person's approval,
deactivates accounts. Amounts in US cents.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `adjust_fare` | A longer route, a wrong toll, a trip that should not have been charged |
| `waive_cancellation_fee` | The driver cancelled, or the rider waited too long |
| `pay_driver_adjustment` | A missed toll, a long wait, a fare dispute in the driver's favour |
| `deactivate_account` | A safety report or repeated fraud |

## Params

`adjust_fare`:

| Param | Type | Required | Meaning |
|---|---|---|---|
| `amount_minor` | whole number | yes | What goes back to the rider, in cents |
| `currency` | string | yes | `USD` |
| `trip_fare_minor` | whole number | yes | What the trip cost. From your trip records |

`waive_cancellation_fee`: `amount_minor`.
`pay_driver_adjustment`: `amount_minor`, `currency`.
`deactivate_account`: `account_type`, `rider` or `driver`.

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Fare fix up to $15 | `allow` | `ride-fare-small` |
| Fare fix up to $100 | `ask_human` | `ride-fare-needs-approval` |
| More back than the trip cost | `block` | `ride-fare-over-trip` |
| Fare fix over $100 | `block` | `ride-fare-hard-cap` |
| Another currency | `block` | `ride-fare-currency` |
| Fare fixes today would pass $5,000 | `block` | `ride-fare-daily-budget` |
| Fee waiver up to $10 / up to $30 / over | `allow` / `ask_human` / `block` | `ride-waiver-*` |
| Driver adjustment up to $25 | `allow` | `ride-driver-pay-small` |
| Driver adjustment up to $200 | `ask_human` | `ride-driver-pay-needs-approval` |
| Driver adjustment up to $1,000 | `dry_run` if the caller has one, else `block` | `ride-driver-pay-preview` |
| Driver adjustment over $1,000 | `block` | `ride-driver-pay-hard-cap` |
| Deactivate a rider or a driver | `ask_human`, always | `ride-deactivate-needs-approval` |

## Tune it

- Deactivation always goes to a person. For a driver it takes away their
  income, and many places regulate how platforms do that. Keep it that way.
- `ride-fare-over-trip` is a sanity check a model can fail: refunding $40 on
  an $11 trip. It holds whatever the other limits say.
