# 0034: An agent key is bound to the agents it may act for

Date: 2026-12-09

## Context

An agent says who it is in the request: `"agent": "support-bot"`. The policy
decides for that name, the limits count against it, the risk score is kept
for it and the signed record names it.

Nothing checked the name. An agent key belonged to the organisation, not to
an agent. ADR 0012 bound gateway keys to agents and left this open ("Agent
keys are still per tenant, not per agent"), and ADR 0017 made agent keys
through the API with a name and no agent. So any agent key could:

- ask for a decision as any registered agent, and so spend another agent's
  limits, act under another agent's rules and write another agent's record;
- read any decision of the organisation by its id;
- report the result of any decision.

A review of the product on 2026-12-09 ranked this first. Every limit, score
and record depends on knowing which agent acted.

## Decision

**An agent key can be bound to one or more agents when it is made.**
`POST /v1/keys` with role `agent` takes `agents`, a list of registered
agent names. The list is fixed: a change is a new key and a revoke of the
old one, as for a gateway key. The binding is stored where a gateway key's
is (the table `gateway_key_agents`, which keeps its name) and is read with
the key on every request, never from the request.

**A bound key is held to its agents.**

- It may ask for a decision only for one of its agents. Naming any other is
  refused with `403 agent_not_bound`, before anything is decided or
  recorded, as for a gateway key.
- It may read a decision, and report its result, only for one of its
  agents. Any other decision does not exist to it (`404`). That holds for
  an answer replayed through an idempotency key too.
- It may send and end traces only for one of its agents.

Those are all the routes an agent key can call, apart from `GET
/v1/auth/key`, which now also says which agents a bound key is for.

**The record says whether the name was proven.** The signed `decision.made`
event carries `key_bound`: true when the request came with a gateway key or
a bound agent key, false when it came with a key that may name any agent.
A reader of the evidence can tell a proven name from a stated one.
`api_key.created` carries the key's agents.

**A key with no binding still works.** `agents` left out makes a key that
may name any agent, exactly as every agent key could before. Existing keys
are not touched and are never bound by guessing from their names. This is
deliberate: version 0.13.0 of the CLI, released the same day, and every
script that calls `POST /v1/keys` send no agents, and they must keep
working against a newer server.

**An organisation can refuse unbound keys.** `PUT /v1/keys/binding-rule`
with `bound_only: true` (admins; a button on the dashboard's Keys page).
From that moment an agent key bound to no agent is refused on every route
with `403 key_not_bound`, and a key cannot be made without its agents. The
change is the event `tenant.bound_keys_only_changed`, with how many live
keys it stopped. `GET /v1/keys/binding-rule` says whether the rule is on
and how many live agent keys are unbound, so an admin can see what turning
it on will stop.

**The rule is off by default, for every organisation.** We wanted it on for
new organisations. It is off because a new server can be met by an older
CLI or an older script on its first day, and a first run that fails on its
second command is worse than a rule an admin turns on. Everything that
makes a key the normal way now binds it: `riskbound keys create`,
`riskbound quickstart`, the coding-agent hook, the dashboard's first-run
step and its Keys form. So a new organisation ends up with bound keys
unless someone goes out of their way, and the Keys page shows any that are
not. Turning the rule on by default for new organisations is the next
step, once the CLI that binds keys has been out for a while.

## Limits, said plainly

- **With the rule off, the finding is only half closed.** A bound key
  cannot step outside its agent, but a key made without agents still can.
  An organisation is fully covered only once the rule is on.
- **Binding proves which key asked, not which process holds the key.** If
  two agents are given the same key, or a key leaks, the record still names
  the agent the key is bound to. One key for each agent, kept where only
  that agent can read it, is what makes the name mean something.
- **A key bound to several agents proves less.** It shows the caller was
  one of them. The dashboard and the CLI make a key for one agent.
- **An admin key is not held.** It may still ask for a decision under any
  agent name. It is for people and setup, and should not be in agent code.
- **The binding cannot be changed.** Moving an agent to a new key is a new
  key and a revoke.
- **Decisions made before this version carry no `key_bound`.** Treat a
  missing value as not proven.

## Consequences

- Migration 0032 adds `tenants.bound_keys_only` and remakes the key lookup
  function with two more answers. An API from before the migration reads
  the function's first four columns by name and keeps working during a
  deploy.
- The caller the guard hands on has `bound` and `boundKeysOnly`. One
  function, `agentsHeldTo`, answers "which agents is this caller held to"
  for decisions, results and traces, so the rule cannot drift between them.
- The quickstart guide registers the agent before making its key, because
  a key can only be bound to an agent that exists.
- ADR 0012's note that agent keys are per tenant, and ADR 0017's keys with
  no agent, are superseded by this for keys made with `agents`.
