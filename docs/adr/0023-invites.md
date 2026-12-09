# 0023: Invites turn a waitlist signup into a tenant

Date: 2026-12-03. Status: accepted. Builds on ADR 0022.

## Context

On a multi-tenant server a tenant is made by running `create-tenant` on the
server, and its admin key is passed to the customer by hand (ADR 0017). That
does not scale past a few customers, and the key travels over whatever
channel is at hand.

The waitlist (ADR 0022) could be read only with a script on the server.

## Decision

- **An operator key.** `RISKBOUND_OPERATOR_KEY` is the key of the person who
  runs a hosted Riskbound. It is not a tenant's key and belongs to no
  tenant. A tenant's admin key is refused on operator routes. The routes
  exist only when `WAITLIST=on` and the key is set; otherwise they answer
  404, so a self-hosted install has none of this.
- **Operator routes.** `GET /v1/operator/waitlist` lists signups with their
  status: waiting, invited, invite expired or accepted.
  `POST /v1/operator/invites` takes `{ email, company }` and returns a token
  once. Only the token's SHA-256 is stored. An invite lasts 14 days.
- **Invite routes, no key.** `GET /v1/invites/:token` says who the invite is
  for. `POST /v1/invites/:token/accept` takes `{ organisation }`, makes the
  tenant and its first admin key, and returns the key once. The token is the
  proof; it is 256 random bits.
- **Once.** Accepting claims the invite in one statement before the tenant
  is made, so two accepts at once make one tenant. If making the tenant
  fails, for example because the name is taken, the claim is given back and
  the person can try again. A used or expired invite answers 410.
- **Storage.** `site.invites` sits beside the waitlist, outside row-level
  security. `riskbound_app` reaches both only through SECURITY DEFINER
  functions.

## Consequences

- ADR 0022 said the API could add to the waitlist and never read it. It can
  now read it, through `riskbound_operator_waitlist()`, for a caller holding
  the operator key. A direct `select` on the table is still refused.
- The operator key is one shared secret with no per-person record. When more
  than one person operates the service, it should become per-person sign-in.
  ADR 0036 does this for people: they sign in to the console with a
  passkey, and the key stays on the console's server.
- The API does not send email. Whatever calls `POST /v1/operator/invites`
  sends the link. For riskbound.ai that is the website's operator page.
- The admin key is shown to the invited person once, in their browser, over
  TLS. It no longer passes through the operator.
