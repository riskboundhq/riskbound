# The showcase demo

A ten-minute tour of Riskbound for design partners, on a tenant with real
history. The tenant is **Demo Retail Co**, a fictional online shop. Every
company, person, customer and supplier in it is made up. Emails use the
reserved `example` domain.

`scripts/seed-showcase.ts` makes it. The tests are
`test/seed-showcase.spec.ts` (Community) and `ee/test/seed-showcase.spec.ts`
(Enterprise, with Insure).

## What the demo shows

| Part | What is in the tenant |
|---|---|
| Agents | `support-bot` (refunds), `billing-agent` (credits, plan changes), `procure-bot` (purchase orders), `ops-runner` (record changes, data exports). Each has its own agent key, a rate limit and, where it moves money, a daily cap. `ops-runner` works through a gateway key |
| Policies | Three versions. v1: the `refunds` template and Demo Retail Co's own billing rules. v2: adds the `payments`, `data-export` and `records` templates. v3: one rule added after the incident, "ops-runner never deletes" |
| Decisions | About 400, all four outcomes. Most are allowed, some wait for a person, large exports and updates run as dry runs, and some are blocked |
| Approvals | Answered by named people: Maya Okafor (Support lead), Tom Lindqvist (Billing manager), Grace Adeyemi (Procurement manager), Daniel Brooks (IT operations), Priya Nair (Security). Some are rejected with a note. Five ran out of time |
| Results | Most actions report `executed`. Some report errors that Watch groups by cause: a card issuer decline, a payments API timeout, a closed payee account, a lock timeout |
| The incident | `ops-runner` tries to delete rows in `ledger` and `invoices` and to update 250,000 orders. Daniel turns the kill switch on, pauses `ops-runner`, turns the switch off. Priya makes policy v3 live. Daniel resumes `ops-runner` |
| Limits | A burst of goodwill credits meets `billing-agent`'s daily cap. A retry loop in `procure-bot` against a supplier portal that refuses connections meets its rate limit. It is the largest failure group (`ECONNREFUSED`) |
| Agent bugs | `billing-agent` leaves out a param (Riskbound fails closed), `support-bot` calls a tool no rule covers, and a pricing script reuses the support key as `pricing-bot`, an agent nobody registered |
| Watch | Inventory with the unregistered agent, a saved risk score for every agent with its reasons, failure groups |
| Evidence | Every event signed and chained. It verifies on the server and with the standalone verifier |
| Standards | Every framework has items backed by evidence |
| Insure | Enterprise only: exposure, the indicative price and the signed insurer pack |

### Timestamps are real

The history is a two-week story told in a few minutes. Every event carries
the moment it really happened, so the whole history sits in one day.

This is on purpose. The API stamps events with its own clock, a signing key
verifies only events dated inside the period it was in use, and events must
be in time order (ADR 0007). Backdated events would fail verification on a
server whose key is newer than the story. Real timestamps keep the evidence
honest. Say so if a partner asks why every decision has today's date.

One effect: daily caps count the whole story as one day. The caps are set
with that in mind.

## Seed it

The seed takes about five minutes, then waits until the five unanswered
approvals run out of time (`APPROVAL_TTL_SECONDS`, 15 minutes by default),
so allow 20 minutes. It refuses a tenant that already exists or already has
agents, policies or decisions.

### On a server, from the API image

The image has the compiled script and the policy templates. The command
makes the tenant, seeds it and prints its admin key once:

```bash
cd /opt/riskbound-staging
sudo docker compose -f docker-compose.deploy.yml run --rm -T api \
  node cli/scripts/seed-showcase.js --api-url http://api:8000
```

Store the admin key it prints. It is shown this once.

### From your machine, through an SSH tunnel

Use this when the server runs an image older than the script. Make the
tenant on the server, then seed it from a checkout over the API alone.

1. Make the tenant and keep its admin key in a file only you can read:

   ```bash
   mkdir -p ~/.riskbound && umask 077
   ssh <you>@<server> 'cd /opt/riskbound-staging && sudo docker compose -f docker-compose.deploy.yml run --rm -T api node cli/scripts/create-tenant.js "Demo Retail Co"' \
     | sed -n 's/^Admin key: //p' > ~/.riskbound/demo-admin-key
   ```

2. Open a tunnel to the staging API:

   ```bash
   ssh -N -L 8100:127.0.0.1:8100 <you>@<server>
   ```

3. In another terminal, from the repository root:

   ```bash
   npx ts-node scripts/seed-showcase.ts --api-url http://127.0.0.1:8100 \
     --admin-key-file ~/.riskbound/demo-admin-key
   ```

A tunnel to a server far away can be slow, and it drops a request now and
then. The seed sends a dropped request again, up to six times. Every
decision carries an idempotency key, so a decision sent twice is recorded
once. Over a slow link the seed takes longer, up to half an hour. If it
stops anyway, the tenant is part-seeded and the seed refuses it: retire it
as under Reset below and seed a new one.

