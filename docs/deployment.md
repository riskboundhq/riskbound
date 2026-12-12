# Deploying Riskbound

This guide runs Riskbound on one Linux server with Docker Compose: the API,
the MCP gateway (optional), Postgres and Redis, with Caddy in front for
TLS. The examples use an AWS Lightsail instance, but any Ubuntu 24.04
server with a static IP works the same way. Why one server, and what that
costs in availability and evidence strength: `docs/adr/0008`.

Keep the facts of your own deployment (account, IP, host names, keys) out
of this repository.

## What runs where

One server runs two environments, production and staging, kept apart by
folder, compose project name and port.

```
                      internet
                         |
              Caddy on the host, 80/443, TLS
    api.<domain>  gateway.<domain>  api-staging.<domain>  gateway-staging.<domain>
         |             |                  |                      |
  /opt/riskbound-production           /opt/riskbound-staging
   api      127.0.0.1:8000            api      127.0.0.1:8100
   gateway  127.0.0.1:8310            gateway  127.0.0.1:8410
   postgres (no host port)            postgres (no host port)
   redis    (no host port)            redis    (no host port)
```

Each environment folder holds:

| File | From | What |
|---|---|---|
| `docker-compose.deploy.yml` | `deploy/` in this repo | The stack. Same file for both environments |
| `.env` | written by the workflow | Ports, image tag, passwords, signing key. Mode 600 |
| `gateway.json` | GitHub variable `GATEWAY_CONFIG_JSON` | Gateway config. Key hashes only, no keys |
| `gateway.env` | GitHub secret `GATEWAY_ENV` | The tool server's credentials, for the gateway only. Mode 600 |
| `backup.sh` | `deploy/` in this repo | Nightly database dump |

Other files in `deploy/`: `gateway.Dockerfile`, `Caddyfile.example`,
`env.example` (every `.env` name in one place), `setup-server.sh`.

Images are built by `.github/workflows/deploy.yml` and pushed to GHCR as
`ghcr.io/<owner>/riskbound-api` and `ghcr.io/<owner>/riskbound-gateway`,
tagged with the commit. `<owner>` is the GitHub user or organisation that
owns your copy of the repository.

## Security, in short

- Only SSH, HTTP and HTTPS are open. Postgres and Redis have no host port;
  the API and gateway listen on 127.0.0.1 and are reached through Caddy.
- Postgres and Redis have generated passwords. Redis keeps an append-only file.
- The API connects to Postgres as `riskbound_app`, not as the owner.
  Row-level security lets it see and change only the rows of the tenant
  whose key made the request, and it cannot update or delete evidence
  (ADR 0015). Production refuses to start as a role that could bypass this.
  Migrations and backups use the owner, `riskbound`, whose password is kept
  out of the API container.
- Production refuses to start without evidence signing (`EVIDENCE_SIGNER`
  must be `local` or `kms`). The local key in `.env` is readable by anyone
  with root on the box: ADR 0008 says what that means and when to move to KMS.
  KMS signing and sealing are Enterprise (a licence in `RISKBOUND_LICENSE`, `EDITIONS.md`).
  On the Community edition, `EVIDENCE_SIGNER=kms` or any `EVIDENCE_SEALER`
  other than `none` stops the API at boot.
- Secrets live in GitHub environment secrets and in the `.env` files on the
  box. Nothing secret is in git.
- The workflow pins the server's SSH host key (`SSH_KNOWN_HOSTS`) instead of
  trusting whatever answers.

## Set it up

All of this is done by a person. Nothing here creates AWS resources on its
own.

### 1. Create the server

