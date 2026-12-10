---
type: added
area: api
---

People sign in to the dashboard as themselves, with a passkey, in every edition. An admin adds a person with a role (viewer, approver or admin), the person adds a passkey from a link that works once, and from then on what they approve or change is recorded under their name. An organisation can turn on "people only", which stops admin keys signing in to the dashboard, answering approvals and making keys. Needs `DASHBOARD_URL` set on the API. An admin key is still full power through the API, and a link is as safe as the way it reaches the person (ADR 0040).
