# Architecture (Phase 1)

## What Phase 1 delivers

One thing: an agent asks before it acts, and gets one of four answers.

| Outcome | Meaning | What the SDK does |
|---|---|---|
| `allow` | Inside policy | Runs the action, reports the result |
| `ask_human` | Needs a person | Waits for approval, then runs or stops |
| `dry_run` | Run without side effects | Calls the dry-run handler, never the real action |
| `block` | Against policy, over a limit, or stopped | Throws. The action does not run |

## Editions

The code outside `ee/` is the Community edition, Apache 2.0. `ee/` holds the
Enterprise features under a commercial licence: SSO for the dashboard, the
KMS signer, sealing evidence, and Insure. They load only with a
valid licence (`RISKBOUND_LICENSE`, ADR 0020), through `src/edition/load-edition.ts`, and plug into ports
that Community defines and fills with a fail-closed default. Community
never imports from `ee/` and builds with it deleted. Sections below that
describe an Enterprise feature say so. Design: ADR 0018.

## Components

```
 agent code
     |
     |  riskbound.guard("refund", ...)          sdk/
     v
 POST /v1/decisions  ----------------------->  backend (src/)
                                                  |
        1. authenticate the API key               |
        2. kill switch and agent status           |
        3. rate limit, spending cap, run budget   |
        4. Cedar policy check                     |
        5. append to the decision log             |
        6. open an approval if needed  --------> Slack (or log)
                                                  |
 <-----------  outcome + reasons  ----------------+
```

The backend is the only component that decides. The SDK never decides; it
carries out the answer. That keeps one place to audit.

## The decision pipeline

Order matters. Cheap, absolute checks run first, and every step fails closed.

1. **Identity.** The API key maps to one tenant. Unknown key: 401.
2. **Agent.** The agent must be registered and `active`. Unknown, paused or
   killed agent: `block`.
3. **Kill switch.** A tenant-wide switch blocks every agent at once.
4. **Limits.** Per-agent rate limit and daily spending cap. Over either: `block`.
   The day's spend is read from running totals the database keeps for each
   agent and minute, so the cost does not grow with the agent's history
   (ADR 0032). An action that names a run is also held to that run: a run a
   person stopped is blocked, and so is one over the agent's budget for a
   run, in actions, spend or minutes (ADR 0033). A run is counted from the
   decisions made in it, never from the steps an agent reports.
5. **Behaviour.** The behaviour model compares the action with the agent's
   learned normal and adds `context.behaviour` (ADR 0021). It never decides
   and never blocks; if it cannot read the history it says so.
6. **Screening.** Content screening reads the text of the action, and any
   text sent to be screened, for secrets, personal data and injected
   wording, and adds `context.screening` (ADR 0027). It never decides. If it
   cannot read the action: `block`.
7. **Policy.** The tenant's active Cedar policy set is evaluated, with
   `context.behaviour`, `context.screening`, `context.exposure` (what the
   action reaches outside the organisation, ADR 0047) and `context.run`, which is
   what the run has used so far. No active policy: `block`.
8. **Record.** The decision, with what the behaviour model and screening
   said, is appended to a hash-chained event log in the same transaction
   that stores it. Screening records what it found and where, never the
   text.
9. **Approval.** For `ask_human`, an approval is opened and a notifier is told.

### Trying a policy before it is live

Two routes answer "what would this policy do" and record nothing:

- `POST /v1/policies/simulate`: one request you write, against a draft and
  the live policy.
- `POST /v1/policies/replay`: a draft or a stored version against the
  decisions of the last days, each with the context it had then. It reports
  what would have been decided differently. It gives way after every
  evaluation and stops at a time limit, so it cannot stall live decisions
  (ADR 0031). Code: `src/modules/policy/replay.ts`.

## How four outcomes come out of Cedar

Cedar answers allow or deny for one action. Riskbound asks up to three
questions, in order, using three Cedar actions:

| Cedar action | If permitted, the outcome is |
|---|---|
| `Action::"act"` | `allow` |
| `Action::"act_with_approval"` | `ask_human` |
| `Action::"dry_run"` | `dry_run` |

If none is permitted, the outcome is `block`. A `forbid` policy overrides any
`permit`, which is how hard limits are written. See ADR 0002.

## Data model

