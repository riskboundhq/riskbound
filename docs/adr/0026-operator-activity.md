# 0026: Activity for the operator, and an event when a tenant is made

Date: 2026-12-04. Status: accepted. Builds on ADR 0025.

## Context

The operator of a hosted service could see each tenant's usage for the
month, but not whether a tenant was active, or how sign-ups and usage were
moving. Nothing told the operator when an invite turned into a tenant.

## Decision

- `GET /v1/operator/tenants` also returns, per tenant, when it last asked
  for a decision, and for the last seven days how many it asked for, how
  many were held for a person, how many were blocked, and how many agents
  it has registered.
- `GET /v1/operator/activity` returns 14 days of totals across the service,
  one row per UTC day: sign-ups, tenants made and checked actions.
- When an invite is accepted, the API posts `{ type: "tenant.created",
  tenant_id, name, contact_email }` to the same receiver as usage alerts
  (`USAGE_ALERT_WEBHOOK_URL`). The new tenant's admin key is never in it.
  The receiver can welcome the person. Like an alert, the call is not
  awaited and cannot fail the request.

## Consequences

- These are counts and times, never the content of a decision. The operator
  still cannot read a tenant's requests, policies or evidence.
- The daily totals count rows per day on each call. That is fine at this
  size; with many tenants they should be kept as running totals.
- A tenant made with `create-tenant` raises no event: only invites do.
