---
type: added
area: sdk-python
---

`client.tool(name, agent=...)` is a decorator that makes a tool function ask Riskbound first. Put it under your framework's own, such as `@function_tool` or `@tool`. A refusal comes back as a sentence for the model. Run under the OpenAI Agents SDK and LangChain.
