---
type: fixed
area: api
---

A check no longer gets slower as an agent's day gets longer. It used to add
up every earlier decision to find the day's spend and the last hour's
actions; the database now keeps running totals. On a laptop, a check for an
agent with 13,200 decisions in the last hour took a median of 5.1 ms, down
from 10.8 ms. The daily cap is enforced as before. Adds a migration.
