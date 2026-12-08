# Riskbound platform: project notes

This repo holds the backend (top level), the SDK (`sdk/`, its own package),
the Python SDK (`sdk-python/`, its own package),
the MCP gateway (`gateway/`, its own package), the admin dashboard
(`dashboard/`, its own Next.js app), the demo (`demo/`), the server
deployment (`deploy/`: Docker Compose on one server; see
`docs/deployment.md` and ADR 0008) and the design docs (`docs/`). Read `docs/architecture.md` and the ADRs in
`docs/adr` before changing structure. The SDK, gateway and dashboard have
their own notes in `sdk/`, `gateway/` and `dashboard/`.

## Rules that hold everywhere

- **Fail closed.** If a step cannot reach a clear allow, the outcome is
  `block`. Never add a path that lets an action through on an error.
- **Core logic has no framework code.** Services in `src/modules/*/` are plain
  classes with constructor dependencies. Only controllers, the guard and
  `app.module.ts` use Nest decorators. Wire new services with a factory in
  `app.module.ts`.
- **Every table has `tenant_id` and every query filters on it.** The tenant
  comes from the API key, never from a request body. Postgres enforces it
  with row-level security (ADR 0015): the API runs as `riskbound_app`, and
  each query sees only the tenant in scope (`src/db/tenant-scope.ts`). Work
  outside a request uses `runWithTenant`. A new tenant table must call
  `riskbound_secure_tenant_table` in its migration. One exception:
  `signing_keys` holds the server's public signing keys, which belong to no
  tenant (ADR 0007 addendum). Reads from it look up only the key ids a
  tenant's own events name.
- **The `events` table is append-only.** No updates, no deletes, no exceptions.
  A correction is a new event. Write events with `EventLog.append` inside the
  same transaction as the change they describe.
- **Policies are never edited in place.** A change is a new version.
- **Amounts are whole numbers in minor units.** Cedar has no floats.
- **External systems sit behind a port** (`RateLimiter`, `ApprovalNotifier`)
  with an in-memory or log implementation for tests.

## The name

The product is Riskbound. It was renamed from its earlier name before the
first public release (ADR 0019). Use Riskbound, `riskbound` and
`RISKBOUND_` everywhere.

## Tests

- Tests build services directly and run against an in-process Postgres with
  the real migrations (`test/helpers.ts`). Do not mock the database.
  Services get `appDb`, which runs as `riskbound_app` under row-level
  security; `db` is the owner, for looking at or tampering with rows.
- The in-process Postgres runs one query at a time, so it cannot show lock
  problems. `test/concurrency.pg.spec.ts` runs against a real Postgres when
  `TEST_DATABASE_URL` is set (CI sets it). Run it after any change to locking.
- Row locks that change only non-key columns use `FOR NO KEY UPDATE`, not
  `FOR UPDATE`. A full update lock clashes with the key-share lock that
  inserting a referencing row takes, and that deadlocked concurrent decisions.
- `test/decisions.spec.ts` mirrors the table in `docs/use-case-refunds.md`.
  A change to one needs the matching change to the other.
- Run `npm run lint && npm run typecheck && npm test && npm run build` before
  calling work done, here and in `sdk/` if the SDK or the wire contract changed.
  A wire contract change also needs `sdk-python/` (see its CLAUDE.md).

## Reviews and release notes

`REVIEW.md` says what a review must not miss here. Read it before reviewing
a change, and check your own change against it. A change a user would
notice needs a note in `.changes/` (see `.changes/README.md`); they become
`CHANGELOG.md` at release time, with `node scripts/changes.mjs release
<version>` just before the tag. `rules/riskbound.md` is for other people's
coding agents: keep it in step with `sdk/README.md`, `sdk-python/README.md`
and `policies/README.md`.

## Writing style

Plain, short sentences in comments and docs. No em-dash characters.

## Not built yet

KMS signing in production (the Enterprise signer exists, the server uses a
local key), S3 Object Lock in production, per-feature Enterprise licences (the gate is a signed licence in `RISKBOUND_LICENSE`, ADR 0020; `RISKBOUND_EE=1` only outside production). See the phase table in `docs/architecture.md`.

## Open source

The repo is Apache 2.0, except `ee/`, which is commercial (`EDITIONS.md`,
ADR 0018). Code outside `ee/` never imports from `ee/`. SSO, the KMS signer,
sealing and Insure are in `ee/`, behind Community ports that fail closed
(`ee/README.md`). Community must build, test and run with `ee/` deleted:
CI's `community` job checks it. The build output is `dist/src/main.js`. Every commit is signed off
(`git commit -s`, see `CONTRIBUTING.md`).

Nothing about a real deployment goes in a tracked file: no account ids,
IPs, host names, profiles, people or customers. Those live in the untracked
`ops/` folder and `CLAUDE.local.md`, both in `.gitignore`. Before a public
export, follow `docs/oss/publish-checklist.md` and run
`scripts/export-public.sh`.
