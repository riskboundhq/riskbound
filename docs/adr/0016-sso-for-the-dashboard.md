# ADR 0016: SSO for the dashboard

Date: 2026-12-02. Status: accepted.

## Context

People sign in to the dashboard with an admin API key and type their own
name. The name is recorded on every approval, but nothing checks it: anyone
holding the key can approve as anyone. Enterprise buyers ask for sign-in
through their own identity provider, and for an approval to name a real
person. ADR 0011 left "SSO for the dashboard" as the gap for approvals.

## Decision

OpenID Connect, configured per tenant, with the backend as the relying
party.

- **Standards only.** Discovery (`/.well-known/openid-configuration`), the
  authorization code flow with PKCE (S256), `client_secret_basic` or a public
  client, and ID tokens signed RS256 or ES256, checked against the provider's
  JWKS. Any OIDC provider works: Okta, Entra ID, Google, Auth0, Keycloak. No
  vendor SDK. The checks are in `src/modules/sso/oidc.ts`, on `node:crypto`.
- **Per tenant settings** (`PUT /v1/sso/settings`, admin): a sign-in name
  people type on the login page, the issuer, the client id, the name of the
  client secret, allowed email domains, and whether SSO is required. Each
  change is an event.
- **Secrets stay out of the database and git.** Settings name a secret; the
  value is in `SSO_CLIENT_SECRETS` on the server (a JSON object of name to
  secret, from a GitHub secret, behind the `SsoSecretStore` port). The API
  shows whether the named secret is there, never the secret.
- **The flow.** The dashboard makes the state, nonce and PKCE verifier and
  keeps them in a short-lived encrypted cookie. It asks the backend for the
  provider's authorization URL (`POST /v1/sso/sign-in/start`), sends the
  browser there, and on the way back checks the state and hands the code,
  verifier and nonce to `POST /v1/sso/sign-in/finish`. The backend trades the
  code with the client secret, checks the ID token (signature, issuer,
  audience, `azp`, expiry, issue time, nonce, subject), checks the allowed
  domains against a verified email, and opens a session. The callback
  address must be listed in `SSO_REDIRECT_URIS`.
- **Sessions are tokens like keys.** `rb_user_...`, shown once, kept as a
  SHA-256 in `user_sessions`, 12 hours, revoked at sign-out. The guard
  accepts one wherever an admin key works. The principal then carries the
  person: issuer, subject, email and name.
- **The person is recorded, not what the dashboard says.** For a signed-in
  person, approvals, kill switch, agent status, policy activation and Slack
  and SSO settings record the person's name and email, whatever the request
  body says. An approval's event also carries the issuer, subject and
  session id. Signing in is an event too.
- **Require SSO.** When a tenant requires it, the backend refuses an admin
  key from the dashboard (which says so in `x-riskbound-client`) and refuses
  any approval that does not come from a person signed in with SSO or from a
  listed Slack approver. Admin keys keep working for machines: everything
  else an admin key could do, it still can.
- **Admin-key sign-in stays** for tenants without SSO, unchanged apart from
  the header.
- **Before the tenant is known**, two lookups go through `SECURITY DEFINER`
  functions (ADR 0015): the settings behind a sign-in name, and the session
  behind a token.

## Why

- The backend already decides and records. Holding the client secret and
  checking the ID token there keeps one place to audit, and the dashboard
  never sees a secret or an ID token.
- PKCE and the nonce tie the code to the browser that started the sign-in,
  so a stolen code or token from another sign-in does not work.
- Requiring SSO for approvals, not for every admin call, keeps automation
  working while making sure every human answer names a person.

## Consequences

- **Tests use a local mock provider** (`scripts/mock-oidc-provider.ts`), a
  real HTTP server that speaks the same standard flow, in `test/sso.spec.ts`
  and `test/api.spec.ts`. It also runs on its own for local dashboard work.
  No outside identity service is involved.
- **The `x-riskbound-client` header is not proof.** Anyone with an admin key
  can leave it off and call the API as a machine. Requiring SSO stops people
  signing in to the dashboard with a key and stops keys answering approvals;
  it does not stop a key holder using the API.
- **A person's access ends when their session ends**, at sign-out or after
  12 hours. Removing them at the identity provider stops new sign-ins, not a
  session already open. There is no back-channel logout yet.
- ~~Everyone who signs in is an admin.~~ People have roles since the
  addendum of 2026-12-07, below.
- ~~No SAML.~~ SAML 2.0 sign-in is built since the second addendum of
  2026-12-07, below.

## Addendum, 2026-12-07: roles for people

Until now everyone who signed in was an admin. A reviewer who only needs
to read could change a policy, and any signed-in person could turn
"require SSO" off. People now have one of three roles.

| Role | May |
|---|---|
| viewer | Read everything except keys. Run a policy simulation, which records nothing |
| approver | The same, and answer approval requests |
| admin | Everything: policies, agents, the kill switch, keys, sign-in settings, what traces keep |

### Where a role comes from