| Table | Purpose | Mutable |
|---|---|---|
| `tenants` | One row per customer, holds the kill switch | Yes |
| `api_keys` | Hashed keys with a role: `agent`, `admin` or `gateway` | Yes |
| `gateway_key_agents` | The agents each gateway key may act for. Fixed when the key is made (ADR 0012) | Append only |
| `agents` | Registered agents, status and limits | Yes |
| `policies` | Versioned Cedar policy sets, one active per tenant | Append, plus an active flag |
| `decisions` | Current state of each decision (a read model) | Yes |
| `approvals` | Open and resolved approval requests | Yes |
| `events` | The evidence: append-only, hash-chained per tenant | Never |
| `evidence_seals` | Phase 3, Enterprise: one row per sealed object in the evidence bucket | Never |
| `evidence_seal_status` | Phase 3, Enterprise: how sealing is going for each tenant | Yes |
| `slack_settings` | Slack workspace and channel per tenant | Yes, each change is an event |
| `slack_approvers` | Slack users who may answer approvals, and the name recorded | Yes, each change is an event |
| `sso_settings` | Enterprise: a tenant's OIDC provider, client id, secret name, and whether SSO is required | Yes, each change is an event |
| `user_sessions` | Enterprise: people signed in to the dashboard with SSO, by token hash | Revoked, never deleted |
| `risk_scores` | Phase 4: saved risk scores with their inputs, a read model | Append only |

`decisions` can always be rebuilt from `events`. Only the event log
is evidence.

Every table, Enterprise ones included, is made by a migration in
`drizzle/`, one linear journal for both editions. The Drizzle definitions
of the Enterprise tables are in `ee/src/db/schema.ts`, and Community code
never queries them (ADR 0018).

## Code layout (backend)

```
src/
  config/      environment parsing, fails at boot on a bad value
  db/          Drizzle schema, connection, migrations
  common/      auth guard, validation pipe, hashing, errors
  edition/     the edition gate, the ee/ loader, GET /v1/edition, the 402s
  modules/
    policy/      Cedar engine (pure) and policy storage
    agents/      registry, pause, kill, tenant kill switch
    limits/      rate limiter port and spending cap
    decisions/   the pipeline and the event log
    approvals/   approval lifecycle and notifier port
    evidence/    Phase 3: local signer, signing keys, verify and export,
                 the KMS signer and sealing ports
    telemetry/   Phase 3: OpenTelemetry spans, exporting off by default
    watch/       Phase 4: inventory, risk score, failure groups
    standards/   Phase 5: framework catalogs, evidence per item, signed packs
    screening/   content screening: what an action carries (ADR 0027)
    traces/      the steps of an agent run, sealed when it ends (ADR 0029)
    slack/       Slack approval buttons: notifier, signature check, presses
    health/
ee/              Enterprise, commercial licence (ee/LICENSE)
  src/
    sso/         SSO for the dashboard
    evidence/    the KMS signer
    sealing/     seal store port, sealing, schedule, seal checks
    insure/      Phase 6: exposure, price model port, signed insurer pack
    db/          Drizzle definitions of the Enterprise tables
  test/
  dashboard/     SSO and Insure pages, copied into dashboard/ at build time
```

Rules the layout enforces:

- **Core logic is plain TypeScript.** Services take their dependencies through
  the constructor and have no framework decorators. Nest modules wire them
  with factories. Tests build them directly.
- **Ports for anything external.** The rate limiter and the approval notifier
  are interfaces with an in-memory or log implementation for tests and local
  runs, and a Redis or Slack implementation for production.
- **Every table carries `tenant_id`**, and every query filters on it.
  Postgres enforces it too: the API connects as `riskbound_app`, and
  row-level security limits every query to the tenant of the request's key,
  even one that forgets its filter (ADR 0015).

## The gateway (Phase 2)

The gateway is an MCP server that wraps the agent's real MCP tool server
(ADR 0006). A local agent's MCP configuration starts the gateway over stdio
instead of the tool server. A remote agent connects to it over Streamable
HTTP. On the other side, the gateway starts the tool server itself over
stdio, or connects to a remote one at a URL over Streamable HTTP (ADR 0028).
The two sides are chosen apart, so all four pairs work.

```
 agent  --MCP (stdio or HTTP)-->  gateway  --MCP (stdio or HTTP)-->  real tool server
                                     |
                                     +--> POST /v1/decisions (gateway key)
```

