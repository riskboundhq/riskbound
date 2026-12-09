---
type: added
area: api
---

On a hosted service, an alert can reach the organisation by email. Where
the operator has set a receiver for its notices, each raised alert is handed
to it with the organisation's name and contact address, and the receiver
sends the email. The API still sends no email itself, and a self-hosted
server with no receiver behaves as before.
