# ADR 0040: People sign in with passkeys

Date: 2026-12-11. Status: accepted.

## Context

A person signs in to the dashboard with an admin API key and types their
own name. The name is written on every approval and every change, but
nothing checks it: whoever holds the key can approve as anyone. ADR 0016
closed this for organisations with an identity provider, which is an
Enterprise feature. Everyone else, on Community and on Riskbound Cloud,
still shares a key. The audit of 2026-12-09 lists it: "who approved" in
the record is what the person said.

The parts planned next need a real person behind an action: a passport for
an agent says who vouched for it, and a feed for security tools says who
changed what.

## Decision

An organisation keeps its own list of people. Each signs in with a
passkey. In every edition.

- **An admin adds a person** with a name, an email address and a role:
  viewer, approver or admin, the same three roles as ADR 0016, enforced by
  the same check in the auth guard.
- **The person gets a link** that works once, for 24 hours. With it they
  add a passkey on their own device and are signed in. On a hosted
  service the link is handed to the operator's receiver, which emails it
  to the person, and then nobody else is shown it. Where there is no
  receiver, or it did not take the link, the admin is shown it once to
  hand over.
- **From then on the passkey signs them in.** The device checks the person
  (a fingerprint, a face or a PIN) and signs a challenge. There is no
  password. Only the public half of a passkey is stored.
- **The API is the judge.** It hands out the challenge, checks the answer
  with `@simplewebauthn/server`, and opens the session. The dashboard
  carries messages between the browser and the API and keeps the session
  token in its encrypted cookie. This differs from the operator's console
  (ADR 0036), where the console checks the passkey: there the console
  holds the operator key and the API trusts it. Here the calls arrive
  with no key at all, so the API can trust nothing it did not check.
- **A passkey belongs to one address.** `DASHBOARD_URL` says where people
  open the dashboard. A passkey made there works there and nowhere else,
  which is what stops a look-alike site using it. Without the setting,
  nobody adds a passkey or signs in with one.
- **A challenge is not stored until it is used.** It carries its expiry
  (five minutes), what it is for, and a signature made with a key the
  database makes once and keeps. A challenge for adding a passkey is tied
  to the link or the person it was made for. When an answer is accepted,
  the challenge is recorded, so one answer works one time.
- **A session carries the person.** The token is `rb_person_...`, shown
  once, kept as a SHA-256 in `person_sessions`, good for 12 hours. The
  guard accepts it wherever an admin key works, and the principal then
  carries the same `Person` an identity provider's sign-in does. So every
  place that records "the person, whatever the request says" records a
  passkey's person too, with no change.
- **Access ends at once.** Removing a person, changing their role or
  removing one of their passkeys ends their sessions in the same
  transaction. A role change means signing in again to get the new role.
- **"People only."** An organisation can stop admin keys signing in to
  the dashboard. The dashboard then refuses a key, an approval must come
  from a signed-in person or a Slack approver, and only a signed-in person
  can make keys. Admin keys keep working for machines. Only a signed-in
  person can turn this on or off: on by a key could lock everyone out, and
  off by a key would let a leaked key undo the rule that holds it back.
  While it is on, the last admin who can sign in cannot be removed, lose
  the role or lose their last passkey.
- **One rule, two ways.** The guard, approvals and keys ask one port
  (`SIGN_IN_RULE`) whether a person must sign in as themselves, and get
  back how: through an identity provider, or with a passkey. Where an
  identity provider is required, a passkey does not sign in.
- **Every step is an event**: a person added, a link made, a passkey
  added or removed, a sign-in, a role changed, a person removed, the rule
  changed.

## Why passkeys and not passwords

A password has to be stored, reset, rate-limited against guessing and
checked against leaks, and it can be typed into a look-alike site. A
passkey has none of those: nothing secret is stored, there is nothing to
guess, and it only answers the site it was made for. It is also what the
operator's console already uses, so there is one thing to explain.

## Limits, said plainly

- **An admin key is still full power.** "People only" stops a key
  signing in to the dashboard, answering approvals and making keys. It
  does not stop its holder calling the rest of the API, which includes
  adding a person. A key is for a machine: keep it where machines keep
  secrets.
- **A link is as safe as the way it travels.** Whoever opens it first adds
  a passkey as that person. On a hosted service that is the person's
  inbox. Where the admin hands it over, the admin could use it
  themselves, so on such a server the record is as trustworthy as its
  admins. The link's making and the passkey's adding are both events, so
  it can be seen afterwards.
- **The email address is not confirmed** beyond the link reaching it. On
  a server that emails no links, nothing confirms it at all: it is a
  label an admin typed.
- **A session lasts up to 12 hours** unless it is ended. A stolen session
  token works until then, like any session token.
- **A session does not say which passkey opened it,** so removing one of
  a person's passkeys signs them out everywhere.
- **Where an identity provider is required, a passkey session that is
  already open runs out on its own.** New passkey sign-ins are refused at
  once.
- **Lost every device.** An admin makes a new link. If every admin lost
  theirs while "people only" is on, an admin key can still make a link
  through the API.
- **`DASHBOARD_URL` cannot change quietly.** Passkeys are tied to its
  host. Move the dashboard to another host and everyone needs a new link.

## Consequences

- Migration 0037 adds `people`, `person_passkeys`, `person_tokens`,
  `person_sessions`, `tenants.people_only`, and four functions for the
  lookups that run before the tenant is known. The table of Enterprise
  sessions is not touched: Community code never reads it (ADR 0018).
- The API depends on `@simplewebauthn/server`, and the dashboard on
  `@simplewebauthn/browser`. Both are MIT.
- New routes under `/v1/people`. Six need no key: the sign-in state, the
  two sign-in steps, and the three steps of using a link.
- Tests use a software device that makes a real key pair and signs real
  answers (`test/passkey-device.ts`), and the end-to-end run uses the
  browser's own virtual device.
- The operator's receiver gets one more message, `person.invited`, with
  the address, the name, the organisation and the link.
