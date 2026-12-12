<p align="center">
  <a href="https://riskbound.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.png">
      <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.png">
      <img src="docs/assets/logo-light.png" alt="Riskbound" width="420">
    </picture>
  </a>
</p>

<p align="center">
  <strong>Governance for AI agents that act.</strong><br>
  A policy check before each sensitive action, approvals, limits and a signed record of every decision.<br>
  Then proof that the setup holds: an attack test, a certificate, and one signed file when something goes wrong.
</p>

<p align="center">
  <a href="LICENSE"><img alt="Licence: Apache 2.0" src="https://img.shields.io/badge/licence-Apache%202.0-blue"></a>
  <a href="https://github.com/riskboundhq/riskbound/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/riskboundhq/riskbound/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/riskboundhq/riskbound/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/riskboundhq/riskbound"></a>
  <a href="https://www.npmjs.com/package/@riskbound/sdk"><img alt="@riskbound/sdk on npm" src="https://img.shields.io/npm/v/%40riskbound%2Fsdk?label=%40riskbound%2Fsdk"></a>
</p>

<p align="center">
  <a href="https://riskbound.ai">Website</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="policies/">Policy templates</a> ·
  <a href="examples/">Examples</a>
</p>

<p align="center">
  <img src="docs/assets/banner.jpg" alt="A watchtower, a castle gate and a lighthouse in one block-built night landscape" width="100%">
</p>

## What Riskbound does

AI agents no longer only suggest. They issue refunds, send payments, change
records, run commands and call other agents. Riskbound sits in the path of
those actions. An agent asks before it acts and gets one of four answers:

| Answer | What happens |
|---|---|
| **Allow** | The action is routine and goes ahead |
| **Ask a human** | The action waits until a person approves or rejects it |
| **Dry run** | The action is simulated, so the result can be reviewed with no effect |
| **Block** | The action is not permitted and does not run |

Every answer is written to an append-only, hash-chained, signed log, so
someone outside your team can check what happened.

Riskbound also tells a person when something needs a look: an agent
blocked again and again, a secret in an action, an action far from the
agent's normal. An alert is raised once, goes to Slack or a webhook, and
stays open until someone resolves it ([ADR 0030](docs/adr/0030-alerts.md)).

```mermaid
flowchart LR
    A["AI agent"] -->|"asks before acting"| B{"Riskbound<br/>policy · approvals · limits"}
    B -->|allow| C["Action runs"]
    B -->|ask a human| D["A person approves<br/>or rejects"]
    B -->|dry run| E["Simulated result"]
    B -->|block| F["Action does not run"]
    D -->|approved| C
    B -.->|"every decision"| G[("Signed evidence log")]
```

### What a policy can read

A rule decides on more than the tool and the amount:

- **What the text carries.** Riskbound reads each action, and what a tool
  sends back, for secrets, personal data and wording meant to take over a
  model. It only reports; a rule decides
  ([ADR 0027](docs/adr/0027-content-screening.md),
  [0037](docs/adr/0037-screening-what-tools-return.md)).
- **Who the action reaches.** Each decision is marked by what it exposes
  outside your organisation: a customer, the public, money or data
  ([ADR 0047](docs/adr/0047-what-a-decision-exposes.md)). Where nobody
  said, it is guessed from the tool's name and marked as a guess.
- **What it says in your name.** A promise, an admission of fault or abuse
  in what an agent is about to send
  ([ADR 0048](docs/adr/0048-wording-that-commits-the-organisation.md)).
  A short list of English phrases, so it misses rewording.
- **The run it belongs to.** A budget of actions, spend or minutes for one
  run, and a Stop that ends one run and not the agent
  ([ADR 0033](docs/adr/0033-run-controls.md)).

### Prove it, and deal with what goes wrong

- **Attack test.** Tries a fixed list of known attacks against your live
  policy and setup, changes nothing, and gives a signed report you can
  publish ([ADR 0039](docs/adr/0039-attack-test-and-scan.md)). It is a
  fixed list, not a proof. First-run setup passes it.
- **Riskbound Certified.** A published standard, `RB-1`, of eight criteria
  read from your own setup. When all hold, a person is issued a signed
  certificate with a public page and a badge. It lapses by itself when a
  criterion stops holding
  ([ADR 0049](docs/adr/0049-riskbound-certified.md)). It is Riskbound's own
  standard about a setup. It says nothing about any law.
- **Incidents.** When an action goes wrong, the decisions involved, the
  losses, what it cost to deal with and your notes are kept together and
  exported as one signed file
  ([ADR 0050](docs/adr/0050-incidents.md)). An incident is your own
  account: nobody checks the losses or the costs.
