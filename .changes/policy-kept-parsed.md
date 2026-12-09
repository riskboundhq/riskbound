---
type: fixed
area: api
---

A check with a large policy is fast. The engine read the whole policy text
again for every question it asked, which took about 5 ms each time for 111
rules; it now reads a policy once and keeps it. On a laptop, a check with
111 rules took a median of 5.8 ms, down from 15.3 ms. Decisions are the same.
