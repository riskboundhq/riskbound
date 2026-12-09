---
type: fixed
area: cli
---

The coding-agent hook no longer lets an action run under `RISKBOUND_FAIL_OPEN=1` when Riskbound refuses its key (401 or 403). Failing open is for when Riskbound cannot be reached, not for when it has said no.
