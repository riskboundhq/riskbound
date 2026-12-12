# Riskbound editions

Riskbound comes in two editions.

- **Community** is free and open source under the Apache License 2.0. You
  can run it, change it and ship it, in production, at no cost.
- **Enterprise and Cloud** are commercial. Enterprise is extra features you
  run yourself. Cloud is Riskbound run for you as a hosted service.

Community is a complete product, not a trial. One team can put its agents
behind Riskbound, approve actions, watch them and keep signed evidence
without paying anything.

## What is in each edition

| Feature | Community (Apache 2.0) | Enterprise or Cloud (commercial) |
|---|---|---|
| **Control.** Policy checks in Cedar, the four outcomes (allow, ask a person, dry run, block), approvals, rate limits, spending caps, pause and kill per agent, the tenant kill switch | Yes | Yes |
| **Watch.** Agent inventory, risk score, failure groups | Yes | Yes |
| **Evidence.** The append-only, hash-chained event log, signed with a local key, with verify and export | Yes | Yes |
| **The MCP gateway** | Yes | Yes |
| **The SDKs** (TypeScript and Python) | Yes | Yes |
| **The dashboard** | Yes | Yes |
| **The CLI** | Yes | Yes |
| **The coding-agent hook** for Claude Code (`riskbound hook`) | Yes | Yes |
| **Content screening.** Secrets, personal data and injected wording in what an agent sends, reported to the policy | Yes | Yes |
| **Traces.** The steps of an agent run, tied to its decisions and sealed in the evidence log. No prompt or document text is held unless you turn storing on | Yes | Yes |
| **Standards.** Mappings to AI frameworks and signed standards packs | Yes | Yes |
| **Alerts and run controls.** A person is told when something needs a look; one run of an agent has a budget and a Stop | Yes | Yes |
| **Sign-in for people** with a password or a passkey, as a viewer, an approver or an admin | Yes | Yes |
| **Approved tools and bound keys.** An alert when a tool's definition changes, and keys that act for their own agent only | Yes | Yes |
| **The attack test,** with a signed report and a badge | Yes | Yes |
| **Riskbound Certified.** The standard `RB-1` and a signed certificate | Yes | Yes |
| **Incidents.** What went wrong, kept together and exported as one signed file | Yes | Yes |
| **Agent passports and requirements** | Yes | Yes |
| **Recorded losses** and a loss rate for each agent | Yes | Yes |
| **Row-level security** in Postgres, to keep many tenants apart in one database | Yes | Yes |
| **Hosted, multi-tenant service** | No | Yes |
| **Single sign-on** (OpenID Connect or SAML 2.0) for the dashboard, with viewer, approver and admin roles from your identity provider's groups | No | Yes |
| **KMS signing** of evidence, so the key never leaves a hardware module | No | Yes |
| **Sealing evidence** to S3 Object Lock (or a local directory), so no one can change it later | No | Yes |
| **Insure:** exposure, an indicative risk price and the signed insurer pack | No | Yes |
| **Cover and claims:** the terms of a guarantee agreed with a provider you name, a signed statement of the value guaranteed, and claims checked against the signed record with a signed claim file | No | Yes |
| **Insurance through partners** | No | Yes |
| **Support** with response times | No | Yes |

## How to tell which license covers a file

- Everything in this repository is under the Apache License 2.0
  (`LICENSE`), except the `ee/` folder.
- Everything in `ee/` is under the Riskbound Enterprise License in
  `ee/LICENSE`. You may read, run and change it for development, testing
  and evaluation for free. Production use needs a subscription and a
  licence key.

## Where the code is

| Feature | Backend | Dashboard | Tests |
|---|---|---|---|
| Single sign-on | `ee/src/sso` | `ee/dashboard/app/login/(ee)/sso`, `ee/dashboard/lib/ee/sso*.ts` | `ee/test/sso.spec.ts`, `ee/test/api.spec.ts` |
| KMS signing | `ee/src/evidence` | none | `ee/test/kms-signer.spec.ts` |
| Sealing evidence | `ee/src/sealing` | none (the evidence page shows seals when there are any) | `ee/test/sealing.spec.ts`, `ee/test/*sealing*.spec.ts`, `ee/test/s3-seal-store.minio.spec.ts` |
| Insure | `ee/src/insure` | `ee/dashboard/app/(console)/(ee)/insure`, `ee/dashboard/lib/ee/insure.ts` | `ee/test/insure.spec.ts`, `ee/test/api.spec.ts` |
| Cover and claims | `ee/src/insure` (`cover.service.ts`, `claims.service.ts`, `claim-file.ts`) | `ee/dashboard/app/(console)/(ee)/cover`, `ee/dashboard/lib/ee/cover.ts` | `ee/test/cover.spec.ts` |

Their tables (`sso_settings`, `user_sessions`, `evidence_seals`,
`evidence_seal_status`, `insure_covers`, `insure_claims`) are made by the migrations in `drizzle/`, like every
other table, so the migration history is one line whichever edition runs.
Their Drizzle definitions are in `ee/src/db/schema.ts`. Community code never
reads or writes them. See `docs/adr/0018-open-core-editions.md`.

## How Enterprise is turned on

- The code in `ee/` ships in this repository and in the API and dashboard
  images. It does nothing unless the server has a valid Enterprise licence
  in `RISKBOUND_LICENSE` (docs/adr/0020). An invalid or expired licence means
  Community. Outside production (`NODE_ENV` not `production`),
  `RISKBOUND_EE=1` also turns it on, for working on `ee/` locally.
- `GET /v1/edition` says which edition a server runs and its Enterprise
  features.
- On a Community server, Enterprise routes answer `402` with the code
  `enterprise_feature` and a message that names the feature. Settings that
  ask for an Enterprise feature (`EVIDENCE_SIGNER=kms`, `EVIDENCE_SEALER`
  other than `none`) stop the server at boot. Nothing runs half on.
- Enterprise turned on for a build without `ee/` also stops the server at boot.
- The dashboard builds the Enterprise pages in when `ee/dashboard` is there
  (`dashboard/scripts/ee-overlay.mjs`). The sign-in page offers SSO only when
  the backend runs it. The Insure page on a Community backend says Insure is
  Enterprise.

## Moving from Enterprise to Community

Turning Enterprise off keeps every table and row. SSO sessions stop
working, and a tenant that required SSO goes back to admin-key sign-in on
the dashboard, because Community does not read the SSO settings. Seals
already written stay in the bucket and in the database, but verify no
longer checks them. Turn Enterprise back on to check them again.

## Rules we keep

- Community never needs `ee/` to build, test or run. CI proves it on every
  push: one job deletes `ee/` and runs the backend and dashboard checks.
- Code outside `ee/` never imports from `ee/`. A test and the export
  script both check this.
- Security fixes go to Community as well as to Enterprise.
