# ee/: Enterprise code

Code in this folder is not open source. It is under the commercial license
in `ee/LICENSE`, not the Apache License that covers the rest of the repo.
Using it needs a commercial agreement.

`EDITIONS.md` at the root lists which features belong to the Enterprise
and Cloud editions. `docs/adr/0018-open-core-editions.md` says how the split
works.

## What is here

| Folder | What |
|---|---|
| `src/index.ts` | `createEnterpriseEdition()`: the controllers and services, and the Community ports they fill |
| `src/sso/` | Single sign-on for the dashboard with OpenID Connect or SAML 2.0, and roles for people (ADR 0016) |
| `src/evidence/` | The AWS KMS signer for evidence (ADR 0007) |
| `src/sealing/` | Sealing evidence to S3 Object Lock or a local directory (ADR 0009) |
| `src/insure/` | Exposure, the risk price and the insurer pack (ADR 0014). Cover, claims and the claim file (ADR 0044) |
| `src/db/schema.ts` | Drizzle definitions of the tables only these features use. Their migrations stay in `drizzle/` |
| `scripts/mock-oidc-provider.ts`, `scripts/mock-saml-idp.ts` | Local identity providers for trying SSO. Test users only |
| `test/` | Their tests. `npm test` at the root runs them with the rest |
| `dashboard/` | The SSO, Insure and Cover pages. `dashboard/scripts/ee-overlay.mjs` copies them into the dashboard before a build |

## How it loads

The server loads `src/index.ts` only through `src/edition/load-edition.ts`,
and only when the edition gate allows it. The gate is a
signed licence in `RISKBOUND_LICENSE` (`src/edition/edition-gate.ts`,
`docs/adr/0020`); `RISKBOUND_EE=1` works only outside production.
`scripts/issue-licence.ts` issues licences with the vendor's private key.

## Rules for code in ee/

- Code outside `ee/` must never import from `ee/`. Community must build,
  test and run with this folder deleted.
- Code in `ee/` may import from the rest of the repo.
- An Enterprise feature plugs in through a port that Community defines,
  the same way external systems do today (`RateLimiter`,
  `ApprovalNotifier`). Community ships a plain implementation of the port
  that fails closed: `DASHBOARD_SSO` (no sessions), `KMS_SIGNER` (none, so
  `EVIDENCE_SIGNER=kms` stops the boot) and `EVIDENCE_SEALING` (none, so any
  sealer stops the boot).
- Dashboard files go only under a route group named `(ee)`, `lib/ee/` or
  `components/ee/`. The overlay script refuses anything else.
- Tables: add the migration to `drizzle/` as usual, with
  `riskbound_secure_tenant_table`, and the Drizzle definition to
  `src/db/schema.ts` here. Community code must not query it.
- The coding rules in `CONTRIBUTING.md` apply here too.

Outside contributions to `ee/` are not accepted for now.