- Tool calls are checked with the same decision pipeline, using the SDK's
  `guard()`. Lists, resources and prompts pass straight through.
- The exact arguments that were checked are the ones forwarded, so policy
  sees the real amount.
- Tools named as read-only in the gateway config skip the check.
- An optional `allowedTools` list hides every other tool from the agent, and
  the gateway refuses a call to one without asking Riskbound or calling it.
- The tool server's credentials live in the gateway's environment, not the
  agent's. That is what stops an agent from going around it.
- The gateway decides with its own gateway key (ADR 0012). Only a gateway
  key can mark a decision as made through the gateway, and only for the
  agents it is bound to. The gateway will not start with any other key.
- Over HTTP, every request carries the agent's own key as a Bearer token. The
  gateway accepts only keys whose SHA-256 is in its config and that Riskbound
  says are live and in the gateway key's tenant, and ties each session to its
  key. That session's decisions are made with the gateway key and the agent
  name the config gives it. One gateway can serve several agents.
- A tool server at a URL must be https, unless it is on loopback. The
  headers the gateway sends it, such as a Bearer token, are read from the
  gateway's environment and never from the config file. They are not sent
  to another origin on a redirect.
- The gateway opens its session with the tool server at start-up and does
  not start without one. If a remote tool server cannot be reached later,
  the call fails and nothing is forwarded. A tool call is never retried. If
  the tool server has lost the session, the gateway stops, as it does when
  a tool server it started exits.
- The gateway answers the agent when the tool returns and reports the result
  to Riskbound after, in the background.

Measured on a laptop against the production images (2026-12-09, 2,000
calls after warm-up, one caller at a time): the check added a median of
about 8 ms to a tool call over HTTP, and 10 to 12 ms at the 95th percentile.
It grows when many agents of one organisation act at once. The method, the
full results and what they do not show are in `benchmark.md`. These are not
production numbers.

## Coding agents

Claude Code's built-in tools (shell, file reads and edits, web requests) do
not go through MCP, so the gateway does not see them. `riskbound hook`
(`docs/coding-agents.md`) covers them: Claude Code runs it before each of
those tool calls, it asks `POST /v1/decisions` with an agent key, and answers
allow or deny. After the call it reports the result. It fails closed. MCP
tools stay with the gateway.

```
 Claude Code  --before each call-->  riskbound hook  -->  POST /v1/decisions
      |                                    |
      +<------ carry on, or deny ----------+
```

## Evidence (Phase 3)

### Signing

Every event is signed when it is appended, inside the same transaction. The
signature covers the event's hash, so it covers the chain too. What is hashed
did not change. Production signs with a local Ed25519 key from the server's
`.env` (ADR 0008), which is what Community offers. Enterprise can sign with
an AWS KMS key instead, so the private key never leaves AWS
(`EVIDENCE_SIGNER=kms`); on Community that setting stops the boot.
Development can also sign nothing. If signing fails, the transaction rolls
back and the API answers 503, which the SDK treats as a refusal. The full
design is in `docs/adr/0007-signed-evidence.md`.

| Piece | Where |
|---|---|
| Signer port and local signer | `src/modules/evidence/` |
| KMS signer (Enterprise) | `ee/src/evidence/` |
| Signing at append | `EventLog` in `src/modules/decisions/event-log.ts` |
| Check the chain and every signature | `GET /v1/events/verify` |
| The keys that signed a tenant's events, with periods and counts | `GET /v1/events/keys` |
| All of the above in the dashboard, with the export as a download | `dashboard/app/(console)/evidence` |
| Export a tenant's log as JSON lines | `GET /v1/events/export` |
| Check an export without us | `scripts/verify-evidence.ts`, one file, Node only |

Events from before signing stay unsigned and are reported as such. Every
public key that ever signed is kept in `signing_keys`, so a key rotation
leaves old events verifiable, and each key is accepted only for events dated
inside the period it was in use, give or take 15 minutes (ADR 0007
addenda).

### Sealing (Enterprise)

