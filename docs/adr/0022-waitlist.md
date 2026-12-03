# 0022: An early-access waitlist endpoint, off by default

Date: 2026-12-03. Status: accepted.

## Context

The website's "Get early access" button opened an email. We want a form
that keeps signups in our own database, so no third party holds the list.
The website has no database; the API does.

A waitlist is not tenant data. Every other table belongs to a tenant and is
covered by row-level security (ADR 0015). The endpoint also has no key,
which no other write endpoint allows.

## Decision

- `POST /v1/waitlist` takes `{ email, company, source? }` without a key and
  answers `202 { ok: true }`. A second signup with the same address (any
  case) changes nothing and gets the same answer, so the endpoint does not
  reveal who is on the list.
- It exists only when `WAITLIST=on`. The default is off, so a self-hosted
  install has no open endpoint. Off answers 404.
- Signups go to `site.waitlist_signups`, in its own schema. `riskbound_app`
  has no rights on the schema or the table. It can only call
  `riskbound_join_waitlist`, a SECURITY DEFINER function that inserts one
  row. The API can add to the list and cannot read it.
- At most 300 signups an hour for the whole server, counted in memory. Past
  that the endpoint answers 429. Production is one instance (ADR 0008).
- The list is read with `scripts/list-waitlist.ts`, as the owner of the
  tables, on the server. There is no API to read it.

## Consequences

- The website posts to this endpoint from its own server route, not from
  the browser, so the API needs no cross-origin rules.
- The cap is per process. With more than one instance it should move to
  Redis, like the other limits.
- The list holds personal data (work email, company). It is in the same
  backups as the rest of the database. Delete a row on request with SQL as
  the owner.
