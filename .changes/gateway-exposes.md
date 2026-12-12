---
type: added
area: gateway
---

A tool in the gateway's config takes `exposes`: what it reaches outside your organisation (`customer`, `public`, `money`, `data`). The gateway sends it with each call of that tool, and a policy reads it as `context.exposure`.
