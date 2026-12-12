# ADR 0046: A password, beside a passkey

Date: 2026-12-12. Status: accepted. Changes ADR 0040 in one place: "There
is no password" no longer holds.

## Context

Since ADR 0040 a person signs in to the dashboard with a passkey, and an
organisation that has added nobody signs in with its admin key and a typed
name. Two things came of that.

A person who makes an organisation on a hosted service is handed an admin
key and asked to paste it into a sign-in page. A key is for a machine. A
person who has never seen one does not know what it is, and nothing about
that first sign-in looks like the product they expected.

And a passkey is unfamiliar to many people, and impossible for some: a
shared computer, a browser with no authenticator, a policy that turns them
off. ADR 0040 chose passkeys alone because a password has to be stored,
reset, held against guessing and can be typed into a look-alike site. All
of that is still true. It is the price of a sign-in that people know.

## Decision

A person may hold a password, a passkey, or both. In every edition.

- **A link sets it.** The one-time link that adds a passkey (ADR 0040)
  also sets a password: the person chooses on the page. No new kind of
  link, so there is one thing to hand over and one thing that runs out.
- **Sign-in is an address and a password.** `POST /v1/people/sign-in/password`
  opens the same session a passkey does, with the same 12 hours and the
  same `Person`. The session names no passkey, and the event says
  `method: password`.
- **Only a hash is kept.** scrypt, with a salt for each password and its
  cost written in front of the hash, so the cost can be raised later. The
  password is never stored, logged or written to an event.
- **Length is the only rule.** At least 12 characters, at most 200, and
  not the person's own address. No symbol rules: they make passwords
  harder to remember, not harder to guess.
- **Every refusal reads the same.** A wrong password, an unknown address
  and a person with no password all get one message, and an unknown
  address takes as long to refuse as a known one.
- **Guessing is held back twice.** Five wrong passwords in a row hold
  sign-in by password for that person for 15 minutes, and the record says
  so (`person.sign_in_held`). And one address can be tried 20 times in a
  quarter of an hour, right or wrong.
- **A forgotten password is mended by a new link.** On a hosted service
  the person asks on the sign-in page and the link is emailed to the
  address if it is a person's, through the operator's receiver
  (`person.password_reset`). The answer is the same for every address. On
  a server that sends no email, an admin makes the link, as for a lost
  passkey. The old password works until the new one is set.
- **Changing it ends the other sessions.** A person who sets a password,
  by link or signed in, is signed out of every other browser. Signed in,
  they must give the current password first.
- **A new organisation starts with a person.** Accepting an invite may
  carry a name and a password. The maker becomes the first admin and is
  signed in as themselves. The admin key is still made and shown once,
  for their agents. Without the name and password it works as before.
- **The same rules hold as for a passkey.** Where an identity provider is
  required, a password does not sign in. An admin who holds a password
  counts as one who can sign in, for the last-admin rule of "people only".
  A removed person is refused.

## An address in more than one organisation

An address is unique in an organisation, not across them. A sign-in by
address may therefore match several people. The password is checked
against each, oldest first, and the first that it opens is signed in. Two
organisations, the same address and the same password sign in to the
older one. That is rare, and choosing between them on the sign-in page
would tell a stranger which organisations an address belongs to.

## Limits, said plainly

- **A password can be phished.** It can be typed into a look-alike site,
  which a passkey cannot. A person who wants that protection uses a
  passkey and sets no password.
- **There is no second factor.** A password alone signs in. An
  organisation that needs more uses an identity provider (ADR 0016).
- **An organisation cannot yet forbid passwords.** There is no setting
  that makes its people use passkeys only.
- **Passwords are not checked against lists of leaked ones.** That needs
  a call to an outside service or a large file on the server.
- **The hold can be used against a person.** Someone who knows an address
  can keep its password sign-in held by guessing wrong. A passkey still
  signs in, and the hold ends by itself.
- **The address is confirmed only by the link reaching it,** as before.
  The first person of an organisation is confirmed by the invite reaching
  them.
- **An admin key is still full power** through the API (ADR 0040).
- **First-run setup of a self-hosted server still ends with an admin
  key.** The first person there is added on the People page.

## Consequences

- Migration 0042 adds four columns to `people`, lets a session name no
  passkey, and adds one function for the lookup by address that runs
  before the tenant is known.
- New routes under `/v1/people`: `sign-in/password`, `password/forgot`
  and `links/password` need no key, and `me/password` is for a signed-in
  person. `GET /v1/people/sign-in` also says whether a forgotten password
  can be mended by email.
- The dashboard's sign-in page asks for an address and a password first,
  offers a passkey under it, and keeps the admin key behind a link. A new
  page, `/forgot`. The join page sets a password or adds a passkey.
- The operator's receiver gets one more message, `person.password_reset`.
- Two events: `person.password_set` and `person.sign_in_held`.