Sealing is an Enterprise feature in `ee/src/sealing/`. Community has none:
verify reports every event as unsealed, `POST /v1/events/seal` answers 402,
and any `EVIDENCE_SEALER` other than `none` stops the boot. With Enterprise
it is optional and chosen by config (`EVIDENCE_SEALER=none|local|s3`,
off by default). When it is on with S3, every few minutes each tenant's events that are not sealed yet are written
as one object to an S3 bucket with Object Lock in compliance mode, where
nobody can change or delete them before the retention date. Verify then
compares the database with the seals, which catches the newest events being
deleted and sealed events being rewritten, even by someone with the signing
key. Sealing runs in the background and never blocks a decision; a failed
seal is recorded, shown and retried. Events after the last seal are reported
as unsealed. The full design is in `docs/adr/0009-seal-evidence-to-s3-object-lock.md`.

| Piece | Where |
|---|---|
| The sealing port verify and export ask | `src/modules/evidence/sealing.ts` |
| Seal store port, S3, local directory and in-memory stores | `ee/src/sealing/seal-store.ts`, `s3-seal-store.ts` |
| Sealing and the schedule | `SealService`, `SealScheduler` in `ee/src/sealing/` |
| Seal records and per-tenant status | `evidence_seals`, `evidence_seal_status` |
| Seal now, list seals and status | `POST /v1/events/seal`, `GET /v1/events/seals` |
| Compare the log with its seals | `GET /v1/events/verify` (`seals`), `scripts/verify-evidence.ts --seal` |

### Telemetry

Each decision makes one OpenTelemetry span, `riskbound.decision`, with the
outcome, reasons, policy version, agent, tool and ids. Never the params and
never a key: params can hold customer data, and a trace backend is not where
evidence lives. Each seal run makes a `riskbound.seal` span. Spans go nowhere
unless `OTEL_TRACES_EXPORTER=otlp`, which sends them to the endpoint in the
standard `OTEL_EXPORTER_OTLP_*` variables. Code: `src/modules/telemetry/`.

## Watch (Phase 4)

Watch reads the decision log and never changes it. Code:
`src/modules/watch/`. Routes are admin only, under `/v1/watch`.

| Piece | Route | Notes |
|---|---|---|
| Inventory | `GET /v1/watch/inventory` | Every agent registered or seen, its tools, outcome and status counts, amounts per currency, and how requests arrived (`sdk`, `gateway`, direct). `gateway` means made by a gateway key (ADR 0012) |
| Risk score | `GET /v1/watch/agents/:key/score?window_days=30` | Five parts, each with its inputs and reasons. No overall score until every part has enough data. See ADR 0010 |
| Saved scores | `POST /v1/watch/scores`, `GET /v1/watch/agents/:key/scores` | Saved with inputs in `risk_scores`, a read model, not evidence |
| Failure groups | `GET /v1/watch/failures?window_days=30&agent=` | Grouped by kind, cause and tool behind the `FailureGrouper` port. Deterministic for now |
| Behaviour | `GET /v1/watch/agents/:key/behaviour` | What the behaviour model has learned about the agent, its recent unusual actions, and policy changes suggested by people's approvals. Code: `src/modules/behaviour/`. See ADR 0021 |

The dashboard shows them on Watch (inventory), Watch / agent (score with its
breakdown, and the behaviour model) and Failures.

### Alerts

An alert tells a person that something needs a look: an agent blocked
again and again, a secret or injected wording in an action, an action far
from the agent's normal, a high risk score, the kill switch, a failed
evidence check. Code: `src/modules/alerts/`. See ADR 0030.

| Piece | Route | Notes |
|---|---|---|
| Alerts | `GET /v1/alerts?status=open` | Open and resolved alerts. Counts, codes and ids, never params or text |
| Resolve | `POST /v1/alerts/:id/resolve` | An approver or an admin. The same thing happening again opens a new alert |
| Rules | `GET`, `PUT /v1/alerts/rules` | One rule for each kind, on by default. A change is an `alerts.settings_changed` event |

An alert never decides. It is raised after the answer is given, outside
the decision's transaction, and nothing it does can change, slow or fail a
decision. At most one alert is open for each kind and agent; a repeat adds
to its count and tells nobody again. A raised alert goes to the dashboard,
to Slack when it is set up, and to `ALERT_WEBHOOK_URL` when the operator
set one. Alerts are a read model, not evidence.

## Standards packs (Phase 5)

