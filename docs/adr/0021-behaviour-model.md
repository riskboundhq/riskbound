# 0021: A behaviour model learns each agent, and policy decides

Date: 2026-12-03. Status: accepted.

## Context

Riskbound checks each action against a written policy. A policy says what
is allowed in general: refunds up to a limit, emails to customers, viewer
access for a day. It cannot say what is normal for one particular agent:
that the support bot only ever refunds in dollars, during business hours,
in amounts under about $200, a few dozen times an hour.

An agent that drifts from its own normal is the early sign of most
failures: a prompt injected through a document, a changed upstream field,
a loop. A rule written in advance does not catch a pattern no one
anticipated. Watch already scores each agent and groups failures, but only
after the fact.

The temptation is a model that decides. That breaks what Riskbound is
for: every decision must be explainable, repeatable and checkable by an
outside party, and the check must fail closed.

## Decision

Add a behaviour model ("the brain"). It learns, per agent, what that
agent normally does, from the agent's own decisions. It never decides.
It describes each new action in terms the policy can read, and the policy
decides, as it does today.

### What it learns (the profile)

From the agent's accepted actions over the last 30 days (at most 5,000):
allowed by policy, approved by a person, or run. Blocked attempts never
become an agent's normal, or a compromised agent could teach the model
that its attacks are routine. Per agent, it learns:

- which tools it uses, and how often each;
- per tool, the parameter fields it sends, the values seen for short text
  fields with few distinct values (currency, region, role), and the
  amounts: median, 95th percentile and largest;
- the hours of the day it acts in (UTC);
- how many actions it takes in a busy hour (95th percentile).

The profile is statistics, not a trained neural network: every number in
it can be shown to a person and recomputed from the decision log. It needs
at least 20 decisions before it says anything ("learning"), and each
figure that rests on a sample needs its own minimum.

### What it says about an action (the assessment)

Before the policy runs, the action is compared with the profile. Each
difference is a signal with a code, a weight and a sentence:

| Signal | When | Weight |
|---|---|---|
| `novel_tool` | the agent has never used this tool | 60 |
| `rare_tool` | under 2% of its actions use this tool | 15 |
| `amount_above_max` | larger than any amount it has used for the tool | 35 |
| `amount_far_above_usual` | over 3x its 95th percentile | 45 |
| `amount_above_usual` | over its 95th percentile | 20 |
| `new_field` | a parameter field it has never sent to this tool | 20 |
| `new_value` | a value never seen for a field with few known values | 20 |
| `unusual_hour` | an hour it almost never acts in | 10 |
| `burst` | far more actions in the last hour than its busiest hours | 25 |

Only the strongest amount signal counts. The score is the sum, capped at
100: low below 30, medium below 60, high from 60.

### How it reaches a decision

The assessment goes into the policy context as `context.behaviour`:
`learned`, `available`, `score`, `band` and one boolean per signal. It is
always present, so a policy that reads it never errors. A policy decides
what to do with it, for example:

```cedar
// An action far from this agent's normal waits for a person.
@id("unusual-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { context.behaviour.score >= 60 };
```

Because the forbid is on `act` only, an action the policy would allow
asks a person instead, if an approval rule covers it, and is blocked
otherwise. Nothing changes for a tenant whose policy does not mention
`behaviour`.

### Fail closed, and never block on the brain

If the profile cannot be built or read, the assessment says
`available: false` with score 0, and the decision goes on. The brain is
input to a policy, not a control in itself; a policy that wants to stop
when the brain is down can say `context.behaviour.available == false`.
A broken model therefore never lets an action through that the policy
would block, and never blocks the tenant's agents on its own.

### Evidence

The assessment (method, score, signals) is stored on the decision and
written into the signed `decision.made` event, so an outside party can see
what the brain said at the moment of the decision, not what it would say
today.

### Learning from people

Approvals teach the model too. Where a person has approved the same kind
of action many times without a rejection, or always rejected it, the
model suggests a policy change as Cedar text, with the evidence behind it.
A suggestion is never applied on its own: a person reads it, tries it in
the policy simulator and saves it as a new policy version, as with any
policy.

## Consequences

- One indexed count query per decision (actions in the last hour) and a
  profile build every five minutes per agent and process. The profile is
  cached; the build reads at most 5,000 rows.
- The profile is per process, so two API instances may build it a few
  minutes apart. Each assessment records the profile's size and window.
- Statistics are the first method (`b1`). A learned model (embeddings of
  parameters, sequence models of tool use) can replace it later under a
  new method name, keeping the same signals and context shape, so
  policies keep working.
- Nothing leaves the deployment: the profile is built from the tenant's
  own decisions, inside its own database scope (row-level security).
