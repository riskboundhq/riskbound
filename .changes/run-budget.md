---
type: added
area: api
---

A budget for one run of an agent: a limit on actions, spend or minutes, set
on the agent. Over it, the run's next action is blocked and an alert opens;
the agent's other runs go on. Only actions that name their run are counted,
and the run id comes from the caller.