### Locally

With the API running from a checkout (`npm run start:dev`, port 8200):

```bash
npx ts-node scripts/seed-showcase.ts --api-url http://localhost:8200
```

`--quick` makes a smaller history with the same parts, in under a minute
plus the approval wait. Set `APPROVAL_TTL_SECONDS=30` on a local API to
shorten the wait.

## Check the evidence

The seed checks `GET /v1/events/verify` at the end and fails if the chain or
a signature does not hold. To check it without trusting the server, export
the log and run the standalone verifier with the server's public key:

```bash
curl -s -H "authorization: Bearer $(cat ~/.riskbound/demo-admin-key)" \
  http://127.0.0.1:8100/v1/events/export > demo-export.jsonl
node scripts/verify-evidence.ts --public-key evidence-public.pem --require-signed demo-export.jsonl
```

The public key comes from whoever holds the signing key, not from the
export: `scripts/evidence-keygen.ts` prints it when the key is made.

## The ten-minute click path

Run the dashboard against the API (see `dashboard/README.md`). For a server,
keep the tunnel open and set `RISKBOUND_API_URL=http://127.0.0.1:8100` in
`dashboard/.env.local`. Sign in with the demo admin key and your own name.

Before you start, make one fresh request that waits for a person, so there
is something to approve live:

```bash
npx ts-node scripts/seed-showcase.ts --api-url http://127.0.0.1:8100 \
  --admin-key-file ~/.riskbound/demo-admin-key --ask
```

It waits 15 minutes, so run it just before the call. Run it again if it
runs out.

| Minute | Page | What to show | What to say |
|---|---|---|---|
| 0 to 1 | **Overview** | The four outcomes and the agents | "Every action an agent takes is asked first. Four answers: allow, ask a person, dry run, block." |
| 1 to 2 | **Approvals** | The $240.00 refund from `support-bot`. Approve it with a note | "The agent waits. A person answers, here or in Slack, and the answer is recorded under their name." |
| 2 to 3 | **Decisions** | Filter by **Blocked**. Find a `refund` block and an `ops-runner` `delete_records` block. Each row names the rule (`refund-hard-cap`, `records-protected-tables`) | "Each block names the rule that stopped it." |
| 3 to 4 | **Policies** | Versions 1 to 3. Open v3 and find `ops-runner-no-deletes`. Show that v1 and v2 are still there | "Policies are never edited. A change is a new version, and every activation is evidence." |
| 4 to 5 | **Agents** | `ops-runner` is active again. Point at the kill switch, but do not pull it | "The incident: ops-runner went for the ledger. Daniel stopped every agent with one switch, paused ops-runner, and let the rest go back to work." |
| 5 to 7 | **Watch** | The inventory, including `pricing-bot`, which nobody registered. Open `support-bot` and walk through its score parts and reasons | "Watch finds agents you did not know about. The score shows its working: every number comes from the log." |
| 7 to 8 | **Failures** | The groups: kill switch, rate limit, spend cap, `policy_error`, the payment errors, the expired approvals | "Failures are grouped by cause, so ten copies of one bug are one line." |
| 8 to 9 | **Evidence** | Verify: chain intact, every event signed. Download the export | "An auditor checks this with one public key and a 500-line script, without trusting us." |
| 9 to 10 | **Standards** | Open NIST AI RMF or the EU AI Act. Items backed by evidence | "A mapping to help an audit, not a certification." |
| (Enterprise) | **Insure** | Exposure per agent, the indicative price and what would lower it, the insurer pack | "What an insurer needs to price cover, with the evidence attached." |

On a Community server, skip Insure: the API answers 402, and a dashboard
built with `ee/` shows an empty Insure page. Say it is Enterprise, and show
a local Enterprise API (`RISKBOUND_EE=1`, local only) if the partner asks.

## Reset

Nothing in Riskbound is deleted: events are append-only. A reset retires
the old tenant and seeds a new one with the same name.

Run it where the script can reach the database, for example in the API
image on the server. It needs the old tenant's admin key:

```bash
sudo docker compose -f docker-compose.deploy.yml run --rm -T \
  -e RISKBOUND_PREVIOUS_ADMIN_KEY="$(cat demo-admin-key)" api \
  node cli/scripts/seed-showcase.js --api-url http://api:8000 --reset
```

`--previous-admin-key-file <file>` works too. The reset:

1. turns the old tenant's kill switch on, with the reason recorded,
2. revokes its agent and gateway keys,
3. renames it `Demo Retail Co (retired <time>)`,
4. makes a new `Demo Retail Co`, seeds it and prints the new admin key.

The old admin key keeps working, so the retired tenant's evidence can still
be exported and verified. If the old key is lost, seed a new tenant under
another name with `--name "Demo Retail Co 2"`.

Exit codes: 0 done, 2 bad arguments, 3 the tenant exists or is not empty,
1 anything else, including evidence that does not verify.
