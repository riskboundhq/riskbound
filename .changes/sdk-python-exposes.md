---
type: added
area: sdk-python
---

`guard()` and the `tool` decorator take `exposes`: what the tool reaches outside your organisation (`customer`, `public`, `money`, `data`). A policy reads it as `context.exposure`. Left out, Riskbound reads it from the tool's name, which is a guess.
