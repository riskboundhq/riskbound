---
type: added
area: gateway
---

The gateway has every tool's result checked before the agent reads it, read-only tools included. A withheld result is replaced by a message that says the tool was called. A result that cannot be checked is withheld. `results.check: false` turns it off. It adds one request for each tool call. Text only.
