---
type: added
area: api
---

Riskbound keeps the tools each agent is offered, by a hash of each definition, and which of them a person approved: `/v1/tools`. A tool that changes after approval is recorded and raises the alert `tool_changed`. An organisation can accept approved tools only, off by default. It covers tools behind the gateway, and approves a definition, not what the tool's code does (ADR 0038).