Maps Riskbound controls and a tenant's records to NIST AI RMF, ISO/IEC 42001,
the EU AI Act, the OWASP Top 10 for Agentic Applications, MITRE ATLAS and
AIUC-1. Reads only. Code: `src/modules/standards/`. Design: ADR 0013.

| Piece | Where |
|---|---|
| One catalog per framework, versioned, with coverage, gaps and unsure notes | `src/modules/standards/frameworks/` |
| The controls items point to, and how each reads its evidence | `src/modules/standards/controls.ts` |
| Counts and samples for a tenant and window | `EvidenceCollector` |
| List, report, signed export, document | `GET /v1/standards`, `/v1/standards/:framework`, `/v1/standards/:framework/export`, `/v1/standards/:framework/report` |
| Check a pack without us | `scripts/verify-standards-pack.ts`, with `--evidence` to tie it to the log |
| Dashboard | `dashboard/app/(console)/standards` |

A pack is a mapping to help an audit. It is not a certification or legal
advice, and every page and pack says so.

## Requirements and the public list

What an organisation asks of an outside agent before it admits it, and a
list of attack tests their organisations chose to show. Code:
`src/modules/requirements/`, and `setListed` and `listed` in
`src/modules/attack-test/`. Design: ADR 0045.

| Piece | Route | Notes |
|---|---|---|
| Requirements | `GET` and `PUT /v1/requirements` | Rules from a fixed list, each read from a passport. With `enforce` on, a passport that fails is refused as `requirements_not_met`, with the rules it failed |
| Publish | `POST /v1/requirements/publish`, `unpublish` | A link, `GET /v1/required/<id>`, with no key: the name, the rules and whether they are enforced |
| Check beforehand | `POST /v1/requirements/check/<id>` | One of the caller's own agents against another organisation's published rules. Reads only. Nothing reaches the publisher |
| List a report | `POST /v1/attack-tests/:id/list` | A published report, one for an organisation at a time |
| The list | `GET /v1/verified` | No key. What each report's link already shows, and whether the live policy is still the tested one |

The dashboard has these on Passports and Attack test.

## Insure (Phase 6, Enterprise)

Insure is an Enterprise feature. On a Community server its routes answer
402. Riskbound does not carry risk or sell insurance. Insure hands licensed
partner insurers a priced, evidenced picture of a tenant's agents. It reads
Watch, the live policy and the evidence check, and changes nothing. Code:
`ee/src/insure/`. Routes are admin only, under `/v1/insure`. Design:
ADR 0014.

| Piece | Route | Notes |
|---|---|---|
| Exposure | `GET /v1/insure/exposure?window_days=90` | Per agent: tools and action types, money moved, what policy and limits let it move, volumes, incidents, Watch score |
| Price | `GET /v1/insure/price?window_days=90` | Indicative yearly expected loss with a range, every factor with its input and effect, and what would lower it. Behind the `RiskPriceModel` port; base rates are placeholders |
| Insurer pack | `GET /v1/insure/pack?download=1` | Exposure, controls, record, price and evidence status, signed with the evidence signer, versioned |

The dashboard shows them on Insure, with the pack as a download.

### Cover and claims (Enterprise)

A cover is the terms of one guarantee on one action of one agent, as a
provider outside Riskbound agreed them and a person wrote them down. A
claim on a cover is checked against the signed record. Riskbound gives no
guarantee, decides no claim and holds no money. Code: `ee/src/insure/`
(`cover.service.ts`, `claims.service.ts`, `claim-file.ts`). Design:
ADR 0044.

| Piece | Route | Notes |
|---|---|---|
| Cover | `POST /v1/insure/covers`, `POST /v1/insure/covers/:id/activate`, `POST /v1/insure/covers/:id/end` | One agent, one tool, one currency. A draft until a person brings it into force with the provider's number. Then the terms are on the record with their hash and do not change. One cover in force for an action at a time |
| Statement | `GET /v1/insure/covers/:id/statement?download=1` | Month by month: the actions Riskbound cleared that ran under the cover, the value guaranteed (each action up to the per-action limit) and the fee the terms put on it. Signed. A figure, not an invoice |
| Claim | `POST /v1/insure/claims`, then `submit`, `decide`, `paid` or `withdraw` under `/v1/insure/claims/:id` | For a recorded loss tied to a decision. Checks from the record: cleared to run, the cover's conditions, in time, over the excess, limit left, record intact. The answer is the provider's, written down by a person. Every step is an event tied to the decision |
| Claim file | `GET /v1/insure/claims/:id/file?download=1` | The claim, the terms, the loss, the action and every signed event about it. Signed |
| Check a claim file without us | `scripts/verify-claim-file.ts`, with `--evidence` to tie it to the log | One file, Node only |

