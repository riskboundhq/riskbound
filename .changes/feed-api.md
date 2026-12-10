---
type: added
area: api
---

A feed for security tools: `GET /v1/feed` gives the record in order as flat items with a category, a severity and a one-line summary, and nothing an action carried. A new key role, `feed`, reads it and nothing else. Alerts are now on the signed record when they open and when they are resolved (ADR 0042).
