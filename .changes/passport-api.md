---
type: added
area: api
---

A passport for an agent: `POST /v1/passports` signs a short statement of who runs it, the live policy, the last attack test and the last 30 days, made for one place. Another organisation on the same server can admit the agent on it: `POST /v1/passports/check`, and a policy reads it as `context.passport`. It states facts, not behaviour, and is not a certification (ADR 0041).
