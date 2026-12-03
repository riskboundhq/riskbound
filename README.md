# riskbound

The Riskbound platform in one repo.

| Folder | What it is |
|---|---|
| `src/`, `test/`, `drizzle/` | The control plane API: policy checks, approvals, limits, decision log |
| `sdk/` | The TypeScript SDK: `guard()` around a sensitive action. Its own package |
| `sdk-python/` | The Python SDK: the same `guard()`, sync and asyncio. Its own package |
| `gateway/` | The MCP gateway: wraps a real MCP tool server and checks every tool call. Its own package |
| `dashboard/` | The admin dashboard: approvals, decision log, agents, kill switch. Its own Next.js app |
| `cli/` | The `riskbound` command: installs and runs Riskbound on your own machine. Its own package |
| `e2e/` | End-to-end tests against the deploy compose stack: API, SDK, gateway and dashboard. `cd e2e && npm run e2e`. Its own package |
| `docs/` | Architecture, first use case, threat model and decision records |
| `docs-site/` | The public documentation site, built from the Markdown in this repo. Its own Next.js app, static export. See `docs-site/README.md` |
| `policies/` | Ready-made Cedar policy templates for common sensitive actions, each with tests |
| `examples/` | Small runnable agents with Riskbound around a refund: SDKs, MCP gateway, OpenAI Agents, LangGraph |
| `ee/` | Enterprise features: SSO for the dashboard, KMS signing, sealing to S3 Object Lock, Insure. Commercial licence, not Apache. Off unless the server has a valid licence in `RISKBOUND_LICENSE` |

## Editions

Everything outside `ee/` is the **Community** edition, Apache 2.0, and is
a complete product: Cedar decisions, approvals, limits, the signed evidence
log with a local key, Watch, standards packs, the gateway, the SDKs, the
dashboard, the CLI and Postgres row-level security.

`ee/` holds the **Enterprise** features, under the commercial licence in
`ee/LICENSE`: single sign-on for the dashboard, signing evidence with AWS
KMS, sealing evidence to S3 Object Lock, and Insure. They are in this repo
but load only with a valid Enterprise licence in `RISKBOUND_LICENSE`
(`docs/adr/0020`).
Community builds and runs with `ee/` deleted. On a Community server their
routes answer `402` and their settings stop the server at boot, so nothing
runs half on. See `EDITIONS.md` and `docs/adr/0018`.

An agent asks before it acts and gets one of four answers: allow, ask a human,
dry run or block. Every answer is written to an append-only, hash-chained log.

NestJS, TypeScript, Drizzle on PostgreSQL, Cedar for policy, Redis for rate
limits, Vitest. The marketing site lives in its own repo.

New here? Read `docs/architecture.md`, then `docs/use-case-refunds.md`.
Connecting a design partner's first agent? Start with the onboarding guide
in `docs/guide/`.

## Self-host in five minutes

Needs Docker with Compose v2. Nothing else: the installer brings the
`riskbound` command, and everything runs in containers bound to 127.0.0.1.

```bash
curl -fsSL https://riskbound.ai/install.sh | sh
```

```bash
riskbound init
```

```bash
riskbound up
```

`up` prints the dashboard URL and the first admin key, and saves the key to
`~/.riskbound/credentials`. Then make a key for your agent and try a policy:

```bash
riskbound keys create --agent support-bot
```

```bash
riskbound policy test refunds.cedar --tool refund --params '{"amount_minor": 4000}'
```

`riskbound.ai` is a placeholder until the domain is bought; `sh install.sh`
from a checkout does the same. The installer takes `--dry-run`. Without the
installer, `npx riskbound init` works once the package is on npm. More in
`cli/README.md`. The stack is `deploy/local/docker-compose.yml`; releases are
made by `.github/workflows/release.yml` on a version tag.

## Run it

```bash
cp .env.example .env
echo "RISKBOUND_MODE=self_host" >> .env   # one organisation, set up on first start
docker compose up -d postgres redis
npm install
npm run db:migrate:dev
node scripts/evidence-keygen.ts >> .env   # optional: sign the evidence log locally
npm run start:dev        # http://localhost:8200
```

In self-host mode the first start, on an empty database, makes one tenant
and one admin key, and prints the key once in a framed block in the logs.
Later starts make nothing (ADR 0017). Then either open the dashboard
(`dashboard/`), whose first-run page at `/setup` walks you through the rest,
or do it with the API:

```bash
export RISKBOUND_URL=http://localhost:8200
export RISKBOUND_ADMIN_KEY=rb_admin_...   # from the logs

# An agent key for your agent's code. Shown once; only its hash is kept.
curl -s -X POST "$RISKBOUND_URL/v1/keys" \
  -H "Authorization: Bearer $RISKBOUND_ADMIN_KEY" -H "Content-Type: application/json" \
  -d '{"name": "support-bot", "role": "agent"}'
```

Then register the agent and make a policy live, as in
[the SDK quickstart](docs/guide/03-quickstart-sdk.md).

`npm run db:seed:dev` still makes a ready-made local tenant with an agent,
a live refund policy and keys, for working on the code. It refuses to run in
production.

