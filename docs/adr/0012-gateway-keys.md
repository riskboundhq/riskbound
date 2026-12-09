# ADR 0012: Gateway keys

Date: 2026-12-02. Status: accepted.

## Context

Requests carry `via` (`sdk` or `gateway`) and the risk score gives up to 20
of the 100 controls points for traffic through the gateway (ADR 0010).
Until now `via` was whatever the client sent. Any agent key could send
`via: "gateway"` and raise its own score, though nothing stood between it
and its tools. ADR 0010 listed this as a known gap.

The gateway used the agent's own key to ask for decisions (ADR 0006), so
the backend could not tell a gateway from an agent.

## Decision

### A third key role

`api_keys.role` can be `gateway`, next to `agent` and `admin`. A gateway key
is bound to a fixed list of agents in `gateway_key_agents`. An admin makes
one with `POST /v1/gateway-keys` (`name`, `agents`), lists them with
`GET /v1/gateway-keys` and revokes one with `POST /v1/gateway-keys/:id/revoke`.
Every agent named must be registered. The key is shown once.

The list never changes. To change it, make a new key and revoke the old one.
Making and revoking a key are events (`gateway_key.created`,
`gateway_key.revoked`), because they change what the evidence trusts.

A gateway key may call the routes any key may call: decide, read a
decision, report a result, and `GET /v1/auth/key`, which also returns its
agents. Every admin route refuses it.

### What a gateway key may do

- **Decide only for its agents.** A request for any other agent name is
  refused with 403 (`agent_not_bound`) and nothing is recorded. The agent
  named did not ask, so a decision under its name would be wrong evidence.
- **See only its agents' decisions.** Reading or reporting on a decision of
  another agent answers 404, the same as a decision that does not exist.
  That includes a repeat of another agent's idempotency key.
- **Always counts as the gateway.** Its decisions are stored with
  `via = 'gateway'` and `gateway_key_id` set to the key, whatever the body
  says.

### An agent key that says it is the gateway

It is **blocked and recorded**, with the reason `via_not_trusted`. The same
holds for an admin key, and for any caller that is not a gateway key. The
policy is not evaluated and the limits are not touched.

The other choice was to record the request as SDK traffic and let it run.
That does not fail closed. The request carries a false claim, and the
client either lies or is set up wrong. We cannot tell which, and a decision
that cannot reach a clear allow is a block (ADR 0003). A block also leaves a
mark: the decision and its `decision.made` event (with `claimed_via:
"gateway"`) are in the log, Watch shows it under Failures as a control
block, and it counts against robustness. Recording it as SDK would hide the
lie. A plain 400 or 403 with nothing recorded would also refuse it, but
would leave no evidence of the attempt.

A request that says `sdk`, or nothing, is unchanged. `sdk` is still the
client's word and earns no points.

### Watch reads only the trusted field

`decisions.gateway_key_id` is set from the key that asked, never from the
body. Watch counts a decision as gateway traffic only when it is set.
`decisions.via` agrees with it: a check constraint refuses `via = 'gateway'`
without a `gateway_key_id`.

### Earlier rows

Migration 0006 sets `via` to null on earlier rows that said `gateway`. Those
claims were never proven, so they now count as direct calls. `decisions` is a
read model, so this is allowed. The events keep what the client said; a
rebuild from events must treat `via: "gateway"` as proven only when the
payload has a `gateway_key_id`. New `decision.made` events carry `via` (as
stored), `gateway_key_id` and `claimed_via` (as sent).

The scoring method stays `v1`: no weight or threshold changed. Scores saved
before this change may include unproven gateway traffic.

### The gateway

The gateway reads its own gateway key from `riskbound.apiKeyEnv` (default
`RISKBOUND_API_KEY`), over stdio and over HTTP, and makes every decision with
it.

- **At start-up** it asks `GET /v1/auth/key` about its key. It refuses to
  start unless the answer is a clear yes: live, role `gateway`, and bound to
  every agent its config names. An agent key left over from before is
  caught here, with a message that says so.
- **Over HTTP** the per-agent Bearer flow from ADR 0006 stays. Each client
  sends its own agent key. Its hash must be in `listen.agents`, it must be
  live, and the entry's agent name is the one used. The agent key now only
  says who is calling. Before a session opens the gateway checks both keys.
  A revoked agent key gets 401. An agent key from another tenant than the
  gateway key gets 401. If the gateway key fails, or is not bound to that
  agent, the session is refused with 503. On every key check interval the
  gateway key is checked again, and if it fails every session closes.

## Why

- **Trust comes from the key, not the body.** The tenant already comes from
  the key (CLAUDE.md). The channel now does too.
- **Binding limits a stolen gateway key.** It can act only as the agents an
  admin chose, not as every agent of the tenant. Agent keys stay tenant-wide,
  as before (until ADR 0034).
- **The agent never holds the gateway key.** It lives in the gateway's
  environment next to the tool credentials, which is the same condition the
  gateway already needs to be a control (ADR 0006).

## Consequences

- Every gateway deployment needs a gateway key. One running with an agent
  key will not start. Every checked call it made would have been blocked.
- A gateway key request costs one more small query, to load its agents.
- Rotating a gateway key, or adding an agent to it, means a new key, a
  config or environment change on the gateway, and a restart.
- A stolen gateway key can act as any agent it is bound to and earn gateway
  credit for it. Keep the key in the gateway's environment only and bind it
  narrowly.
- Agent keys are still per tenant, not per agent. An agent key can still ask
  for decisions under any agent name of its tenant, without gateway credit.
  Binding agent keys to agents is separate work. Done since: ADR 0034 binds
  an agent key to its agents when it is made, and lets an organisation
  refuse keys that are bound to none.
