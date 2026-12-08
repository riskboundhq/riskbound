---
type: added
area: api
---

Policy replay. Before a policy goes live, see what it would have decided for the actions your agents really asked for: in the dashboard under the policy editor and on a stored version's page, with `riskbound policy replay <file>`, or `POST /v1/policies/replay`. It records nothing. A long replay is cut short and says so.
