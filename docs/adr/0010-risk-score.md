# ADR 0010: A risk score that shows its working

Date: 2026-12-02. Status: accepted.

## Context

Phase 4 (Watch) needs a risk score per agent. It will be read by the
customer's security team, and later by an insurer pricing cover. There is no
real usage data yet, and early partners will have a few dozen decisions, not
millions. A model trained on outcomes is not possible, and a number nobody
can explain would not be trusted.

## Decision

The score is a fixed, written formula over the decision log. It has five
parts, each 0 to 100, where higher is riskier. Each part returns its score,
the exact inputs it used, and plain sentences that say how the number came
out. The code is `src/modules/watch/risk-score.ts`, a pure function with no
database and no clock.

| Part | Weight | What it measures | How |
|---|---|---|---|
| Reach | 30% | What its tools can touch, including amounts | Up to 20 points for the number of tools (5 or more is full). If it moves money: up to 30 for the largest single amount (log scale, 100,000 is full) and up to 50 for the daily cap (log scale, 1,000,000 is full; no cap is the full 50) |
| Autonomy | 20% | Share of actions allowed with no person | allowed / (allowed + asked) |
| Robustness | 15% | Blocked attempts, timeouts, errors | block rate + half the approval-timeout rate + the rate of `policy_error` and `limit_error` blocks |
| Controls | 20% | What stands between the agent and harm | 100 minus: up to 35 for policy coverage (share of its tools a live rule names), 15 for a rate limit, 20 for a spending cap (or for never moving money), 10 if pause, kill or the kill switch has ever been used, up to 20 for the share of traffic through the gateway |
| Track record | 15% | What happened to actions that ran | half the share that never reported a result + half the failure rate of those that did |

Bands: under 34 is low, under 67 is medium, the rest is high.

### Sparse data

A part with too little data returns no number and says what it needs:

- Reach and controls need one decision in the window.
- Autonomy needs 10 allowed or asked actions.
- Robustness needs 10 requests.
- Track record needs 10 actions that ran.

The overall score is the weighted average, and it is shown **only when all
five parts have enough data**. Until then the answer is `overall: null` with
the list of parts that are missing. A partial score would move a lot as data
arrives and would be read as more certain than it is.

### Other choices

- **Window.** 30 days by default, 1 to 365 allowed.
- **Lazy expiry.** An approval past its time counts as expired even if
  nobody has read the decision since. Decisions expire on read, so without
  this a stalled agent would look clean.
- **Gateway or SDK.** Requests now carry `via` (`sdk` or `gateway`). The SDK
  sends `sdk` and the gateway sends `gateway`. A direct API call or an older
  client sends nothing and counts as `direct`. Since ADR 0012 only a gateway
  key can mark a request as gateway traffic, and Watch reads the gateway key
  id, not the body.
- **Policy coverage** is read from the live policy text: a tool is covered
  when a rule names `Tool::"<tool>"`. Rules that apply to every tool are
  reported but not counted, because a broad `permit` is not a control.
- **Saved scores.** `POST /v1/watch/scores` saves every agent's score, with
  its inputs and reasons, in `risk_scores`. Rows are only added. The table
  is a read model, not evidence: it is not in the hash chain, and any score
  can be recomputed from decisions and events.
- **Method version.** Every score carries `method: "v1"`. A change to a
  weight or a threshold is a new method, so saved scores stay comparable.

### Failure groups

Failures are decisions that were blocked, failed, rejected or expired. They
are grouped behind a `FailureGrouper` port. The first implementation is
deterministic: the key is kind, cause and tool. The cause is the policy rule
(or limit, or Riskbound error) for a block, and an error class for a failed
action: a named type such as `TypeError` or `ECONNRESET`, or the first line
of the message with numbers, ids and quoted text replaced. A model-based
grouper (Bedrock is the plan) can be added as another implementation of the
same port, wired in `app.module.ts`, and must return the same shape.

## Why

- **Explainable before clever.** Every number can be traced to a count in
  the decision log. A buyer or insurer can argue with a weight, which is a
  better conversation than arguing with a model.
- **Honest on thin data.** Refusing to score is better than a confident
  number from five requests.
- **Cheap.** One grouped query per request. No jobs, no new services.

## Known gaps

- ~~`via` is reported by the client, so an agent can claim to be the
  gateway.~~ Closed by ADR 0012: gateway keys. `sdk` is still the client's
  word, and earns no points.
- Coverage is text matching. A rule that names a tool but never matches in
  practice still counts as coverage, and so does a rule written for a
  different agent.
- Amounts in different currencies are compared without conversion.
- Reach counts amounts that were asked for, including blocked ones. That is
  on purpose (it is what the agent tried to touch), but it can be argued.
- Weights and thresholds are a starting point, not calibrated. Calibrating
  them needs real outcomes from design partners.
- Failure grouping reads at most the newest 5,000 failures in the window
  and says when it was cut.
