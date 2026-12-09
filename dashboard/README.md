# Riskbound dashboard

The admin screen for Riskbound: approve or reject waiting actions, read the
decision log, pause or kill an agent, and pull the kill switch.

Next.js 16 (App Router, Cache Components), Tailwind and shadcn. It talks
only to the Riskbound backend.

## Run it

The backend must be running first (see the README one folder up).

```bash
cp .env.example .env.local
# Set DASHBOARD_SESSION_SECRET, for example: openssl rand -base64 48
npm install
npm run dev        # http://localhost:3210
```

Sign in with an admin API key and your name. A backend in self-host mode
prints one on its first start, and the login page then links to the
first-run page, `/setup`, which makes an agent key and loads a starter
policy. The Overview shows the same first steps to any organisation, hosted
or self-hosted, until its first action has been checked: add an agent with
its key, make a starter policy live, and put the check in the agent's code. `npm run db:seed:dev` in the backend also prints one. With
Enterprise, you can also sign in with SSO (below). The Keys page makes, lists and revokes keys.

## How sign-in works

Two ways in. Community has only the admin key. A tenant that requires SSO
allows only SSO.

**SSO** (Enterprise, ADR 0016 in the backend). The sign-in page links to
`/login/sso` only when this dashboard was built with `ee/` and the backend
runs SSO. Enter the organisation's sign-in name.
The dashboard asks the backend for the identity provider's address, keeps
the state, nonce and PKCE verifier in a short-lived encrypted cookie, and
sends you there. The provider sends you back to `/login/sso/callback`; the
dashboard checks the state and gives the code to the backend, which checks
the ID token and returns a session token that names you. Approvals and
changes are recorded under the name and email the provider gives, whatever
the page sends. Sign-out ends the session at the backend too.

**Admin key.** The key is checked against the backend, then kept in an
encrypted, httpOnly cookie for 12 hours. Your name is sent with every
approval and stop action. An agent key is refused.

Either way, every page and every action reads the session on the server and
calls the backend with it. Page scripts cannot read it. Nothing is cached.

### Enterprise pages

SSO and Insure are Enterprise (`EDITIONS.md`). Their pages live in
`../ee/dashboard`, under its commercial licence. `scripts/ee-overlay.mjs`
copies them into `app/**/(ee)/` and `lib/ee/` before `dev`, `build`, `lint`
and `typecheck`, and removes them when `ee/` is gone. Git ignores the
copies: edit the files in `ee/dashboard`. `RISKBOUND_DASHBOARD_EE=0` builds
without them. The Docker build cannot see `ee/`, so run the overlay before
`docker build` (the release workflow does).

### SSO locally

With the backend running with `RISKBOUND_EE=1`, start the mock identity
provider from the backend folder:

```bash
npx ts-node ee/scripts/mock-oidc-provider.ts --port 4455
```

Then set, for the backend, `SSO_REDIRECT_URIS=http://localhost:3210/login/sso/callback`
and `SSO_CLIENT_SECRETS={"demo":"mock-client-secret"}`; for the dashboard,
`DASHBOARD_URL=http://localhost:3210`. Point a tenant at it on the Single
sign-on page (`/settings/sign-in`), or with an admin key:

```bash
curl -X PUT localhost:8200/v1/sso/settings -H "authorization: Bearer $ADMIN_KEY" \
  -H 'content-type: application/json' \
  -d '{"login_name":"demo","issuer":"http://127.0.0.1:4455","client_id":"riskbound-dashboard","client_secret_name":"demo","actor":"you"}'
```

and sign in with organisation `demo`.

## Pages

| Page           | What it shows                                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview       | Kill switch, open approvals, the last 24 hours by outcome, evidence chain status                                                             |
| Approvals      | Everything waiting for a person, with approve, reject and a note                                                                             |
| Decisions      | The decision log, filtered by outcome, 50 at a time                                                                                          |
| Runs           | Agent runs, newest first, with their steps, decisions and whether each is sealed                                                             |
| Runs / run     | One run as a tree of steps with timings, the decisions made in it, and a check against the evidence                                          |
| Agents         | Registered agents and their limits, with pause, resume and kill                                                                              |
| Policies       | Versions and which one is live. Write a new version, try requests against it, then make it live                                              |
| Watch          | Every agent seen, its tools and how its requests ended. Save every agent's risk score                                                        |
| Watch / agent  | The risk score in five parts, each with its reasons and inputs, the tools used, saved scores                                                 |
| Failures       | Failures grouped by cause (policy rule, error type, tool), over 7, 30 or 90 days                                                             |
| Evidence       | Runs the full check (chain, signatures, key windows, seals), lists signing keys, downloads the export                                        |
| Insure         | Enterprise. Exposure, an indicative price and the insurer pack. Only in a build with `ee/`                                                   |
| Single sign-on | Enterprise, admins only. Set up OpenID Connect or SAML, map groups to roles, require SSO. At `/settings/sign-in`, only in a build with `ee/` |

Overview and Approvals refresh themselves every 10 seconds while the tab is
open.

## Check it

```bash
npm run lint && npm run format:check && npm run typecheck && npm run build
```

## Not built yet

A diff between policy versions, charts, and a page for Slack settings
(they are set through the API, `/v1/slack`).
