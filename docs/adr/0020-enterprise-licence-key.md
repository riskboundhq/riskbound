# 0020: A signed licence key turns on Enterprise

Date: 2026-12-02. Status: accepted. Replaces the switch described in ADR 0018.

## Context

ADR 0018 split the code into a Community core under Apache 2.0 and the
Enterprise features in `ee/` under a commercial licence. Until now one
environment variable, `RISKBOUND_EE=1`, turned Enterprise on. Once the
source is public, anyone could set it. Only `ee/LICENSE` stood in the way.

## Decision

The server turns Enterprise on only with a valid licence in
`RISKBOUND_LICENSE`.

- A licence is `rbl1.<payload>.<signature>`. The payload is base64url JSON:
  `v`, `kid`, `sub` (the customer), `edition` (`enterprise`), `features`,
  `iat` and `exp`. The signature is Ed25519 over `rbl1.<payload>`.
- It is checked offline at start-up against public keys shipped in
  `src/edition/licence.ts`, by key id. No network call, so air-gapped
  installs work.
- A licence that is malformed, signed by an unknown key, tampered with, not
  yet valid, expired, or for another edition decides Community, never
  Enterprise. The reason is logged; the licence itself never is.
- The private key that signs licences never enters the repository.
  `ee/scripts/issue-licence.ts` signs a licence with it and checks the result
  against the shipped keys before printing it.
- `RISKBOUND_EE=1` still turns Enterprise on, but only when `NODE_ENV` is not
  `production`, so contributors can work on `ee/` locally. Production images
  set `NODE_ENV=production`, where it is ignored and the log says a licence
  is needed.
- `features` is recorded and logged. Today every Enterprise feature loads
  together; per-feature licences can use it later without a format change.

Deploys pass an optional `RISKBOUND_LICENSE` secret through to the API. The
Enterprise end-to-end run uses a long-lived CI licence from the
`RISKBOUND_E2E_LICENSE` secret.

## Consequences

- A copy of the open source cannot run Enterprise in production by setting
  a variable. Someone determined can still edit the check, as with any
  source they can read; the commercial licence forbids it. The check makes
  the line clear, it is not DRM.
- Expiry stops Enterprise at the next restart, not mid-flight. A running
  server keeps its edition until it restarts.
- Rotating the signing key: add the new public key under a new `kid`, sign
  new licences with it, and keep the old key until its licences expire.
- Losing the private key means no new licences can be issued. It must be
  backed up somewhere safe.