- **Passports and requirements.** A signed statement of how one of your
  agents is run, for another organisation's gateway to check, and a list of
  rules you ask of an outside agent
  ([ADR 0041](docs/adr/0041-agent-passports.md),
  [0045](docs/adr/0045-requirements-a-public-list-and-tools-for-frameworks.md)).

An agent reaches Riskbound in one of three ways, with one policy behind all
of them:

- **SDK**: `guard()` around a sensitive action, in TypeScript or Python.
- **MCP gateway**: wraps a real MCP tool server and checks every tool call,
  with no change to the agent's code.
- **Coding-agent hook**: puts Claude Code's shell commands, file reads and
  edits and web requests behind the same check
  ([docs/coding-agents.md](docs/coding-agents.md)).

## The dashboard

Four groups, in the order an organisation moves through them: **Today**
(overview, approvals, alerts, incidents), **Govern** (decisions, runs,
agents, policies, exposure, keys, people), **Prove** (risk, failures,
evidence, standards, the attack test, certification, passports) and
**Cover** (losses, and Insure in Enterprise).

A person signs in with an email address and a password or a passkey, as a
viewer, an approver or an admin
([ADR 0040](docs/adr/0040-people-sign-in-with-passkeys.md),
[0046](docs/adr/0046-a-password-beside-a-passkey.md)). An admin key still
signs in unless the organisation turns that off. The screenshots show demo
data.

<p align="center">
  <img src="docs/assets/dashboard-overview.webp" alt="The dashboard overview: the four steps from connect to cover, the kill switch, approvals waiting, the last 24 hours and the evidence chain" width="100%">
</p>

| Approvals | Risk score per agent |
|---|---|
| <img src="docs/assets/dashboard-approvals.webp" alt="Two refunds waiting for a person, with the rule that held each one"> | <img src="docs/assets/dashboard-risk.webp" alt="An agent's risk score in parts: reach, autonomy, robustness and controls, each with its reasons"> |

## Quickstart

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
`~/.riskbound/credentials`. Then see it decide:

```bash
riskbound quickstart
```

`quickstart` makes a starter refund policy live, registers a sample agent
with a key, and checks three refunds as that agent. They are real checks, in
the decision log and the evidence:

```
     $40.00    allowed             refund-small
     $480.00   waits for a person  refund-needs-approval
     $900.00   blocked             refund-hard-cap
```

The second one is waiting in the dashboard at `http://localhost:3210/approvals`.
`quickstart` ends by printing the two lines your own agent needs:

```bash
export RISKBOUND_URL=http://localhost:8200
export RISKBOUND_API_KEY=rb_agent_...
```

`sh install.sh` from a checkout does the same. The installer takes `--dry-run`. Without the
installer, `npx riskbound init` does the same from npm. More in
`cli/README.md`. The stack is `deploy/local/docker-compose.yml`; releases are
made by `.github/workflows/release.yml` on a version tag.

### Guard an action

```ts
import { createRiskbound, RiskboundBlockedError } from "@riskbound/sdk";

const riskbound = createRiskbound({
  apiKey: process.env.RISKBOUND_API_KEY!,
  baseUrl: process.env.RISKBOUND_URL ?? "http://localhost:8200",
});

// Your real action. Here it only says what it would do.
const payRefund = async (order: string, cents: number) => `refunded ${cents} on ${order}`;

const refund = riskbound.guard("refund", { agent: "support-bot" });

try {
  const result = await refund(
    { order_id: "ord_2291", amount_minor: 4000, currency: "USD" },
    () => payRefund("ord_2291", 4000),
  );
  // result.outcome is "allow" or "ask_human"; result.value is what the action returned.
  console.log(result.outcome, result.value);
} catch (err) {
  if (err instanceof RiskboundBlockedError) {
    // err.reasons says why: a policy id, "spend_cap", "kill_switch", ...
  }
}
```

More in [`sdk/README.md`](sdk/README.md) and
[`sdk-python/README.md`](sdk-python/README.md).

## Policies and examples

After the stack is running, two places get you to a guarded agent fast:

- [`policies/`](policies/): Cedar templates for refunds, payments, customer
  data export, deleting or bulk-changing records, external email, access
  changes, cloud spend, running code, coding agents and anything a person
  outside will read. `screening` holds four rules that name no tool and
  stop a secret or injected wording; add it to any of the others. Each has
  a README with the params it expects and how to tune it, and a
  `cases.json` that CI runs through the policy engine.
