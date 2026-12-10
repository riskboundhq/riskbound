---
type: added
area: api
---

Record what a failure cost: `POST /v1/losses` ties a loss to the decision it came from, or says the action was never checked, with the amount lost and what came back. `GET /v1/losses/figures` adds them up beside the money moved. Losses are what you record yourself and are not audited (ADR 0043).
