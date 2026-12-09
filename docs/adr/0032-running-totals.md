# 0032: Running totals for each agent, kept by the database

Date: 2026-12-09

## Context

Every check needs two figures about the agent: what it has spent since the
start of the UTC day, for the daily cap and for the policy, and how many
actions it made in the last hour, for the behaviour model.

Both were added up from the `decisions` table on every check. The cost grew
with the agent's history. The benchmark showed it: after 13,200 decisions in
an hour a check took a median of 10.8 ms, against 4.9 ms for an agent with
none (`docs/benchmark.md`).

## Decision

One table, `agent_minutes`: a row for each agent and each minute it acted
in, holding the number of decisions made in that minute and the amount of
them that counts against the daily cap.

**The database keeps it.** A trigger on `decisions` adds to the row when a
decision is written and corrects it when a decision's status changes: an
action that fails, a request that is rejected or runs out of time stops
counting. The API only reads the table. We chose a trigger over updating the
totals in the code because a decision's status changes in four places today.
A fifth place that forgot the totals would let an agent past its cap, and
nothing would fail. With a trigger there is no such place.

**The figures are exact, not estimates.**

- Spend today is the sum of the rows since the start of the day. A day
  starts on a minute, so no row is split.
- The last hour starts in the middle of a minute. Whole minutes come from
  the rows. The part of a minute at the start is counted from the decisions
  themselves, which is never more than one minute of them.

A check reads at most 1,440 short rows for the spend and 60 for the hour,
however many decisions the agent has made.

**Old rows go.** When an agent's first decision of a new minute is written,
the trigger removes that agent's rows older than two days. No check reads
further back than the start of the day.

**Writers take turns in order.** The trigger takes the organisation's lock
before it touches the row: the same lock the evidence log takes a moment
later in the same transaction (ADR 0004). Without it, concurrent decisions
for one agent met on the totals row, where Postgres does not serve waiters
in order, and the slowest calls under load got about half again slower.

**Existing decisions.** The migration locks `decisions`, fills the table
from the last two days, then adds the trigger, all in one transaction. A
decision written by the old code while the migration runs waits for it and
is then counted by the trigger.

## Consequences

- A check costs the same for an agent's first action and its
  ten-thousandth: 5.1 ms after 13,200 decisions, 5.3 ms after none.
- Each decision does one more small write, inside the turn it already
  takes. Throughput for one organisation is unchanged, about 300 a second
  on a laptop.
- Logic lives in the database. The list of statuses that count against the
  cap is written twice: `COUNTED` in `src/modules/limits/spend.ts` and
  `riskbound_spend_counts` in the migration. A test holds them equal.
- The trigger runs as the table owner, because it must work whoever changed
  the decision and the API may not delete. It reads nothing and writes only
  the rows of the decision's own organisation and agent.
- Changing a decision's amount, agent or time after it is written is not
  followed by the totals. Nothing does that, and nothing should.
- The slow sum stays in the code as `spentTodayFromDecisions`, for tests
  only. `test/agent-minutes.spec.ts` holds the totals against it through
  every way a decision can end.
- Policy replay still works out past spend from the decisions themselves.
  It reads history, where the totals are gone after two days.