- [`examples/`](examples/): small agents around a fake payments API, using
  the TypeScript SDK, the Python SDK, the MCP gateway, the OpenAI Agents SDK
  and LangGraph. The framework examples have a scripted mode that needs no
  model key.
- [`docs/coding-agents.md`](docs/coding-agents.md): put Claude Code behind
  Riskbound with one command, `riskbound hook install claude-code`. Its shell
  commands, file reads and edits and web requests are then checked before
  they run.
- [`rules/`](rules/): one file of rules to give Claude Code, Cursor or
  another coding assistant, so it writes guards and Cedar policies for
  Riskbound correctly.

## What is in this repo

| Folder | What it is |
|---|---|
| `src/`, `test/`, `drizzle/` | The control plane API: policy checks, approvals, limits, the signed record, Watch, the attack test, certification and incidents |
| `sdk/` | The TypeScript SDK: `guard()` around a sensitive action. Its own package |
| `sdk-python/` | The Python SDK: the same `guard()`, sync and asyncio. Its own package |
| `gateway/` | The MCP gateway: wraps a real MCP tool server and checks every tool call. Its own package |
| `dashboard/` | The dashboard: approvals, alerts, incidents, the decision log, agents, policies, evidence, the attack test and certification. Its own Next.js app |
| `cli/` | The `riskbound` command: installs and runs Riskbound on your own machine. Its own package |
| `e2e/` | End-to-end tests against the deploy compose stack: API, SDK, gateway and dashboard. `cd e2e && npm run e2e`. Its own package |
| `docs/` | Architecture, first use case, threat model and decision records |
| `docs-site/` | The public documentation site, built from the Markdown in this repo. Its own Next.js app, static export. See `docs-site/README.md` |
| `policies/` | Ready-made Cedar policy templates for common sensitive actions, each with tests |
| `rules/` | Rules for AI coding assistants that write code against Riskbound |
| `examples/` | Small runnable agents with Riskbound around a refund: SDKs, MCP gateway, OpenAI Agents, LangGraph |
| `ee/` | Enterprise features: SSO for the dashboard, KMS signing, sealing to S3 Object Lock, Insure, cover and claims. Commercial licence, not Apache. Off unless the server has a valid licence in `RISKBOUND_LICENSE` |

NestJS, TypeScript, Drizzle on PostgreSQL, Cedar for policy, Redis for rate
limits, Vitest. The marketing site lives in its own repo.

New here? Read [`docs/architecture.md`](docs/architecture.md), then
[`docs/use-case-refunds.md`](docs/use-case-refunds.md). Connecting a design
partner's first agent? Start with the onboarding guide in
[`docs/guide/`](docs/guide/).

## Editions

Everything outside `ee/` is the **Community** edition, Apache 2.0, and is
a complete product: Cedar decisions, approvals, limits, screening, run
controls, the signed evidence log with a local key, Watch, alerts, traces,
standards packs, the attack test, Riskbound Certified, incidents,
passports, sign-in for people with a password or a passkey, the gateway,
the SDKs, the dashboard, the CLI and Postgres row-level security.

`ee/` holds the **Enterprise** features, under the commercial licence in
`ee/LICENSE`: single sign-on for the dashboard, signing evidence with AWS
KMS, sealing evidence to S3 Object Lock, Insure, and cover and claims. They
are in this repo
but load only with a valid Enterprise licence in `RISKBOUND_LICENSE`
(`docs/adr/0020`).
Community builds and runs with `ee/` deleted. On a Community server their
routes answer `402` and their settings stop the server at boot, so nothing
runs half on. See `EDITIONS.md` and `docs/adr/0018`.

Two things are built for whoever runs Riskbound as a hosted service, and
are off unless that operator sets them up:

- **Billing through Stripe** ([ADR 0051](docs/adr/0051-billing.md)). Checks
  past a monthly allowance are billed, not refused. It has not been run
  against Stripe yet.
- **A cover programme** ([ADR 0052](docs/adr/0052-cover-programme.md)). A
  certified organisation joins a named provider's terms and puts a claim in
  from an incident. Riskbound software gives no cover, decides no claim and
  moves no money.

## Develop

### Run it from a checkout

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

Add `"agents": ["support-bot"]` once the agent is registered, and the key
works for that agent and no other (ADR 0034).

Then register the agent and make a policy live, as in
[the SDK quickstart](docs/guide/03-quickstart-sdk.md).

`npm run db:seed:dev` still makes a ready-made local tenant with an agent,
a live refund policy and keys, for working on the code. It refuses to run in
production.

