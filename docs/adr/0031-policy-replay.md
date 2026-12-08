# 0031: Replay a policy against what really happened

Date: 2026-12-09. Status: accepted.

## Context

Changing a live policy is the riskiest routine thing a customer does with
Riskbound. A rule that is a little too tight sends hundreds of ordinary
actions to people. A rule that is a little too loose lets through what the
last one stopped. The person making the change cannot see either before
it is live.

The simulator (`POST /v1/policies/simulate`) answers "what would this
draft do with this one request". The person has to think of the request.
The requests that matter are the ones they did not think of.

The answer is already in the database. Every decision is stored with what
the agent asked for and what the policy was told about it.

## Decision

Add policy replay. It takes a draft, or a stored version, and evaluates it
against the decisions of the last days, one by one, giving the policy what
it was given the first time. It reports what would have been decided
differently.

`POST /v1/policies/replay` with `source` (a draft) or `version` (a stored
one), `days` (1 to 90, 7 by default), and optionally `agent` and `tool`.

### It reads and never writes

A replay changes no decision, writes no event and makes nothing live. So,
like the simulator, anyone who may read the dashboard may run one. It is
not on the path of a live decision and no decision reads its result.

### What the policy is given

The same context the live path builds, from the record:

| Context | Where it comes from |
|---|---|
| The params, `tool`, `agent` | The stored decision |
| `screening` | What screening found then, from the decision's record. This includes findings in text the caller sent to be screened, which the params alone would not show |
| `behaviour` | What the behaviour model said then, from the decision's record. Not what it would say today |
| `spent_today_minor` | Worked out from the decisions of that agent on that day, up to that moment |
| Whether a dry run could be offered | Recorded on each decision from this release on (`decisions.dry_run_supported`) |

Behaviour and screening are read from the record on purpose. The question
is "what would this policy have decided then", and the model has learned
more since.

### What is not replayed

A decision the policy never saw: the kill switch, a paused or unknown
agent, a rate limit, the daily cap, a gateway claim that was not trusted.
Those answer before the policy and would again, whatever the policy says.
They are counted and left out.

A decision blocked because no policy was live, or no rule matched, is
replayed. A new policy can change those.

### What it reports

Counts first: how many were replayed, how many would change, and how they
would move (`allow` to `ask_human`, and so on), with the candidate's rules
behind the changes. Then up to 50 changed decisions, newest first, by id,
agent, tool, amount, and outcome then and now. The params are not copied
into the answer; the id leads to the full decision.

A candidate that cannot be evaluated for a decision, usually because a
rule reads a param the action did not send, counts as a block and as an
error, which is what the live path does.

### It must not slow live decisions

One evaluation takes from under a millisecond for a three-rule policy to
about 10 ms for a hundred rules, and the API is one process (ADR 0008). A
replay of 2,000 decisions could hold that process for many seconds.

So a replay:

- gives way to other work after every single evaluation, so a live
  decision waits for at most one of them
- stops after 4 seconds of evaluating, and says how many decisions it did
  not reach
- reads at most the newest 2,000 decisions, and says when there were more
- runs one at a time for an organisation, and six times a minute

Newest first, so what is cut is the oldest.

### Where it shows

- The dashboard: under the policy editor, for the draft being written, and
  on the page of a stored version that is not live, next to Make live.
- The CLI: `riskbound policy replay <file>`, with `--fail-on-change` so a
  pipeline can stop a policy that changes more than its author meant.

## Consequences

- A person sees the effect of a change on real traffic before making it.
  This is the check to run before Make live.
- It shows what a policy would have decided. It cannot show what would
  have happened next: an action that would have been blocked did run, and
  what the agent did afterwards might have been different.
- `spent_today_minor` is worked out from the records as they stand now. A
  request that was waiting for a person then, and was later refused,
  counted then and does not count in the replay.
- For decisions made before this release, Riskbound did not record whether
  the caller could do a dry run. They are replayed as if it could not,
  unless a dry run is what they got. The answer says how many.
- A replay is cut short on a large policy or a busy organisation. The
  answer always says so. Narrowing by agent, tool or days is the way round
  it for now.
- A replay uses the API's own processor. On a busy server it makes live
  decisions a little slower while it runs, by up to one evaluation each.

## Alternatives

- **Evaluate in a worker thread or a job.** It would take the work off the
  process that answers decisions, and lift the time limit. It is the right
  next step when replays get cut short in practice. It needs the policy
  engine loaded a second time and a way to hand results back, which is
  more than a first version should carry.
- **Store the whole policy context on every decision.** Replay would then
  be exact, with nothing worked out. It would also write a copy of every
  context into the signed event, for ever, to make a feature a little more
  precise. One boolean was the only thing missing that could not be
  derived.
- **Ask the behaviour model again.** It would answer with what it knows
  now, which is a different question.
- **Sample at random when there is too much.** A sample gives better
  counts across a long window. Newest first is easier to explain, and the
  newest decisions are the ones most like tomorrow's.
