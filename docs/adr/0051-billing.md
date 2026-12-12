# ADR 0051: Billing through Stripe

Date: 2026-12-12. Status: accepted. Built and switched off: Riskbound
has no Stripe account yet.

## Context

Riskbound Cloud gives each organisation a monthly allowance of checked
actions (ADR 0024). Past it, a check is refused. The pricing page says
more can be paid for and that paying is not open yet. This builds the
paying, so it opens by setting four values and nothing else.

## Decision

- **Stripe holds the money side.** The card, the address, the tax, the
  invoice and the charge are Stripe's. Riskbound stores the id Stripe
  gives the organisation, the id of its subscription, where it stands
  (none, active, past due, cancelled) and when the period ends. No card
  detail reaches Riskbound.
- **The price is made in Stripe, not in code.** One metered price on a
  billing meter. The free part of the allowance is a tier of that price.
  `STRIPE_PRICE_ID` names it and `STRIPE_METER_EVENT` names the meter's
  event (`checked_actions` unless set).
- **A person adds a way to pay on Stripe's page.** `POST
/v1/billing/checkout` makes the organisation a Stripe customer, with
  its name and our id for it and nothing about a person, and returns a
  link to Stripe Checkout. `POST /v1/billing/portal` returns a link to
  Stripe's page for the card, the invoices and cancelling.
- **Stripe tells Riskbound what changed.** `POST /v1/billing/stripe`
  takes Stripe's notices. One is believed only if its signature checks
  against `STRIPE_WEBHOOK_SECRET` and it is under five minutes old. The
  organisation is found from the customer id in our own table, never
  from what the notice says about itself.
- **An organisation that pays is not refused.** While its status is
  active, the allowance does not stop a check. When a payment fails or
  the subscription ends, it is back on the allowance.
- **Usage is reported every hour.** For each paying organisation, the
  count of actions checked since the last report goes to the meter, with
  an identifier so a report sent twice is counted once. Counting starts
  when paying starts.
- **Off by default.** Without `STRIPE_SECRET_KEY`,
  `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID` and `DASHBOARD_URL`, the
  status says billing is not open, no link is made, the notice route
  answers 404 and no timer runs. A self-hosted server is always in this
  state unless its operator sets them.
- **No library.** Four HTTP calls and one HMAC check, in
  `src/modules/billing/stripe.ts`.

## Limits, said plainly

- **It has not been run against Stripe.** The tests play Stripe with a
  fake. Before opening it: make the meter and the price in a Stripe test
  account, set the test keys on staging, and pay once with a test card.
- **Riskbound does not show the price.** The person sees it on Stripe's
  page. The dashboard says so.
- **Stripe's period is not the calendar month.** The free allowance on
  the dashboard counts by calendar month; a paying organisation's free
  tier counts by Stripe's period, which starts the day it subscribed.
- **A report that Stripe took but that we failed to record is not sent
  again with a larger count**, because the identifier is the same. The
  organisation is billed for less, never for more.
- **The count is of requests for a decision**, as the allowance is. It
  is not split by agent or by outcome.
- **A past-due organisation is refused past the allowance at once.**
  There is no grace period.
- **One price for everyone.** No plans, no discounts and no annual terms
  in code. Enterprise stays a contract.
- **This is not the fee for cover.** Charging for cover is a separate,
  regulated matter (ADR 0052) and nothing here prices it.

## To open it

1. In Stripe: a billing meter with event name `checked_actions` that
   sums `value`; a recurring metered price on it, graduated, with the
   first tier free up to the allowance.
2. A webhook endpoint at `https://<api>/v1/billing/stripe` for
   `customer.subscription.created`, `.updated`, `.deleted` and
   `invoice.payment_failed`.
3. Set `STRIPE_SECRET_KEY` (a restricted key is enough: write customers,
   checkout sessions, portal sessions and meter events),
   `STRIPE_WEBHOOK_SECRET` and `STRIPE_PRICE_ID` on the API.
4. Turn on the customer portal in Stripe.

## Consequences

- Migration 0047 adds `billing_accounts` and two functions that cross
  tenants: one finds a tenant from a customer id, one lists the tenants
  that pay.
- One event, `billing.changed`, with the status before and after.
- A Billing page in the dashboard, for admins.
- The site's pricing page stays as it is until billing is open.
