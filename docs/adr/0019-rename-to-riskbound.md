# ADR 0019: Rename the product to Riskbound

Date: 2026-12-02. Status: accepted.

## Context

The product was called Riskbase until its first public release. A trademark
check before the release found that RISKBASE is a registered EU trade mark
in classes 9 and 42 (software and software services), owned by another
company. Shipping open-source software under that name would invite a
dispute we would lose.

RISKBOUND came back clear at EUIPO and USPTO, and `riskbound.ai` was free.
So the product is now Riskbound.

## Decision

Rename everything, in one change, before any data needed keeping. Nothing
was public yet, and the one deployed environment, a staging server, was
rebuilt from scratch with a fresh database. So there are no aliases, no
compatibility shims and no legacy names. The old name is gone from the tree
except in this ADR.

What changed:

- The name in prose and UI: docs, READMEs, ADRs, the dashboard, CLI
  output, error messages, comments. The dashboard logo is a stand-in
  wordmark until a designed one exists.
- The domain: `riskbound.ai`, with `security@`, `conduct@` and `oss@` there.
- Packages: `@riskbound/sdk`, `@riskbound/gateway`, the Python package
  `riskbound` (distribution and import name), the npm CLI `riskbound`
  (command `riskbound`, home folder `~/.riskbound`), `riskbound-api` for
  the backend.
- Environment variables: the prefix `RISKBOUND_` (`RISKBOUND_EE`,
  `RISKBOUND_MODE`, `RISKBOUND_API_KEY`, `RISKBOUND_API_URL` and the rest).
- The wire: the header `x-riskbound-client`. The SDKs, gateway, dashboard
  and API changed together.
- The gateway config block, now `"riskbound": { "baseUrl": ... }`.
- Images: `riskbound-api`, `riskbound-gateway`, `riskbound-dashboard`,
  still named after the repository owner on GHCR. The CLI and `install.sh`
  default to `riskboundhq`, the organisation that will publish them.
- Formats and names inside the product: `riskbound-evidence-v1`,
  `riskbound-evidence-seal-v1`, `riskbound-standards-pack-v1`,
  `riskbound-insurer-pack`, the OpenTelemetry spans and attributes, the
  Slack action ids, download file names.
- The database: the role `riskbound_app` and the functions
  `riskbound_tenant_id`, `riskbound_secure_tenant_table` and the other
  `riskbound_*` lookups. These were changed inside the existing migrations,
  which breaks the rule that an applied migration is never edited. It was
  safe once, because no database that had applied them was kept. From here
  on the rule holds again.
- The server layout: `/opt/riskbound-<env>`, the compose projects
  `riskbound-<env>`, the Postgres owner and database `riskbound`, and the
  dump folder `/var/backups/riskbound`.
- The local development stack and the CLI's self-host stack.
- The export's commit author, "Riskbound Authors".

The API key prefix `rb_` stays. It fits the new name.

## Consequences

- One product name everywhere, with nothing to retire later.
- A database made before this change does not match the migrations any
  more: its role and functions have the old names, and Drizzle will not
  run the edited migrations again. Make it again from empty. For local
  development: `docker compose down -v`, `docker compose up -d`, then
  migrate and seed.
- An evidence export made before the rename says `riskbase-evidence-v1`,
  which `scripts/verify-evidence.ts` no longer accepts. Export again.
- A gateway config or `GATEWAY_ENV` from before the rename must use the
  `riskbound` block and `RISKBOUND_API_KEY`. The gateway refuses to start
  without the `riskbound` block.
