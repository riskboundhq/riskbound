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
- **Everyone who signs in is an admin.** There are no roles for people yet.
  Allowed domains and the provider's own assignment of the app decide who
  can sign in.
- **No SAML.** OIDC covers the providers buyers use today. SAML would be
  another relying party behind the same session model.
