---
type: added
area: api
---

An agent key can be bound to its agent: `POST /v1/keys` takes `agents`. A bound key can ask, report and trace for those agents only, and cannot read another agent's decisions. A key made without `agents` may still name any agent, as before.
