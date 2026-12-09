# Threat model: the control plane itself

Riskbound sits in front of actions that move money. If it can be bypassed,
fooled or taken down, it makes things worse. This lists what can go wrong and
what Phase 1 does about it.

## What we protect

1. The decision: an action must not run unless policy allowed it.
2. The record: what was decided must not be changed afterwards.
3. Tenant separation: one customer must never see or affect another.
4. Availability: when Riskbound is down, actions stop. They do not run unchecked.

## Threats and controls

| # | Threat | Control in Phase 1 | Gap, and when it closes |
|---|---|---|---|
| 1 | The agent skips the guard and calls the tool directly | With the SDK: none, it is cooperative. With the gateway: the tool credentials live in the gateway, so the agent has no direct route | Holds only if the agent's environment really has no copy of the credentials |
| 2 | A prompt-injected agent lies about the amount | With the gateway: policy checks the real call's arguments, and those exact arguments are forwarded | With the SDK, policy still sees what the agent reports |
| 3 | A stolen agent key is used to request decisions | Keys are hashed at rest, scoped to one tenant, and revocable. An agent key cannot approve or change policy. A key bound to an agent (ADR 0034) can ask only as that agent | Key rotation and expiry: Phase 2 |
| 3a | One agent asks under another agent's name, to use its rules or limits, or reads and reports on its decisions | A key bound to its agent is refused when it names another (`agent_not_bound`), and another agent's decisions do not exist to it. The signed record says whether the name was proven by the key (`key_bound`) | A key made without agents may still name any agent, unless the organisation turns on "bound keys only". Binding proves which key asked, not which process holds it |
| 4 | An agent approves its own request | Approving needs an `admin` key. Agent keys are refused. In Slack, only Slack users an admin listed as approvers for the tenant can press Approve or Deny, only from the linked workspace, and only on a request Slack signed in the last five minutes. The event records the approver and the Slack user (ADR 0011). With SSO, a person signed in through the tenant's identity provider is recorded by issuer, subject, name and email, whatever the request says; a tenant can require it, and then an admin key cannot answer an approval (ADR 0016) | A Slack account or identity provider account that is taken over can approve. Without required SSO, an admin key holder can approve under any name |
| 4a | Agent text in a Slack message pings people or hides a link | Agent-supplied text is escaped (`&`, `<`, `>`) before it goes into Slack markup | - |
| 5 | Someone weakens the policy quietly | Policies are versioned and never edited in place. Activation is its own recorded step | Two-person change approval: Phase 4 |
| 6 | The decision log is edited after the fact | Events are append-only and hash-chained per tenant, so an edit breaks the chain. Phase 3: each event is signed at append time (ADR 0007), with a local key in the server's `.env` to start and KMS later (ADR 0008). Rehashing the chain no longer hides an edit, and an outside party can check an export with `scripts/verify-evidence.ts` and our public keys. Every public key that ever signed is kept (`signing_keys`), so events signed before a key rotation still verify, and each key only for events dated inside the period it was in use, give or take 15 minutes. Events must be in time order, so a retired key cannot backdate into its window. When sealing is on (`EVIDENCE_SEALER=s3`), every few minutes each tenant's new events are sealed to S3 Object Lock in compliance mode (ADR 0009), and verify compares the database with the seals: deleted or rewritten sealed events are caught, even by someone holding the signing key. Events from before signing are reported as unsigned | Sealing is optional and off by default. With the signing key in the server's `.env` (ADR 0008) and no seal off the server, someone with full access to the server can delete the newest events, or rewrite history and sign it again, and verify passes. Verify reports every event as unsealed in that case. With sealing on, events since the last seal (up to the seal interval, longer while the store is down) stay open to the same attack |
| 7 | Riskbound is unreachable | The SDK fails closed by default: no answer means no action | Production is one server with no standby (ADR 0008): its outage blocks every guarded action until it is restored. Managed Postgres and a second instance when a partner needs an availability promise |
| 8 | A slow backend stalls the agent | The SDK has a request timeout, then fails closed | Measured on a laptop (`benchmark.md`); not yet on the production server |
| 9 | Cross-tenant read or write | Every table has `tenant_id`; the tenant comes from the key, never from the request body. Row-level security in Postgres limits the API's database role to that tenant's rows, even for a query that forgets its filter, and the API cannot update or delete evidence (ADR 0015) | The three `SECURITY DEFINER` lookups that run before the tenant is known (ADR 0015). The owner role, used by migrations and backups, is not bound |
| 10 | Approval left pending forever | Approvals expire. An expired approval is a refusal | - |
| 11 | The same request is sent twice and both run | Idempotency key per decision; a repeat returns the first answer | - |
| 12 | A malformed policy takes down checks | Policies are parsed before they can be activated. With no valid active policy, the answer is `block` | - |
| 13 | Secrets in logs | Request params are stored in the decision record by design. API keys are never logged. Decision spans (OpenTelemetry) carry outcome, reasons, policy version, agent, tool and ids only, never params or keys, and export nowhere unless `OTEL_TRACES_EXPORTER=otlp`. A test checks spans for leaked params | Field-level redaction rules: Phase 3 |
| 14 | Sealing fails and nobody notices | A failed seal is logged, recorded per tenant (`evidence_seal_status`), shown in `GET /v1/events/seals` and in verify, marked on its span, and retried with backoff | No alert yet: someone has to watch the log or the status. An alarm on the `seal_failed` log line belongs in the deployment |
| 15 | Someone with bucket write access plants a seal object | Objects can be added but not changed or deleted. Verify lists every version under the tenant's prefix and fails on an object with no record or two versions with different content | Only the service role should have `s3:PutObject` on the bucket |
| 16 | An agent claims its requests came through the gateway, to raise its Watch score | Only a gateway key can mark a decision as made through the gateway, and only for the agents it is bound to. The decision stores the key's id, and a check constraint refuses a gateway mark without one. Any other key that sends `via: "gateway"` is blocked (`via_not_trusted`) and recorded. Watch reads the key id, never the body (ADR 0012) | A stolen gateway key can act as any agent it is bound to. Keep it in the gateway's environment only, bind it to as few agents as possible, and revoke it on suspicion |

## The two honest limits of Phase 1

Rows 1 and 2 are the important ones. An SDK guard only works when the agent
goes through it and tells the truth. That is acceptable for a first partner
who controls their own agent code. It is not acceptable as the end state,
which is why the gateway is Phase 2.

The gateway closes both for tools reached over MCP, on one condition: the
tool's credentials must be moved out of the agent's environment and into the
gateway's. A gateway next to an agent that still holds the payments key is a
suggestion, not a control.

## Fail-closed, stated once

Whenever Riskbound cannot reach a clear `allow`, the action does not run:
unknown agent, no policy, policy error, limit lookup error, expired approval,
backend unreachable. A tenant can choose fail-open per guard, and it is
recorded when they do.
