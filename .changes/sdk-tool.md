---
type: added
area: sdk
---

`riskbound.tool(name, options, fn)` wraps the function of an agent framework's tool so it asks Riskbound before it runs. When the action may not run, the tool answers with a sentence for the model and does not throw. A rejected request, such as a bad key, is still thrown.