The dashboard shows them on Cover.

## SDKs

Two SDKs carry out decisions: TypeScript (`sdk/`) and Python
(`sdk-python/`, sync and asyncio). Both send the same request, carry out the
four outcomes the same way, poll for approvals with a timeout, fail closed,
and report results. Neither decides (ADR 0005). Both send `via: "sdk"`.
`via: "gateway"` from any key but a gateway key is blocked (ADR 0012).

## Slack approval buttons

Off unless `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` are set. Then an
`ask_human` request for a tenant with Slack settings is posted to its
channel with Approve and Deny buttons. A press comes back to
`POST /v1/slack/interactions`, is checked by its Slack signature, workspace
and approver list, and resolves the approval through the same service as the
dashboard. The event records the approver and the Slack user. Setup is under
`/v1/slack` (admin). Code: `src/modules/slack/`. Design: ADR 0011.

## SSO for the dashboard (Enterprise)

SSO is an Enterprise feature. Community people sign in to the dashboard
with an admin key, and `/v1/sso` answers 402. With Enterprise, it is off
for a tenant until it has SSO settings (`PUT /v1/sso/settings`).
Then people sign in to the dashboard through the tenant's OpenID Connect
provider: the authorization code flow with PKCE, the client secret kept on
the server in `SSO_CLIENT_SECRETS` and named in the settings. The backend
checks the ID token and opens a 12-hour session whose token works like an
admin key and names the person. Approvals and other changes made with it
record the person, not what the request body says. A tenant can require
SSO: the dashboard then refuses admin keys, and only a person signed in
with SSO (or a Slack approver) can answer an approval. Admin keys keep
working for machines. Code: `ee/src/sso/`, behind the `DASHBOARD_SSO` port
in `src/modules/auth/dashboard-sso.ts`. Design: ADR 0016.

## What Phase 1 leaves out, on purpose

| Left out | Why | Phase |
|---|---|---|
| Gateway over HTTP for remote agents | The first slice speaks stdio, the transport local agents use | 2 (built: see The gateway above) |
| Policy check inside the SDK process | Needs policy sync and a revocation story first | 2 |
| Dashboard | API first; a partner can run Phase 1 from the API and Slack | 4 |
| Risk scores | Needs the event history that Phase 1 starts collecting | 4 (built: see Watch above) |

## Traces

A run is one piece of work by an agent, and its steps are what the agent or
the gateway reports: model calls, retrievals, tool calls. Decisions made in
the run name it. See ADR 0029.

| What | Where |
|---|---|
| Steps and runs, written once, under row-level security | `run_steps`, `runs` |
| The link from a decision | `decisions.run_id`, `decisions.step_id`, and the `decision.made` event |
| Write | `POST /v1/runs/steps`, `POST /v1/runs/:id/end` |
| Read and check | `GET /v1/runs`, `/v1/runs/:id`, `/v1/runs/:id/verify` (admin) |
| The seal | one `run.closed` event with the SHA-256 of the run (`src/modules/traces/steps.ts`) |
| SDK | `riskbound.run()` in `sdk/src/run.ts`, and the Python twin |
| Gateway | every tool call recorded as a step it witnessed (`gateway/src/proxy.ts`), no agent change |
| Housekeeping | hourly: expired text deleted, runs nobody ended closed after a day, steps deleted after `TRACE_RETENTION_DAYS` |
| Reading kept text | a `run.content_read` event, with who read it |
| Dashboard | `dashboard/app/(console)/runs` |

By default Riskbound holds no prompt or document text: for each text, a
step keeps its name, length and SHA-256, hashed in the caller's process.
A tenant can turn storing on. Then text the caller asks to store is kept
in `run_step_content` for up to 30 days and deleted after, and a text
with a secret in it is never kept (`GET`/`PUT /v1/runs/settings`,
`GET /v1/runs/:id/content`). A trace is a
record and never an input. The decision pipeline reads no run and no step,
so a lost or false step cannot change an outcome.
