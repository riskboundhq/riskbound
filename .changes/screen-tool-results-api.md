---
type: added
area: api
---

What a tool sends back can be screened before the agent reads it: `POST /v1/results/check`. A rule that names `Action::"receive"` decides whether a result is delivered or withheld, and with no such rule it is delivered. Rules about actions are not asked, so an existing policy behaves as before. Findings go to the evidence log and can raise an alert. Fixed patterns only (ADR 0037).
