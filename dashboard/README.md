# Riskbound dashboard

The screen for Riskbound: approve or reject waiting actions, read the
decision log and alerts, open an incident, change a policy, run the attack
test, get certified, pause or kill an agent, and pull the kill switch.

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

Sign in as a person, with an email address and a password or a passkey, or
with an admin API key and your name. A backend in self-host mode prints an
admin key on its first start, and the login page then links to the
first-run page, `/setup`, which makes an agent key bound to its agent,
accepts only bound keys from then on, and loads a starter policy that
passes the attack test. The Overview shows the same first steps to any
organisation, hosted or self-hosted, until its first action has been
checked. `npm run db:seed:dev` in the backend also prints a key. With
Enterprise, you can also sign in with SSO (below). The Keys page makes,
lists and revokes keys, and the People page adds people and sets their
roles.

## How sign-in works

Three ways in. A tenant that requires SSO allows only SSO.

**A person** (ADR 0040 and 0046 in the backend). An admin adds a person on
the People page as a viewer, an approver or an admin. The person sets up a
passkey or a password from a one-time link, at `/join/<token>`, and signs
in with it from then on. A forgotten password is mended at `/forgot`, by a
link that a hosted Riskbound emails. Everything the person does is recorded
under their name. A password has no second factor; a passkey does not need
one.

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
approval and stop action. An agent key is refused. An organisation can turn
key sign-in off with the "people only" rule on the People page; a key then
still works through the API.

Whichever way, every page and every action reads the session on the server and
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

| Group  | Page           | What it shows                                                                                                   |
| ------ | -------------- | --------------------------------------------------------------------------------------------------------------- |
| Today  | Overview       | The four steps (connect, govern, prove, cover), the kill switch, open approvals, the last 24 hours              |
| Today  | Approvals      | Everything waiting for a person, with approve, reject and a note, and who is emailed                            |
| Today  | Alerts         | Open alerts, their rules, and who is emailed                                                                    |
| Today  | Incidents      | What went wrong: the decisions, losses, costs and notes of each incident, and its signed file. Admins           |
| Govern | Decisions      | The decision log, filtered by outcome and by what the action exposes                                            |
| Govern | Runs           | Agent runs with their steps, decisions, budget and Stop, and whether each is sealed                             |
| Govern | Agents         | Registered agents and their limits, with pause, resume and kill                                                 |
| Govern | Policies       | Versions and which one is live. Write a version, try requests, replay past days, then make it live              |
| Govern | Exposure       | The tools agents used, what each exposes outside the organisation, and setting it. Admins                       |
| Govern | Keys           | Make, list and revoke keys, and the bound-keys-only rule. Admins                                                |
| Govern | Billing        | Checked actions this month, the allowance, and a way to pay where billing is open. Admins                       |
| Govern | People         | People and their roles, their passkeys, and the people-only rule                                                |
| Govern | Single sign-on | Enterprise, admins only. OpenID Connect or SAML, groups to roles. Only in a build with `ee/`                    |
| Prove  | Risk           | Every agent seen, its tools and how its requests ended, and each agent's risk score in five parts               |
| Prove  | Failures       | Failures grouped by cause (policy rule, error type, tool), over 7, 30 or 90 days                                |
| Prove  | Evidence       | Runs the full check (chain, signatures, key windows, seals), lists signing keys, downloads the export           |
| Prove  | Standards      | Each framework's mapping, with a signed pack and a report to read                                               |
| Prove  | Attack test    | Run it, read what got through and how to fix it, publish a report and its badge. Admins                         |
| Prove  | Certification  | Each criterion of `RB-1` and whether it holds; issue, list or withdraw the certificate. Admins                  |
| Prove  | Passports      | Passports issued for your agents, and requirements you ask of others. Admins                                    |
| Cover  | Losses         | What a failure cost, against the decision it came from, and each agent's loss rate                              |
| Cover  | Programme      | The cover programme. In the menu only where the server has it switched on. Admins                               |
| Cover  | Insure, Cover  | Enterprise. Exposure, an indicative price, the insurer pack, cover terms and claims. Only in a build with `ee/` |

Overview and Approvals refresh themselves every 10 seconds while the tab is
open.

## Where things are

| Path                    | What it holds                                                                    |
| ----------------------- | -------------------------------------------------------------------------------- |
| `app/(console)/`        | One folder for each page, behind sign-in. `error.tsx` is shown when a page fails |
| `app/actions.ts`        | Sign-in, sign-out, resolving an approval and the kill switch                     |
| `app/actions/`          | The other server actions, one file for each area                                 |
| `app/people-actions.ts` | Actions for people, losses, passports and requirements                           |
| `lib/api.ts`            | Every call to the backend. Readers used twice in one request are cached          |
| `lib/action-helpers.ts` | What every action shares: who is acting, the error text, and the common shape    |
| `lib/parse.ts`          | Checks on typed text: an id, an agent's name, an amount of money                 |
| `components/`           | Forms and panels. `problem.tsx` is the one error line every form uses            |

## Check it

```bash
npm run lint && npm run format:check && npm run typecheck && npm run build
```

## Not built yet

A diff between policy versions, and a page for Slack settings
(they are set through the API, `/v1/slack`).
