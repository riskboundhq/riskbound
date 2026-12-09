---
type: security
area: deploy
---

The API and dashboard images no longer carry npm, npx, corepack or yarn,
which the server never ran. The gateway image keeps an up-to-date npm,
because a tool server can be started with `npx`. The library that reads
request bodies is updated past a flaw that could let one request stop the
API; we could not make it happen on our own stack.
