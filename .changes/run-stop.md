---
type: added
area: api
---

Stop one run without stopping the agent: `POST /v1/runs/:id/stop`. Every
later action that names the run is blocked, and the stop is in the evidence
log. A stopped run stays stopped.
