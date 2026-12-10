---
type: added
area: api
---

The attack test tries a fixed pack of known attacks against your live policy and setup: `POST /v1/attack-tests`. It starts from actions the policy really allowed, changes one thing, and reports what got through, with the fix. It changes nothing and calls no tool. A report that holds can be shown at a public link, signed. It is a fixed list, not a proof, and not a certification (ADR 0039).