In the Lightsail console (or your provider's):

1. Create an instance: Linux, **Ubuntu 24.04 LTS**, the 2 GB or 4 GB plan,
   in the region closest to your users.
2. Attach a **static IP**.
3. Networking: allow only 22, 80 and 443. Limit 22 to your own address if
   you can.
4. Turn on **automatic snapshots**.
5. Make a fresh SSH key pair for deploys (`ssh-keygen -t ed25519 -f
   riskbound-deploy`) and add the public half to `~ubuntu/.ssh/authorized_keys`.

### 2. Prepare the server

Copy `deploy/setup-server.sh` to the box and run it:

```bash
sudo sh setup-server.sh
```

It installs Docker and Caddy, turns on the host firewall and makes
`/opt/riskbound-production` and `/opt/riskbound-staging`.

### 3. DNS and Caddy

Point `api`, `gateway`, `api-staging` and `gateway-staging` on your
domain at the static IP. Copy `deploy/Caddyfile.example` to
`/etc/caddy/Caddyfile`, put in the real domain, then:

```bash
sudo systemctl reload caddy
```

Caddy gets the certificates once DNS resolves.

### 4. GitHub

In the repository settings, create the environments **staging** and
**production**. Add required reviewers to production if your GitHub plan
offers them. If it does not, check the environment before you run a
deploy.

Repository secrets and variables, or set them in both environments:

| Name | Kind | Value |
|---|---|---|
| `SERVER_IP` | secret | The static IP |
| `SSH_PRIVATE_KEY` | secret | The private half of the deploy key |
| `SSH_KNOWN_HOSTS` | secret | Output of `ssh-keyscan -t ed25519 <ip>`, checked against the console |

Set `SERVER_IP` and `SSH_KNOWN_HOSTS` by hand. The rest is one command
from your own machine, in your copy of this repository. It makes every value,
uploads it and prints none of them:

```bash
sh deploy/set-secrets.sh
```

Per environment (different values in each; the script sets the first four):

| Name | Kind | Value |
|---|---|---|
| `POSTGRES_PASSWORD` | secret | `openssl rand -hex 32`. The owner, for migrations and backups |
| `POSTGRES_APP_PASSWORD` | secret | `openssl rand -hex 32`. `riskbound_app`, the role the API connects as (ADR 0015) |
| `REDIS_PASSWORD` | secret | `openssl rand -hex 32` |
| `EVIDENCE_SIGNING_KEY` | secret | From `npx ts-node scripts/evidence-keygen.ts`, run on your own machine. Keep the public key it prints |
| `SLACK_WEBHOOK_URL` | secret | Optional |
| `ALERT_WEBHOOK_URL` | variable | Optional. Where a raised alert is posted as JSON (ADR 0030). The receiver turns it into an email, a page or a ticket |
| `ALERT_WEBHOOK_SECRET` | secret | Optional. Sent as a bearer token with each alert, so the receiver can tell it is from this server. At least 16 characters |
| `SLACK_BOT_TOKEN` | secret | Optional. Slack buttons; set with `SLACK_SIGNING_SECRET` (ADR 0011) |
| `SLACK_SIGNING_SECRET` | secret | Optional. From the Slack app's Basic Information page |
| `SSO_CLIENT_SECRETS` | secret | Optional. SSO client secrets for the dashboard, one line of JSON, name to secret, no single quotes. A tenant's SSO settings name the secret (ADR 0016) |
| `TRACE_RETENTION_DAYS` | variable | Optional, 90 by default. How long the steps of a closed trace are kept before they are deleted. The seal of each run stays in the evidence log. 0 keeps them for ever |
| `SSO_REDIRECT_URIS` | variable | Optional. The dashboard's SSO addresses, comma-separated: `https://<dashboard>/login/sso/callback` for OpenID Connect and `https://<dashboard>/login/sso/saml` for SAML. Without it SSO sign-in is refused |
| `DASHBOARD_URL` | variable | Optional. The address people open the dashboard at, `https://<dashboard>`, with no path. With it, an admin adds people on the People page, and each sets a password or adds a passkey from a link and signs in as themselves (ADR 0040, ADR 0046). A passkey belongs to this address: change it and every passkey stops working. Without it nobody is added or adds a passkey; a person who already has a password still signs in with it |
| `GATEWAY_ENV` | secret | Optional. `NAME=value` lines for the tool server |
| `GATEWAY_CONFIG_JSON` | variable | Optional. Set it and the gateway starts |
| `APPROVAL_TTL_SECONDS` | variable | Optional, default 900 |

Hex passwords matter: they go into connection URLs without escaping.

### 5. First deploy

Actions, **Deploy**, Run workflow, environment **staging**. It builds both
images, writes the files, pulls, migrates and starts, and fails if the API
is not healthy within three minutes. The migrate step (the `migrate`
service in the compose file) runs as the owner and sets the password of
`riskbound_app` from `POSTGRES_APP_PASSWORD`; then the API starts as
`riskbound_app`.

Check it:

```bash
curl https://api-staging.<domain>/ready
```

Then create the first tenant and its admin key. The key is shown once:

```bash
ssh ubuntu@<ip>
cd /opt/riskbound-staging
sudo docker compose -f docker-compose.deploy.yml run --rm -T api node cli/scripts/create-tenant.js "<tenant name>"
```

When staging works, run the workflow for **production**.

To take early-access signups from a website (ADR 0022), set the repository
or environment variable `WAITLIST` to `on` and deploy. Read the list on the
server, through the `migrate` service, which connects as the owner:

```bash
sudo docker compose -f docker-compose.deploy.yml run --rm -T migrate node cli/scripts/list-waitlist.js
```

To invite signups from an operator page instead of the server (ADR 0023),
also set the secret `RISKBOUND_OPERATOR_KEY` to a random value of at least
32 characters and deploy. The invite link opens the dashboard at
`/invite/<token>`.

The people who use that operator page should not type the operator key into
it. The API keeps what a console needs to sign them in with passkeys: the
public half of each passkey, one-time links to add one, and sessions (ADR
0036). The key then stays on the console's server, which checks each
passkey itself. Nothing more to set: the routes are on wherever the
operator key is.

To meter a hosted service (ADR 0024), set the variable `CLOUD_FREE_ACTIONS`
to each tenant's monthly allowance of checked actions and deploy. To give
one tenant a different limit, as the owner of the tables:
`update tenants set action_limit = <n> where id = '<tenant id>'`, with 0 for
no limit.

To let a tenant pay for more than its allowance (ADR 0051), set
`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_PRICE_ID`, with
`DASHBOARD_URL`. The ADR lists what to make in Stripe first. Without them
billing is off and the allowance refuses, as before.

The operator can also see every tenant's usage and set its limit over the
API, and the API can post to a URL when a tenant nears or reaches its
allowance: set the variable `USAGE_ALERT_WEBHOOK_URL` (ADR 0025). The same
receiver is handed each alert that is raised, as `alert.raised`, with the
organisation's name and contact address, so it can email the organisation
(ADR 0030, addendum).

### 6. Backups

As root on the server, add to the crontab (`sudo crontab -e`):

```
15 3 * * * /opt/riskbound-production/backup.sh /opt/riskbound-production >> /var/log/riskbound-backup.log 2>&1
30 3 * * * /opt/riskbound-staging/backup.sh /opt/riskbound-staging >> /var/log/riskbound-backup.log 2>&1
```

Dumps go to `/var/backups/riskbound`, 14 kept per environment. A dump that
did not finish is thrown away, so it never replaces a good one.

A dump on the same disk does not survive losing the disk, so copy each one
to S3 as well. Make a private bucket with versioning and an expiry rule,
and an IAM user that can only put objects in it. Then, as root on the
server, write `/etc/riskbound-backup.env` with mode 600:

```
BACKUP_S3_BUCKET=<bucket>
BACKUP_S3_REGION=<region>
AWS_ACCESS_KEY_ID=<key id>
AWS_SECRET_ACCESS_KEY=<secret>
```

When that file exists, `backup.sh` uploads each dump to
`s3://<bucket>/<environment>/`. The key cannot read or delete, so someone
who takes the server cannot destroy the copies.

Check that a backup restores. This loads the newest dump into a throwaway
Postgres container with no network, compares its row counts with the live
database, and removes the container. It does not write to the live database:

```bash
sudo /opt/riskbound-production/restore-test.sh /opt/riskbound-production
```

Run it after setting backups up and after any change to the schema that
worries you.

### 7. Alerts

A single server has no standby, so know quickly when it is down:

- A health check from outside on `https://api.<domain>/ready` and on the
  dashboard's `/login`, with an alarm that emails you. On AWS, a Route 53
  health check and a CloudWatch alarm on its `HealthCheckStatus` do this.
- Alarms on the server itself. On Lightsail, `StatusCheckFailed` and
  sustained high `CPUUtilization`.

## The gateway

The gateway starts only when `GATEWAY_CONFIG_JSON` is set. Its config needs:

- `"listen": { "host": "0.0.0.0", "port": 8310, "agents": [...] }`. Inside
  the container 0.0.0.0 is right: the host only publishes it on 127.0.0.1.
- `"riskbound": { "baseUrl": "http://api:8000" }`, the API over the compose
  network.
- An `upstream.command` that runs inside the gateway image, which has Node
  and nothing else. `npx -y <package>` works for tool servers on npm.
  Credentials the tool needs go in `GATEWAY_ENV` and are named in
  `upstream.env` as `${NAME}`.
- Or an `upstream.url` for a tool server that runs somewhere else, in place
  of `upstream.command`. It must be https. Its token goes in `GATEWAY_ENV`
  and is named in `upstream.headers` as `${NAME}` (ADR 0028).
- To show the gateway before a customer brings a tool server, the image
  carries a pretend payments server: `"upstream": { "command": "node",
  "args": ["dist/demo/payments-server.js"], "env": { "DEMO_PAYMENTS_KEY":
  "${DEMO_PAYMENTS_KEY}" } }`, with any `DEMO_PAYMENTS_KEY` in
  `GATEWAY_ENV`. Its tools only describe what they would do.

See `gateway/README.md` for the rest of the config.

## Deploys and migrations

Each deploy runs migrations from the new image before switching to it. If a
migration fails, the deploy stops and the old containers keep serving.
Migrations must work with the code before them, because for a moment the old
code runs against the new schema.

A migration that adds a table with `tenant_id` must also call
`select riskbound_secure_tenant_table('<table>');` (ADR 0015). Without it the
API cannot read the table, and `test/rls.spec.ts` fails.

### Moving an environment to row-level security (once)

Environments deployed before migration 0009 have the API connected as the
owner. To move one:

1. Run `sh deploy/set-secrets.sh` again. It keeps every secret that exists
   and adds `POSTGRES_APP_PASSWORD` to staging and production.
2. Deploy as usual. Migration 0009 turns on row-level security and makes
   `riskbound_app`, the migrate step gives it its password, and the new API
   connects as it. The old API keeps working until it is replaced, because
   the owner is not bound by the policies.
3. Check `/ready`, then an admin call such as `GET /v1/agents`. If the API
   does not start, its log names the problem.

## Rollback

| What broke | What to do |
|---|---|
| New code is bad | Run the workflow on the previous commit |
| The API never gets healthy | The workflow fails and prints the logs. The old containers were replaced, so roll back as above |
| Bad data | Restore the last dump into a new database, or restore a Lightsail snapshot to a new instance and move the static IP. A dump does not hold roles: in a fresh Postgres, run `create role riskbound_app nologin;` as the owner before restoring, then deploy so the migrate step sets its password |
| The server is gone | New instance from the latest snapshot, move the static IP |

## Changing a secret

Change it in GitHub, then run the workflow again. It rewrites `.env` and
restarts what changed. Do not change `POSTGRES_PASSWORD` this way once the
database exists: Postgres only reads it on first start. Change it inside
Postgres first. `POSTGRES_APP_PASSWORD` can be changed this way: every
deploy sets it in Postgres before the API starts.

## Costs

About $20 to $40 a month for the instance (2 or 4 GB plan), a few dollars
for snapshots, nothing for the static IP while attached. GHCR is free for
this use.

## Signing with KMS

By default the evidence is signed with a key in the server's `.env`. Anyone
with root on the server, or with the deploy secrets, can read that key and
sign with it. With `EVIDENCE_SIGNER=kms` the key is in AWS KMS instead. Its
private half cannot be read out by anyone, the server holds an identity that
may only sign with that one key, and AWS records every use of it. This is
Enterprise (a licence in `RISKBOUND_LICENSE`).

Set it up once for each environment, from your own machine:

```bash
AWS_PROFILE=<your profile> sh deploy/setup-kms.sh production
```

The script makes the key (Ed25519, sign only), an IAM user that may sign
with it and read its public half, and puts that user's access key straight
into the GitHub environment. It prints no secret, and it changes nothing
about signing yet. Then switch over and deploy:

```bash
gh variable set EVIDENCE_SIGNER --env production --body kms
```

```bash
gh workflow run deploy.yml -f environment=production
```

What the switch changes:

- **Old evidence keeps verifying.** The new key is registered when the API
  starts, and events signed before the switch are checked with the key that
  was in use then (ADR 0007, key rotation). Give the new public key, saved
  in `~/.riskbound/`, to anyone who checks exports offline.
- **Every write waits for one call to KMS.** That is a few milliseconds when
  the key is in the server's region, added to every decision, approval and
  result. One organisation's writes go one at a time, so it also lowers how
  many an organisation can make a second (ADR 0007).
- **KMS becomes part of being up.** If KMS cannot be reached, nothing can be
  decided or approved until it can, and agents that fail closed are held.
  A call to KMS is given up after 2 seconds.
- **Cost.** $1 a month for the key and about $0.15 for every 10,000
  signatures (AWS's price list, December 2026). An action is usually two
  events, so about $0.03 for every 1,000 checked actions.
- **Going back** is the same two commands with `local`.

The identity on the server can still ask KMS to sign. What it cannot do is
take the key away, and every signature it asks for is in AWS's own log.
Sealing (ADR 0009) is what makes history impossible to rewrite.

## Known gaps

- One machine: no standby. ADR 0008.
- The evidence key is in `.env` unless KMS signing is turned on (above).
- A rollback is a redeploy, about as long as a deploy.
- Logs stay in Docker on the box. No alerting yet.
