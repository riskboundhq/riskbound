# Security policy

Riskbound sits in the path of actions that AI agents take, so we take
security reports seriously. Thank you for helping.

## Report a vulnerability privately

Email **hello@riskbound.ai** with "Security" in the subject line.

Please do not open a public issue, pull request or discussion for a
security problem.

Include what you can:

- what the problem is and what an attacker could do with it
- the component (API, SDK, Python SDK, gateway, dashboard, CLI)
- the version or commit
- steps to reproduce, or a proof of concept
- whether you want credit, and under what name

## What happens next

- We confirm we got your report within 3 working days.
- We tell you what we think of it within 10 working days.
- We keep you told while we fix it, and agree a disclosure date with you.
  We aim to fix and disclose within 90 days.
- We credit you in the release notes, unless you ask us not to.

## Scope

In scope: code in this repository, in every package, and the default
configuration it ships with.

Of special interest:

- any path where an action runs without a clear `allow` (Riskbound must
  fail closed)
- one tenant seeing or changing another tenant's data
- changing, deleting or forging evidence without the verify step noticing
- getting a key, secret or session token that should stay on the server

Out of scope: issues in third-party dependencies that are already public
(report those upstream), denial of service by sheer volume, and findings
from automated scanners with no shown impact.

The images are scanned on every pull request. `docs/image-scan.md` says
what the scan still reports and why.

## Supported versions

Before 1.0, only the latest release gets security fixes.

## Safe harbour

We will not take legal action against research done in good faith that
follows this policy, avoids harm to users and data, and gives us a fair
chance to fix the problem before it is public.
