# ADR 0041: A passport for an agent, and admitting an outside agent on one

Date: 2026-12-11. Status: accepted.

## Context

Everything so far protects an organisation from its own agents. Agents now
call tools that belong to someone else: a vendor's support agent issues
refunds in a customer's payment system, a buyer's agent places orders with
a supplier. The side that owns the tools has two bad choices today. It
hands the outside agent a key and trusts it, or it refuses.

What it wants to ask before letting an agent in is simple. Who runs this
agent? Is anything checking what it does? Has that been tested? Riskbound
already holds the answers for its own customers.

## Decision

Riskbound signs a short statement about an agent, a **passport**, and a
second organisation on the same Riskbound server can admit the agent on
it.

### What a passport says

Facts the server holds at the moment it signs, and nothing else:

- the organisation: a public id made for this purpose (`org_...`), and the
  name it calls itself
- the agent: its name, and when it was registered
- whether the passport was asked for with a key that acts for this agent
  only (ADR 0034)
- the live policy version and since when
- three settings: agent keys bound to agents only, approved tools only
  (ADR 0038), people sign in as themselves (ADR 0040)
- the organisation's last attack test (ADR 0039): when, how many checks
  passed and failed, whether it held, and whether the live policy is still
  the one that was tested
- the agent's last 30 days: actions checked, allowed, sent to a person,
  blocked
- where it may be shown (the audience), when it was made and when it runs
  out

It lasts 15 minutes unless asked otherwise, 60 at most. It carries no
tenant id, no key, no action and no amount.

It is the passport as JSON with a signature over the SHA-256 of its
canonical form, made with the server's evidence key, the same way an
attack test report is signed. The kind, `riskbound-passport-1`, is inside
what is signed, so a signature made for anything else is not a passport's.
As text it is `rbp1.` and the base64url of the two.

### Getting one

`POST /v1/passports` with the agent and the audience. An agent's own
bound key gets its own agent's passport and no other's. No passport is
made for an agent that is not active, or while the kill switch is on. Each
one is an event, `passport.issued`. The SDKs have `passport()`.

### Admitting on one

Off by default. An organisation turns admission on and lists the
organisations it admits, by id. It gets the id from the other side, over a
channel it trusts: the name in a passport is what an organisation calls
itself.

`POST /v1/passports/check` answers whether a passport is admitted, and
why not. In order:

1. it can be read, and holds only what a passport holds
2. the signature is good, by a key this server has signed with
3. it has not run out, and is not dated in the future
4. it was made for the place it is shown at
5. its holder can still act, **as it is now**: the agent is active and its
   organisation's kill switch is off
6. this organisation admits passports, and lists that organisation

Step 5 is what being on one server buys. A passport is a signed statement
from the past, but the check reads the present, so an agent its own side
stopped is refused at the next check, not when the passport runs out. It
crosses tenants, so it goes through one function that answers those two
facts and nothing more.

The first time a passport is shown, the admitting side records it:
`passport.presented`, with the organisation, the agent and the answer. A
passport whose signature fails leaves no record, because what it says
about itself cannot be believed.

### The gateway

`listen.passports` in the gateway's config names the audience and one of
the organisation's own registered agents. A caller that sends a passport
in place of a key is shown to Riskbound. If admitted, it gets a session
and acts as that local agent, so the organisation's policy, limits, run
controls and record apply to it as to any agent of its own.

The gateway asks again at each key check, and closes the session when the
passport runs out or stops being admitted. A newer passport of the same
agent keeps the session. Another agent's does not. A session opened on a
passport never fails open.

### The policy decides

A passport gets an agent to the gateway. It decides no action. Each
decision made in such a session carries the passport. The API checks it
again, hands it to the policy as `context.passport`, and writes the
organisation and agent it came from into the decision's event.

    forbid (principal == Agent::"visitors", action, resource)
    when { !context.passport.present };

    forbid (principal == Agent::"visitors", action, resource)
    when { context.passport.present && !context.passport.attack_test_holds };

`context.passport` is always there. With no passport, `present` is false,
the texts are empty and the numbers are zero.

An action that names a passport which does not check out is blocked,
whatever the policy says, with the reason (`passport_expired`,
`passport_holder_stopped`, and so on).

## Limits, said plainly

- **Both sides must be on the same Riskbound server.** The check uses the
  server's own keys and reads the holder's live state. A passport from
  another server is refused as signed by an unknown key. Trusting another
  server's keys is a later decision.
- **A passport states facts, not behaviour.** It says a policy is live and
  what the last test found. It does not say the agent's code asks
  Riskbound before every action, and it promises nothing about the next
  action. It is not a certification.
- **The name is not verified.** Riskbound does not check that an
  organisation is who it says it is. The id is what the admitting side
  trusts, and it must get it from the other side directly.
- **A passport is a bearer token for minutes.** Whoever holds it can show
  it at the place it was made for until it runs out. It works nowhere
  else. The place it is shown to could show it to itself, and to nobody
  else.
- **`keyBound: false` means any key of the organisation could have asked.**
  Only a passport asked for with the agent's own bound key says the agent
  asked. A policy can require it.
- **The record counts what was checked.** Thirty days of allowed and
  blocked actions say what the agent asked Riskbound, not what it did
  without asking.
- **Admitted agents share one local agent.** The decision's event says
  which organisation and agent each action came from, but a daily cap or a
  rate limit on that local agent is shared by all of them.
- **A stopped holder is cut off at the next check,** which is the next
  action, or within the gateway's key check interval for an idle session.
  A call already running is not undone.

## Consequences

- Migration 0038 adds `tenants.passport_org_id`, `tenants.admit_passports`,
  `admitted_orgs`, `passports_seen`, and one function that crosses tenants.
- Three event types: `passport.issued`, `passport.presented`,
  `passport.admission_changed`.
- `context.passport` is a new reserved part of the policy context, so a
  policy param named `passport` is replaced by it. The simulator, replay
  and the attack test see "no passport".
- `POST /v1/decisions` takes `passport`. The TypeScript SDK's `guard` takes
  it as an option, and the Python SDK's the same.
- A Passports page in the dashboard: the organisation's id, what a passport
  says about each agent, the list of admitted organisations, and the
  passports shown.
