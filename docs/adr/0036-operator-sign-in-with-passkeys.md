# 0036: The operator's console signs people in with passkeys

Date: 2026-12-10. Status: accepted. Builds on ADR 0023.

## Context

The person who runs a hosted Riskbound opened the operator's console by
typing the operator key (ADR 0023). That ADR said what was wrong with it:
one shared secret with no per-person record. In practice it was worse than
that sounds.

- The key is the whole of the operator's power, and it was being copied out
  of a file and pasted into a web page every day.
- The console kept it in a cookie, so the key itself sat in a browser.
- Everyone with the key was the same person, and access could not be taken
  from one of them without changing the key everywhere.
- There was no second step. A copied key was full access, from anywhere.

## Decision

A person signs in to the console with a passkey. The operator key stays on
the server that runs the console and is never typed, pasted or sent to a
browser. It is still how that server calls the API, and still the only
thing the operator's routes accept.

**The console checks the passkey. The API keeps what must outlive a
request.** The console is the operator's own website, and it already holds
the operator key, which is every power there is. So the passkey ceremony
and the check of its signature run there, and the API gains no
cryptography and no new dependency. What the API adds is a store behind
the operator key, in the `site` schema beside the waitlist and the invites:

| Route | What it does |
|---|---|
| `POST /v1/operator/passkey-links` | Makes a link that lets its holder add a passkey for an address. Returned once; only its SHA-256 is stored. Good for 30 minutes, one time |
| `POST /v1/operator/passkey-links/look` | Who a link is for, while it can still be used |
| `POST /v1/operator/passkeys` | Stores a passkey the console has checked: its id, the public half of its key, its counter and a label |
| `GET /v1/operator/passkeys` | Every passkey, without its public key |
| `POST /v1/operator/passkeys/find` | One passkey by the id a browser names at sign-in, with its public key |
| `POST /v1/operator/passkeys/:id/remove` | Removes a passkey and ends its sessions |
| `POST /v1/operator/sessions` | Starts a session after the console has checked a sign-in. Returned once; only its SHA-256 is stored. Lasts 8 hours |
| `POST /v1/operator/sessions/look` | Who a session is. 401 once it has run out, ended or lost its passkey |
| `POST /v1/operator/sessions/end` | Ends a session |

Tokens travel in the body and never in the address, so they stay out of
access logs.

**Only the public half of a passkey is stored.** The private half never
leaves the person's device. A copy of the table signs nobody in.

**What the store enforces, it enforces in one statement each.**

- *A link works once.* Storing a passkey with a link uses the link up in
  the same statement. Two requests at once add one passkey.
- *An answer works once.* A passkey signs a challenge. The console hands
  each stored passkey and each new session the challenge it was made over,
  and the store records it as used in the statement that does the work. The
  same answer, sent again, is refused. The console signs its challenges and
  gives them a few minutes to live, so nothing is written when one is
  handed out, and a stranger asking for challenges writes nothing.
- *A session ends with its passkey.* Removing a passkey deletes its
  sessions with it.

**Adding a passkey takes one of two rights.** A link, which the console
emails to an address it lets in. Or a session: a signed-in person adds a
second device for themselves. A person who adds a passkey with a link is
signed in at once, because they have just shown both the link and the
passkey.

**The console decides who may sign in.** It keeps the list of addresses and
checks it at every request, so taking an address off the list signs that
person out. The API stores whichever address the console names.

**Links asked for on the sign-in page are limited.** That page is public,
and each link it asks for is emailed. With `from_form: true` the API makes
at most three links for one address in a quarter of an hour and ten in a
day. The operator's own request, which leaves the field out, is not held
back: whoever holds the operator key can do everything already.

All of it is off unless `WAITLIST=on` and `RISKBOUND_OPERATOR_KEY` is set,
like the rest of the operator's routes. A self-hosted install has none of
this, and its dashboard is unchanged.

## Limits, said plainly

- **The operator key is still full power.** Whoever holds it can call every
  operator route directly, passkeys or not, and can store a passkey of
  their own. This change keeps the key out of browsers and out of daily
  use. It does not make the key matter less: guard it as before, and
  change it if it may have been seen.
- **The API trusts the console's check.** It does not verify a passkey's
  signature itself. A console that checked wrongly would be believed.
- **The emailed link is as safe as the inbox.** Whoever can read the
  address's mail can add a passkey for it. The passkey protects sign-in
  from then on, not the first step.
- **An address is on the list or it is not.** There are no roles among the
  operator's people: each one can do everything the console does.
- **Sign-ins are recorded, actions are not.** Each passkey shows when it
  was last used. An invite sent or a limit changed is not yet recorded
  with the name of the person who did it.
- **A session lasts 8 hours** from sign-in and is not extended by use.

## Consequences

- Migration 0034 adds `site.operator_passkeys` and `site.operator_tokens`,
  and the functions that reach them. `riskbound_app` cannot touch the
  tables directly.
- The console must be changed to use these routes and deployed after the
  API that has them. Until a console does, nothing uses them.
- A console that used to keep the operator key in a cookie should delete
  that cookie when it sets the new one.
- ADR 0023's note that the operator key "should become per-person sign-in"
  is answered for people. The key remains for servers.
