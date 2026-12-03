# 0024: Usage metering, a monthly allowance and self-serve sign-up

Date: 2026-12-03. Status: accepted. Builds on ADR 0022 and ADR 0023.

## Context

A hosted Riskbound is offered in three ways: Community (self-hosted, free),
Cloud (hosted, pay as you go) and Enterprise. Cloud needs three things the
code did not have: a count of what each tenant uses, a free allowance that
is enforced, and a way to sign up without waiting to be invited.

## Decision

- **The unit is a checked action**: one request for a decision
  (`POST /v1/decisions`), whatever the answer. It is counted per tenant per
  calendar month, in UTC, from the decisions table.
- **`GET /v1/usage`** (admin) returns the month, the count, the allowance and
  what remains. It works on every server, self-hosted included.
- **An allowance only where it is set.** `CLOUD_FREE_ACTIONS` is the monthly
  allowance for each tenant. Unset means no limit, so a self-hosted install
  is never metered into refusing. `tenants.action_limit` overrides it for
  one tenant; 0 there means no limit.
- **Past the allowance, the request is refused** with 402 and the code
  `quota_exceeded`, before anything is decided or recorded. The SDK treats a
  refused request as a refusal, not as Riskbound being unreachable, so the
  action does not run. Failing closed is the honest default: an action that
  was not checked must not look checked.
- **The count is cached for 30 seconds** per tenant and goes up in memory
  between reads, so the check costs no query on most requests.
- **Self-serve sign-up reuses invites.** The website makes an invite for the
  address the visitor typed and emails the link, which proves the address.
  `POST /v1/operator/invites` takes `cooldown_minutes` for this: it refuses
  when an open invite for the address was made that recently, and at most
  200 self-serve invites an hour are made for the whole server.

## Consequences

- There is no billing yet. A tenant that passes its allowance is refused
  until the month ends or its `action_limit` is raised by hand, as the owner
  of the tables. Paying for more needs a billing provider and a spend cap.
- The cache means an allowance can be overshot by a few requests when more
  than one instance runs. Production is one instance (ADR 0008).
- A refused request is not written to the decision log, so the log does not
  show attempts past the allowance.
- The website holds the operator key to make self-serve invites. It is a
  server-side secret there, never sent to the browser.
