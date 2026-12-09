# 0033: A budget for one run, and a way to stop one run

Date: 2026-12-09

## Context

Every limit so far is about the agent: actions a minute, spend a day, pause,
kill, and the kill switch for the whole organisation. An agent often does
many pieces of work at once, and each piece is a run. When one run goes
wrong, such as a loop that makes the same call again and again, the only way
to stop it was to stop the agent, and every other run with it.

The longer agents work without a person watching, the more the run is the
thing to control and not the single action.

Traces (ADR 0029) already carry a run id, and the SDK's run helper sends it
with each check. Until now the pipeline recorded it and never read it.

## Decision

Three things, all by run id.

**A budget for each run of an agent.** Three optional limits on the agent:
`run_max_actions`, `run_max_spend_minor` and `run_max_minutes`. Set them
when the agent is registered, or with `PUT /v1/agents/:key/run-budget`,
which records an `agent.run_budget_changed` event. Over a limit, the action
is blocked with `run_action_cap`, `run_spend_cap` or `run_time_cap`. A
budget of ten actions lets ten through and blocks the eleventh. Minutes are
counted from the run's first checked action. A change applies from the next
action, to runs already under way too.

**Stop one run.** `POST /v1/runs/:id/stop`, for an admin. Every later
action that names the run is blocked with `run_stopped`, before it uses any
of the agent's rate. The agent's other runs go on. The stop is recorded as
a `run.stopped` event with who and why. A run can be stopped before its
first action. A stopped run stays stopped: the agent begins a new one.
`GET /v1/runs/:id/control` shows what the run has used and whether it was
stopped.

**The policy can read the run.** `context.run` holds `known`, `actions`,
`spent_minor` and `minutes`: what this agent had used in the run before the
action being checked. So a policy can do what a hard limit cannot, such as
send a run to a person after fifty actions. Outside a run `known` is false
and the numbers are zero, so a rule can refuse an action that names no run.

Where the pipeline checks them: the stop comes right after the agent's own
status, and the budget right after the daily cap. A failure to read either
blocks with `limit_error`, as for the other limits.

### A run is counted from decisions, never from reported steps

ADR 0029 says a trace is a record and never an input, because steps are the
agent's own account and can be late or lost. That stays true. A run's totals
are counted from the decisions made in it, which Riskbound made itself.

The totals are kept the way ADR 0032 keeps an agent's: a table,
`run_totals`, one row for each agent in each run, kept by the same trigger
on `decisions`. A check reads one row by its key, so the cost does not grow
with the length of the run. That matters here more than anywhere: the run
that most needs its budget is the long one. Spend follows the same rule as
the daily cap. An action waiting for approval counts, and one that fails or
is refused stops counting.

Each agent in a run is counted on its own, against its own budget. A stop
applies to the whole run, whichever agents are in it.

### What the policy read is kept

The decision row and the signed `decision.made` event both hold the run's
numbers as the policy read them. A replay (ADR 0031) uses them, so it sees
what the real decision saw. The simulator takes them as an optional `run`.

### An alert

`run_limit_reached` is raised when an action is blocked by a run budget:
one open alert for each agent, kept current with the latest run. A stop
raises none, because a person did it.

### In the gateway, a run is a session

The gateway makes one run id for each session (one MCP session over HTTP,
or the process over stdio) and names it on every check. It does this
whether or not traces are on, and it keeps the same id if tracing is turned
off part way through, so a budget or a stop for the run always applies.

A trace holds at most 2,000 steps. A session with more tool calls than that
goes on in a new trace, named "part 2" and so on. Its decisions stay with
the session's run, which is the one a budget and a stop go by. In that
case the later decisions name no step, and the run's page shows them apart
from the steps.

Before 0.12.0 the gateway named a run only while it was tracing, and began
a new one every 1,500 steps. That was found in review before run controls
were released, and it is why this section exists.

## Limits, said plainly

- **The run id comes from the caller.** A budget holds an honest agent that
  loops. It does not hold an agent that sends a new run id with every
  action, or none at all. The per-agent limits and the kill switch are what
  hold that agent. A policy can refuse actions that name no run.
- **An action that names no run is not counted.** Budgets apply only where
  the SDK's run helper or the gateway is in use.
- **A new gateway session is a new run.** An agent that reconnects starts a
  new budget, as one that sends a new run id does.
- **Two checks at the same moment can both pass the last place in a
  budget.** The count is read before the decision is written, as the daily
  cap is. The run goes over by the number of calls in flight at once, not
  without bound.
- **Every checked action counts as an action**, whatever its outcome,
  blocked ones too.
- **A run that is quiet for seven days starts its count again.** Old rows
  are dropped as new runs begin. The time limit can be at most seven days
  for the same reason. A stop is kept for good.
- **Decisions made before this release hold no run numbers.** A replay
  treats them as made outside a run.
- **A stop is not passed to the agent.** The agent learns of it when its
  next action is blocked. Work between two checked actions is not
  interrupted.

## Consequences

- Migration 0030 adds three columns to `agents`, one to `decisions`, and
  the tables `run_totals` and `run_stops`. It replaces the trigger function
  from migration 0027 with one that keeps both sets of totals.
- The dashboard shows the budget on the Agents page, with a form to change
  it, and what a run has used on the run's page, with a Stop run button.
- `ADR 0029` is unchanged in what it says about steps. Its line that the
  pipeline never reads the run id no longer holds: the pipeline now reads
  the run id, and still never reads a step.