Local ports are 5440 (Postgres), 6390 (Redis) and 8200 (API), chosen so this
can run next to other local Postgres and Redis servers.

## Policies and examples

After the stack is running, two places get you to a guarded agent fast:

- [`policies/`](policies/): Cedar templates for refunds, payments, customer
  data export, deleting or bulk-changing records, external email, access
  changes, cloud spend, running code and coding agents. Each has a README with the params it
  expects and how to tune it, and a `cases.json` that CI runs through the
  policy engine.
- [`examples/`](examples/): small agents around a fake payments API, using
  the TypeScript SDK, the Python SDK, the MCP gateway, the OpenAI Agents SDK
  and LangGraph. The framework examples have a scripted mode that needs no
  model key.
- [`docs/coding-agents.md`](docs/coding-agents.md): put Claude Code behind
  Riskbound with one command, `riskbound hook install claude-code`. Its shell
  commands, file reads and edits and web requests are then checked before
  they run.

## Check it

```bash
npm run lint
npm run typecheck
npm test                 # in-process Postgres, no Docker needed
# Concurrency tests need a real Postgres; they are skipped without this:
TEST_DATABASE_URL=postgres://riskbound:riskbound@localhost:5440/riskbound_test npm test
npm run build
```

## Tenants on a multi-tenant server

Without `RISKBOUND_MODE=self_host`, the API makes no tenant. To create a
tenant and its first admin key, production included, run the command built
into the API image. It needs only `DATABASE_URL`:

```bash
node cli/scripts/create-tenant.js "Acme"   # inside the API container
```

It prints the admin key once; only its hash is stored. It refuses a name
that already exists (ignoring case, exit code 3), so a second run creates
nothing. `--name "Acme"` works too. From a checkout: `npx ts-node scripts/create-tenant.ts "Acme"`.
With the admin key, make agent keys with `POST /v1/keys` or on the
dashboard's Keys page.

## API

Every route except the health checks and `GET /v1/edition` needs
`Authorization: Bearer <key>`. With Enterprise SSO, a person signed in to
the dashboard sends a session token (`rb_user_...`) instead, which works
like an admin key and names the person in every record (ADR 0016).

Routes marked **(Enterprise)** answer `402` with code `enterprise_feature`
on a Community server.
An `agent` key can ask for decisions. An `admin` key can do everything. A
`gateway` key is for a Riskbound gateway and acts only for its agents (ADR 0012).