Local ports are 5440 (Postgres), 6390 (Redis) and 8200 (API), chosen so this
can run next to other local Postgres and Redis servers.

### Check it

```bash
npm run lint
npm run typecheck
npm test                 # in-process Postgres, no Docker needed
# Concurrency tests need a real Postgres; they are skipped without this:
TEST_DATABASE_URL=postgres://riskbound:riskbound@localhost:5440/riskbound_test npm test
npm run build
```

### Tenants on a multi-tenant server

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

### Changing the schema

Edit `src/db/schema/index.ts`, then `npm run db:generate`. Commit the generated
SQL. A migration must not break the code that is already running: add in one
release, remove in a later one.

## API

<details>
<summary>The routes, the key each needs and what it does</summary>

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
| `POST /v1/policies/replay` | admin | What a draft, or a stored version, would have decided for the actions of the last days, next to what was decided then. Records nothing (ADR 0031) |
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
| `POST /v1/keys` | admin | Make an `agent` (default) or `admin` key. `agents` binds an agent key to the registered agents it may act for (ADR 0034); without it the key may name any agent. The answer holds the key, once. Recorded as an event. When the tenant requires SSO (Enterprise), only a signed-in person may (ADR 0017) |
| `GET /v1/keys` | admin | Every key: name, role, prefix, created, last used, revoked, and the agents it is bound to. Never the key |
| `GET /v1/keys/binding-rule` | admin | Whether the organisation only accepts agent keys bound to an agent, and how many live agent keys are not |
| `PUT /v1/keys/binding-rule` | admin | `{ "bound_only": true }` refuses every agent key bound to no agent, at once, and any new one. Recorded as an event |
| `POST /v1/keys/:id/revoke` | admin | Revoke any key but the one calling. Refused at once from then on. Recorded as an event |
| `POST /v1/gateway-keys` | admin | Make a gateway key bound to registered agents. The answer holds the key, once (ADR 0012) |
| `GET /v1/gateway-keys` | admin | Gateway keys with their agents |
| `POST /v1/gateway-keys/:id/revoke` | admin | Revoke a gateway key |
| `GET /v1/setup` | none | `{"mode":"multi_tenant"}`, or in self-host mode whether the tenant, an agent key and a live policy exist. The dashboard's first-run page reads it |
| `GET /v1/auth/key` | agent, admin | Confirm the key is live. Returns its tenant id and role, and for a gateway key or a bound agent key its agents. A revoked key gets 401. The gateway calls this |
| `GET /v1/edition` | none | `community` or `enterprise`, and the Enterprise features this server runs |
| `GET /v1/insure/exposure`, `/price`, `/pack` | admin | **(Enterprise)** Exposure, an indicative price and the signed insurer pack (ADR 0014) |
| `GET /health`, `GET /ready` | none | Liveness and readiness |

The rest, by area. Each decision record lists its routes one by one.

