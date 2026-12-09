---
type: added
area: api
---

An organisation can refuse agent keys that are bound to no agent: `PUT /v1/keys/binding-rule`, or the Keys page. Off by default. Turning it on stops every unbound agent key at once, and the page says how many that is first.