| Method and path | Key | What it does |
|---|---|---|
| `POST /v1/decisions` | agent, admin | Ask before acting |
| `GET /v1/decisions` | admin | The decision log, newest first. `limit`, `before`, `outcome` |
| `GET /v1/decisions/:id` | agent, admin | Current state; the SDK polls this during an approval |
| `POST /v1/decisions/:id/result` | agent, admin | Report that the action ran or failed |
| `GET /v1/approvals` | admin | Approvals waiting for a person |
| `POST /v1/approvals/:id/resolve` | admin | Approve or reject |
| `GET /v1/tenant` | admin | Tenant name and kill switch state |
| `POST /v1/agents` | admin | Register an agent with its limits |
| `GET /v1/agents` | admin | List agents |
| `POST /v1/agents/:key/status` | admin | Pause, resume or kill one agent |
| `POST /v1/kill-switch` | admin | Stop or release every agent |
| `POST /v1/policies` | admin | Store a new policy version (not live yet) |
| `GET /v1/policies` | admin | List versions |
| `GET /v1/policies/:version` | admin | One version with its text |
| `POST /v1/policies/simulate` | admin | What a draft and the live policy would decide for one request. Records nothing |
| `POST /v1/policies/:version/activate` | admin | Make a version live |
| `GET /v1/events/verify` | admin | Recompute the evidence chain, check every signature against its key and the period that key was in use, and compare the log with its seals. Reports unsigned events from before signing and events not sealed yet |
| `GET /v1/events/export` | admin | The tenant's evidence log as JSON lines, with every key id, public key and key period its events need, and every seal. Check it with `scripts/verify-evidence.ts`, passing seal objects from the bucket with `--seal` |
| `POST /v1/events/seal` | admin | **(Enterprise)** Seal the tenant's unsealed events to the evidence bucket now, instead of waiting for the schedule. 503 if the store refuses; the schedule retries |
| `GET /v1/events/seals` | admin | Every seal of the tenant's log, and how sealing is going: last attempt, failures in a row, last error. `enabled: false` when nothing is sealed, which is always so in Community |
| `GET /v1/events/keys` | admin | The keys that signed the tenant's events: period in use, current or retired, events signed, public key |
| `GET /v1/watch/inventory` | admin | Every agent seen, its tools, outcome counts, amounts, and how requests arrived. `window_days` optional |
| `GET /v1/watch/agents/:key/score` | admin | The agent's risk score in five parts, each with inputs and reasons. `window_days`, default 30. No overall score until every part has enough data (ADR 0010) |
| `POST /v1/watch/scores` | admin | Score every agent and save the scores with their inputs |
| `GET /v1/watch/agents/:key/scores` | admin | Saved scores, newest first |
| `GET /v1/watch/failures` | admin | Failures grouped by kind, cause and tool. `window_days`, `agent` |
| `GET /v1/slack` | admin | Whether Slack buttons are on, the workspace, channel and approvers |
| `POST /v1/slack/settings` | admin | Link a Slack workspace and channel. Recorded as an event |
| `POST /v1/slack/approvers` | admin | Let a Slack user approve, under a name. Recorded as an event |
| `POST /v1/slack/approvers/:slackUserId/remove` | admin | Remove a Slack approver. Recorded as an event |
| `POST /v1/slack/interactions` | Slack signature | Approve and Deny presses from Slack (ADR 0011) |
| `GET /v1/sso` | admin | **(Enterprise)** The tenant's SSO settings, and whether the named client secret is on the server. Never the secret |
| `PUT /v1/sso/settings` | admin | **(Enterprise)** Set the sign-in name, OIDC issuer, client id, secret name, allowed domains and whether SSO is required. Recorded as an event (ADR 0016) |
| `POST /v1/sso/sign-in/start` | none | **(Enterprise)** Dashboard sign-in step one: the provider's authorization URL |
| `POST /v1/sso/sign-in/finish` | none | **(Enterprise)** Dashboard sign-in step two: trades the code, checks the ID token, opens a session |
| `POST /v1/sso/sign-out` | SSO session | **(Enterprise)** Ends the caller's SSO session |
| `POST /v1/keys` | admin | Make an `agent` (default) or `admin` key. The answer holds the key, once. Recorded as an event. When the tenant requires SSO (Enterprise), only a signed-in person may (ADR 0017) |
| `GET /v1/keys` | admin | Every key: name, role, prefix, created, last used, revoked, and a gateway key's agents. Never the key |
| `POST /v1/keys/:id/revoke` | admin | Revoke any key but the one calling. Refused at once from then on. Recorded as an event |
| `POST /v1/gateway-keys` | admin | Make a gateway key bound to registered agents. The answer holds the key, once (ADR 0012) |
| `GET /v1/gateway-keys` | admin | Gateway keys with their agents |
| `POST /v1/gateway-keys/:id/revoke` | admin | Revoke a gateway key |
| `GET /v1/setup` | none | `{"mode":"multi_tenant"}`, or in self-host mode whether the tenant, an agent key and a live policy exist. The dashboard's first-run page reads it |
| `GET /v1/auth/key` | agent, admin | Confirm the key is live. Returns its tenant id and role, nothing else. A revoked key gets 401. The gateway calls this |
| `GET /v1/edition` | none | `community` or `enterprise`, and the Enterprise features this server runs |
| `GET /v1/insure/exposure`, `/price`, `/pack` | admin | **(Enterprise)** Exposure, an indicative price and the signed insurer pack (ADR 0014) |
| `GET /health`, `GET /ready` | none | Liveness and readiness |

## Where things are

```
src/config/      environment parsing; a bad value stops the boot
src/db/          schema, connection, migration runner
src/common/      errors, clock, hashing, validation pipe, error filter
src/edition/     the edition gate and the loader for ee/ (ADR 0018)
src/modules/
  policy/        Cedar engine (pure functions) and policy versions
  decisions/     the pipeline and the event log
  approvals/     approval lifecycle and the notifier port
  agents/        registry, pause, kill, tenant kill switch
  limits/        rate limiter port and daily spend
  auth/          API keys and the guard
  evidence/      signing, verify and export, and the sealing port
  watch/         inventory, risk score, failure groups
  slack/         Slack approval buttons
  health/
drizzle/         generated SQL migrations, Community and Enterprise, one journal
test/            one spec per behaviour area
ee/              Enterprise, commercial licence (ee/LICENSE)
  src/           sso/, evidence/ (KMS signer), sealing/, insure/, db/ (their tables)
  test/          their tests, run with the rest by npm test
  dashboard/     SSO and Insure pages, copied into dashboard/ at build time
sdk/             the TypeScript SDK (separate package)
sdk-python/      the Python SDK (separate package)
gateway/         the MCP gateway (separate package)
dashboard/       the admin dashboard (separate Next.js app)
docs/            design notes and decision records
```

Design notes are in `docs/`. Start with `architecture.md`.

The gateway has its own README in `gateway/`, with a runnable example.

The dashboard has its own README in `dashboard/`. With the backend running:

```bash
cd dashboard
cp .env.example .env.local   # then set DASHBOARD_SESSION_SECRET
npm install
npm run dev                  # http://localhost:3210, sign in with an admin key
```

The SDK has its own README in `sdk/`. It is built and tested separately:

```bash
cd sdk && npm install && npm test
```

The Python SDK has its own README in `sdk-python/`:

```bash
cd sdk-python && uv venv .venv && uv pip install -e '.[dev]' && .venv/bin/pytest
```

## Changing the schema

Edit `src/db/schema/index.ts`, then `npm run db:generate`. Commit the generated
SQL. A migration must not break the code that is already running: add in one
release, remove in a later one.