| Path | Key | What it is for |
|---|---|---|
| `/v1/runs`, `/v1/runs/steps` | agent, admin | Traces: the steps of an agent run, its budget and Stop ([ADR 0029](docs/adr/0029-traces.md), [0033](docs/adr/0033-run-controls.md)) |
| `/v1/results` | agent, admin | Screen what a tool sent back before the agent reads it ([ADR 0037](docs/adr/0037-screening-what-tools-return.md)) |
| `/v1/tools` | agent, admin | The tools each agent was seen with, approving them, and the approved-tools-only rule ([ADR 0038](docs/adr/0038-approved-tools.md)) |
| `/v1/exposure` | admin | What each tool exposes outside the organisation, and setting it ([ADR 0047](docs/adr/0047-what-a-decision-exposes.md)) |
| `/v1/alerts` | admin | Alerts, their rules, resolving one, and who is emailed ([ADR 0030](docs/adr/0030-alerts.md)) |
| `/v1/approvals/email` | admin | Who is emailed when an action waits for a person ([ADR 0035](docs/adr/0035-approval-email.md)) |
| `/v1/people` | admin, a person, or none for sign-in | People of the organisation, their roles, sign-in with a password or a passkey, and the people-only rule ([ADR 0040](docs/adr/0040-people-sign-in-with-passkeys.md), [0046](docs/adr/0046-a-password-beside-a-passkey.md)) |
| `/v1/attack-tests` | admin | Run the attack test, read reports, publish or list one ([ADR 0039](docs/adr/0039-attack-test-and-scan.md)) |
| `/v1/verified` | none | A published attack test report, and the public list |
| `/v1/certification` | admin | Where the organisation stands against `RB-1`; issue, list or withdraw its certificate ([ADR 0049](docs/adr/0049-riskbound-certified.md)) |
| `/v1/certified` | none | The standard, one certificate, and the public directory |
| `/v1/incidents` | admin | Open an incident, add decisions, losses, costs and notes, close it, and download its signed file ([ADR 0050](docs/adr/0050-incidents.md)) |
| `/v1/losses`, `/v1/benchmark` | admin | What a failure cost, each agent's loss rate, and the opt-in pooled benchmark ([ADR 0043](docs/adr/0043-what-a-failure-cost.md)) |
| `/v1/passports` | admin, gateway | Issue, check and revoke an agent's passport ([ADR 0041](docs/adr/0041-agent-passports.md)) |
| `/v1/requirements`, `/v1/required` | admin; none to read a published list | Rules asked of an outside agent's passport ([ADR 0045](docs/adr/0045-requirements-a-public-list-and-tools-for-frameworks.md)) |
| `/v1/standards` | admin | Each framework's mapping, signed pack and report to read |
| `/v1/feed` | feed, admin | The record as flat items for a security tool. Pulled, never pushed ([ADR 0042](docs/adr/0042-feed-for-security-tools.md)) |
| `/v1/usage` | admin | Checked actions this month and the allowance, on a hosted service |
| `/v1/billing` | admin; Stripe's signature for its notices | A link to add a way to pay, and where the organisation stands. Off without the Stripe settings ([ADR 0051](docs/adr/0051-billing.md)) |
| `/v1/programme` | admin | The cover programme: the offer, joining, claims. Off without its settings ([ADR 0052](docs/adr/0052-cover-programme.md)) |
| `/v1/insure/covers`, `/v1/insure/claims` | admin | **(Enterprise)** Cover terms, the signed statement, and claims checked against the record ([ADR 0044](docs/adr/0044-cover-and-claims.md)) |
| `/v1/waitlist`, `/v1/invites`, `/v1/operator` | none; an invite token; the operator key | For whoever runs a hosted Riskbound: sign-ups, invites, each organisation's usage, the operator's own sign-in, and the cover programme's claims queue |

</details>

## Where things are

<details>
<summary>The source tree, and how to run each package</summary>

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
  people/        people, roles, sign-in with a password or a passkey
  evidence/      signing, verify and export, and the sealing port
  screening/     what the text of an action or a result carries
  exposure/      what an action exposes outside the organisation
  traces/        the steps of a run, its budget and Stop
  tools/         the tools agents were seen with, and approving them
  watch/         inventory, risk score, failure groups
  behaviour/     what is normal for each agent
  alerts/        alerts and who is told
  attack-test/   the attack test and its published reports
  certification/ the standard RB-1 and certificates
  incidents/     incidents and their signed file
  losses/        what a failure cost, and the pooled benchmark
  passport/      agent passports
  requirements/  rules asked of an outside agent
  standards/     framework mappings and signed packs
  feed/          the record as flat items for security tools
  slack/         Slack approval buttons
  usage/         checked actions and the monthly allowance
  billing/       Stripe, off without its settings
  programme/     the cover programme, off without its settings
  waitlist/, operator-signin/   for whoever runs a hosted service
  health/
drizzle/         generated SQL migrations, Community and Enterprise, one journal
test/            one spec per behaviour area
ee/              Enterprise, commercial licence (ee/LICENSE)
  src/           sso/, evidence/ (KMS signer), sealing/, insure/ (with cover and claims), db/ (their tables)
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
npm run dev                  # http://localhost:3210, sign in with an admin key or as a person
```

The SDK has its own README in `sdk/`. It is built and tested separately:

```bash
cd sdk && npm install && npm test
```

The Python SDK has its own README in `sdk-python/`:

```bash
cd sdk-python && uv venv .venv && uv pip install -e '.[dev]' && .venv/bin/pytest
```

</details>

## Contributing and security

Contributions are welcome: see [`CONTRIBUTING.md`](CONTRIBUTING.md) and the
[code of conduct](CODE_OF_CONDUCT.md). Report a vulnerability as
[`SECURITY.md`](SECURITY.md) describes, not in a public issue. Questions go
to [Discussions](https://github.com/riskboundhq/riskbound/discussions).

[`CHANGELOG.md`](CHANGELOG.md) lists what each release changed. The code is
scanned with CodeQL, and the images for known vulnerabilities, on every
change (`.github/workflows/security.yml`).

## Licence

Everything outside `ee/` is under the [Apache 2.0 licence](LICENSE). `ee/`
is under the commercial licence in `ee/LICENSE`.
