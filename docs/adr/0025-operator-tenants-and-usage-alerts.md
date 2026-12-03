# 0025: The operator sees tenants and sets limits; usage alerts

Date: 2026-12-04. Status: accepted. Builds on ADR 0023 and ADR 0024.

## Context

ADR 0024 metered a hosted service and stopped a tenant at its allowance.
Two things were missing. Raising a tenant's limit took SQL on the server as
the owner of the tables. And a tenant found out it had run out only when
its agents were refused.

## Decision

- **`GET /v1/operator/tenants`** lists every tenant with this month's
  checked actions, the limit set on it, the limit that applies, and the
  address its invite went to. **`POST /v1/operator/tenants/:id/limit`** sets
  `action_limit`: a number, 0 for no limit, or null for the server's
  default. Both need the operator key. The limit is read on every request,
  so a change works at once.
- **Usage alerts.** When `USAGE_ALERT_WEBHOOK_URL` is set, the API posts
  there when a tenant reaches 80% of its allowance and again when it is
  used up: `{ type: "usage.alert", level, tenant_id, name, contact_email,
  checked_actions, included, period_end }`, with the operator key as a
  bearer token. Each level is raised once a month per tenant; a row in
  `site.usage_alerts` records it, so a restart does not repeat it.
- **An alert never fails a request.** The call to the receiver is not
  awaited, and an error raising the alert is logged and dropped.
- The API still sends no email. The receiver decides who to tell. For
  riskbound.ai it is the website, which emails the tenant and the operator.

## Consequences

- An alert that the receiver misses is not retried: the row says it was
  raised. The operator's tenant list still shows the usage.
- A tenant made with `create-tenant`, not from an invite, has no contact
  address, so only the operator hears about it.
- The operator's functions read across tenants. They are SECURITY DEFINER
  functions granted to `riskbound_app`, like the others in ADR 0023; what
  guards them is the operator key, checked in the API.