From the identity provider, at sign-in. The tenant names a claim of the ID
token that lists a person's groups (`role_claim`, `groups` by default) and
says which values of it give which role (`role_map`). A person gets the
highest role any of their groups gives. The claim may be a list or one
string. So who is an admin is decided where the organisation already
decides who is in which group, and Riskbound keeps no list of people.

`default_role` is the role for a person no group matches. It may be null,
and then such a person **may not sign in**. That is the setting for a new
tenant: a person gets in because someone gave their group a role, not
because nobody said no.

### How it is enforced

In the auth guard, for every route, after the key check
(`src/modules/auth/api-key.guard.ts`). A person needs **viewer to read
(GET) and admin for anything else**, unless the route says otherwise with
`@People(...)`. So a new route that changes something is closed to viewers
and approvers until someone decides it should not be. Three routes say
otherwise: answering an approval (approver), a policy simulation (viewer)
and signing out (viewer). Keys need admin to read as well.

A refusal is 403 `role_required` and says which role is needed. The
dashboard hides what a role cannot do, but the API is what refuses.

### What stays as it was

- **API keys have no role.** An admin key is for a machine and may do
  everything, as before. With "require SSO" on, people cannot sign in to
  the dashboard with one.
- **Tenants that already used SSO keep admin for everyone.** The migration
  sets their `default_role` to `admin`, so an upgrade locks nobody out.
  They can tighten it by mapping groups and clearing the default.
- **A role is fixed for the session**, up to 12 hours. A change at the
  identity provider or in the mapping reaches a person at their next
  sign-in. There is still no back-channel logout.

### What this does not do

- **No list of people, no SCIM.** A person exists only as their sessions.
- **No role per agent or per tool.** A role covers the whole tenant.
- **Nothing finer than three roles.** An approver can answer any approval.
- **The ID token must carry the claim.** Groups that are only in the
  UserInfo response, or that the provider sends as a link when there are
  too many, are not read.
- SAML was not built at this point. See the next addendum.

## Addendum, 2026-12-07: SAML 2.0

Some organisations run an identity provider that speaks SAML and not
OpenID Connect, or have a rule that every application uses SAML. A tenant
now chooses its protocol (`protocol`: `oidc` or `saml`). Everything after
the sign-in is the same for both: the session, the roles, the domain rule
and the event.

### The library

XML signatures are easy to check wrongly, and SAML sign-in has been broken
that way many times. So the checking is done by `@node-saml/node-saml`,
pinned to one version, and not by hand. It is the project's first XML
dependency. The OpenID Connect side still uses no library.

### What a response must satisfy

`ee/src/sso/saml.ts` states it, and `ee/test/saml.spec.ts` tries each one
with a mock provider that signs real assertions:

- the assertion is signed with the provider's key. An unsigned one, one
  signed by another key, and one changed after signing are refused. So is
  a forged assertion placed beside the signed one;
- it comes from the provider the tenant named;
- it is for this service (the audience) and addressed to this dashboard
  (the recipient). The library only warns about a wrong recipient in this
  version, so `saml.ts` checks it itself;
- it answers the request this browser started (`InResponseTo`). A response
  nobody asked for is refused, so **sign-in started at the provider does
  not work**;
- it is within its time limits, and no older than ten minutes whatever it
  says;
- it has not been accepted before. Each accepted assertion is remembered
  in `saml_assertions` until it would expire, and a second copy is
  refused.

The assertion must be signed. The response around it may be signed as well
or not, since providers differ.

### The settings

For SAML, `issuer` is the provider's entity ID and `client_id` is this
service's own entity ID, which the provider names as the audience. Two
more fields are needed: `saml_entry_point`, where the browser is sent, and
`saml_idp_cert`, the provider's signing certificate or public key as PEM.
A private key there is refused: nothing in these settings is secret.

The provider needs the dashboard's address `<DASHBOARD_URL>/login/sso/saml`
as its assertion consumer service URL, and the server needs the same
address in `SSO_REDIRECT_URIS`.

Roles work as for OpenID Connect: `role_claim` names the attribute that
lists a person's groups. A person's email is the `email` or `mail`
attribute, or the NameID when it is an email address. SAML has no "email
verified" flag. The provider is the organisation's own directory, and what
it says is taken as checked.

### The browser

The provider sends the browser back with a POST from its own site. The
dashboard ties that answer to the browser that asked with a short-lived
cookie, which must therefore travel with a cross-site POST: it is
`SameSite=None; Secure`, for ten minutes, used once, on the sign-in path
only. Without it, someone could sign another person's browser in as
themselves. The session cookie itself stays `SameSite=Strict`.

### What this does not do

- **No sign-in started at the provider.** A person starts at the
  dashboard.
- **No encrypted assertions.** There is no key here to decrypt them. The
  assertion travels over TLS.
- **No signed requests, and no metadata document** for the provider to
  import. The entity ID and address are typed in.
- **No single logout.** Signing out ends the Riskbound session only.
- **One provider and one certificate per tenant.** A provider rotating its
  certificate needs the setting changed at the same moment.
- **A settings page since 2026-12-08.** An admin sets up sign-in in the
  dashboard at `/settings/sign-in`, or through the API as before.
  Requiring SSO is a separate switch that asks first.

