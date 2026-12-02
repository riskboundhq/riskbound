# Open-source publish checklist

What was checked before Riskbound goes public under Apache 2.0, what was
found, and how each finding is handled. Phase 0 of the open-source plan.
Last run: 2026-12-02.

The public repository is made by `scripts/export-public.sh`: a fresh
repository with one commit and no history. The private repository's
history never goes public. That is why history-only findings below are
handled by "not exported".

## How to publish (when the time comes)

1. Work through **Open before launch** at the end of this page.
2. Commit everything on `main` in the private repo.
3. Run the export into an empty folder outside the repo:

   ```bash
   scripts/export-public.sh ../riskbound-public
   ```

   It must end with "The export ... is clean". It needs `gitleaks` and,
   for the full check, the untracked `ops/denylist.txt`. It also checks
   that `ee/` is exported unchanged with `ee/LICENSE`, that `NOTICE` names
   the `ee/` exception, and that no file outside `ee/` imports from it.
4. Read the export's `git show --stat` once by eye.
5. Only then push it to the new organisation's repository, still private.
6. Make it public on launch day.

## How the scan was done

- **gitleaks 8.30.1** on the working tree (`gitleaks dir`) and on the full
  history, all 48 commits on every ref (`gitleaks git`).
- **By hand**, with `git grep` over the tree and over every commit, for the
  AWS account id, the server IP, the AWS profile name, the other
  product's name, the unrelated instance name, home-folder paths, personal
  names and emails, temporary work and session paths, AWS keys and ARNs, IP
  addresses, 12-digit numbers, URLs and email addresses of any kind.
- **Every `CLAUDE.md`** read in full (root, `sdk/`, `sdk-python/`,
  `gateway/`, `dashboard/`).
- **Image metadata** in the two tracked images.
- **Dependency licenses** from every `package-lock.json`.

The exact internal strings are not repeated on this page, because this
page is public. They are in the untracked `ops/denylist.txt`, which the
export script checks against.

## Findings

### Secrets (gitleaks)

| # | Finding | Where | Handling |
|---|---|---|---|
| S1 | `generic-api-key`: `keySpec: 'ECC_NIST_EDWARDS25519'` and two more lines | `ee/test/kms-signer.spec.ts` (was `test/evidence.spec.ts`), tree and history | False positive. An AWS KMS key spec name in a test. Allowlisted in `.gitleaks.toml` by exact value |
| S2 | `generic-api-key`: `idempotencyKey: 'ord_2291-refund'`, two lines | `sdk/test/guard.spec.ts`, tree and history | False positive. A test idempotency key. Allowlisted in `.gitleaks.toml` by exact value |

No real secret was found in the tree or in any commit. With
`.gitleaks.toml`, both scans report no leaks.

### Internal details in the tree

| # | Finding | Where it was | Handling |
|---|---|---|---|
| T1 | The Riskbound AWS account id | `CLAUDE.md`, `docs/deployment.md`, `docs/adr/0008` | Removed. Kept in `ops/README.md` (untracked) |
| T2 | The production server's static IP | `CLAUDE.md`, `docs/deployment.md` (table and SSH line) | Removed. Kept in `ops/README.md` |
| T3 | The local AWS CLI profile name and the IAM user name | `CLAUDE.md`, `docs/deployment.md` | Removed. Kept in `ops/README.md` and `CLAUDE.local.md` (both untracked) |
| T4 | An unrelated instance in the same AWS account, by name | `CLAUDE.md`, `docs/deployment.md` | Removed. Kept in `ops/README.md` |
| T5 | The instance name, static IP name, zone, plan and snapshot time | `docs/deployment.md` | Removed. Kept in `ops/README.md` |
| T6 | "the founder's Mac" | `docs/deployment.md` | Removed |
| T7 | The name of another product the team runs | `README.md`, `dashboard/README.md`, `docker-compose.yml`, `docs/deployment.md`, `docs/adr/0001` (title and file name), `docs/adr/0008` | Reworded. ADR 0001 renamed to `0001-start-on-a-familiar-stack.md` |
| T8 | The private GitHub organisation, in image names and the secrets script | `.github/workflows/deploy.yml`, `deploy/env.example`, `deploy/set-secrets.sh`, `docs/deployment.md` | The workflow now names images from the repository owner. `env.example` uses `ghcr.io/your-org/`. `set-secrets.sh` uses the current repo, or `RISKBOUND_REPO` |
| T9 | Dated status notes about the real deployment ("staging is deployed", "secrets are set", "the org's GitHub plan does not offer required reviewers") | `docs/deployment.md`, `.github/workflows/deploy.yml` | Removed or made generic. `docs/deployment.md` is now a guide anyone can follow |
| T10 | The "AWS and the server" section with operator rules | `CLAUDE.md` | Moved to `ops/README.md`. The safety rules (which profile, never touch the other instance, no AWS changes without a yes) moved to `CLAUDE.local.md`, which Claude Code still loads on this machine. `CLAUDE.md` now has an "Open source" section instead |
| T11 | "Not created yet" note about the server, and "pitch demo" wording | `CLAUDE.md` | Made generic |
| T12 | References to a deleted `infra/` folder "in git history" | `CLAUDE.md`, `docs/adr/0008` | Reworded. The public repo has no history |
| T13 | ADR 0001 pointed to "the site repo's `CLAUDE.md`" | `docs/adr/0001` | Removed |

Checked and kept, because they are not internal:

| # | What | Why it stays |
|---|---|---|
| K1 | `arn:aws:kms:eu-west-1:111122223333:...` in `ee/test/kms-signer.spec.ts` | `111122223333` is the example account id from AWS documentation. The export script allows it by name |
| K2 | Emails at `example.com` and `.test` in tests and the mock OIDC provider | Reserved example domains |
| K3 | "Design partner" in `docs/guide/`, ADRs 0008 and 0010, `docs/use-case-refunds.md` | Generic. No partner is named anywhere |
| K4 | `/opt/riskbound-production`, `riskbound-staging`, ports 8000, 8100, 8310, 8410 | Defaults of the public deploy setup, not facts about one server |
| K5 | `~/.ssh/riskbound-deploy` in `deploy/set-secrets.sh` | The default key file name the guide tells you to create |
| K6 | The demo in `demo/` | Renamed from "pitch demo" to "live demo" (O6) |
| K7 | Dates in ADRs and measurements | Ordinary project history |
| K8 | `dashboard/app/icon.png` | XMP holds only colour space and size |
| K9 | `dashboard/public/riskbound-logo.png` | A stand-in wordmark made for the rename (ADR 0019): the old mark with the new name set in Avenir Next. No metadata beyond size and colour |
| K10 | `sdk/CLAUDE.md`, `sdk-python/CLAUDE.md`, `gateway/CLAUDE.md`, `dashboard/CLAUDE.md` | Read in full. Coding notes only. Kept as they are |

No home-folder paths, temporary work or session paths, personal emails, AWS
access keys or real account ARNs are in the tree.

### Internal details in history only

| # | Finding | Handling |
|---|---|---|
| H1 | Every commit carries a personal name and email as author and committer | Not exported. The export's one commit uses "Riskbound Authors" and a project address, and sets no personal identity |
| H2 | The AWS account id (108 hits across commits), the server IP (69), the profile name (92), the other product's name (598), the unrelated instance (46) | Not exported |
| H3 | A deleted `infra/` folder with the earlier CDK layout | Not exported |
| H4 | One commit message names an internal detail | Not exported |

### Dependency licenses

All runtime and dev dependencies are under permissive licenses (MIT,
Apache 2.0, ISC, BSD and similar), which fit Apache 2.0. Two notes:

- `busboy` and `streamsearch` show no license in the lock file. Both are
  MIT upstream.
- `@img/sharp-libvips-*` (LGPL 3.0 or later) comes in as an optional
  dependency of Next.js in the dashboard, for image work. It is installed
  by the user's package manager, not shipped in this repository, and
  linked dynamically. That is fine for an Apache project. Note it in the
  NOTICE if a built dashboard image is ever distributed.

## What was added for the release

| File | What |
|---|---|
| `LICENSE` | The Apache License 2.0, word for word. Copies in `sdk/`, `gateway/` and `sdk-python/`, which are published on their own |
| `NOTICE` | Copyright line and the `ee/` exception. No personal names |
| `ee/LICENSE`, `ee/README.md` | The Riskbound Enterprise License and the rules for the folder |
| `ee/src`, `ee/test`, `ee/scripts`, `ee/dashboard` | The Enterprise code: SSO, the KMS signer, sealing, Insure (ADR 0018) |
| `src/edition/` | The edition gate (a signed licence, ADR 0020) and the only loader of `ee/` |
| `EDITIONS.md` | Community and Enterprise or Cloud, in plain words |
| `package.json` and `package-lock.json` (root, `sdk`, `gateway`, `dashboard`, `demo`, `e2e`), `sdk-python/pyproject.toml` | `license` set to `Apache-2.0`. The Python build now needs setuptools 77 or later for the SPDX license field |
| `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` | Community files. Contributor Covenant 2.1, word for word |
| `.github/ISSUE_TEMPLATE/`, `.github/pull_request_template.md` | Bug and feature forms. The PR template has a DCO box |
| `.github/workflows/dco.yml`, `scripts/check-dco.sh` | Fails a pull request if any commit lacks a matching `Signed-off-by` |
| `.gitleaks.toml` | Default rules plus the two allowlisted test values |
| `scripts/export-public.sh` | Makes the one-commit public copy and checks it |
| `.gitignore` | Ignores `ops/` and `CLAUDE.local.md` |

## Result of the last export

`scripts/export-public.sh` into an empty temporary folder, 2026-12-02:

- 362 files copied, one commit, author "Riskbound Authors".
- Generic checks: no home paths, no AWS keys, no real account ARNs, no
  emails outside the allowed domains.
- Private denylist: 12 patterns, no hits.
- gitleaks on the files and on the commit: no leaks.

A test with a planted personal email, a real-looking ARN and the server IP
made the script fail on all three, as it should.

## Open before launch

These need a person's decision or action.

| # | Item | Why |
|---|---|---|
| O1 | **Done.** SSO, the KMS signer, sealing and Insure moved to `ee/` (ADR 0018). Row-level security stays in Community, as decided. Before the export, check that nothing Enterprise came back outside `ee/`: `npm test` (`test/edition.spec.ts`) and the export script both check that no file outside `ee/` imports from it | Anything published under Apache stays Apache for that version, for good |
| O11 | **Done.** Enterprise needs a signed licence in `RISKBOUND_LICENSE` (ADR 0020). `RISKBOUND_EE=1` works only outside production | |
| O2 | **Partly done.** `SECURITY.md` now points at hello@riskbound.ai (a working mailbox). Still to do: turn on GitHub private vulnerability reporting in the new repo | A shared inbox is not a private channel on its own |
| O3 | **Done.** `CODE_OF_CONDUCT.md` points at hello@riskbound.ai | |
| O4 | **Done for launch.** `ee/LICENSE` holds standard commercial terms: free for development, testing and evaluation; production needs a Subscription and licence key; no hosted resale, no bypassing the key. Have a lawyer review it before the first paid contract | |
| O5 | **Done.** The export's author address defaults to hello@riskbound.ai, which exists | |
| O6 | **Done.** The demo in `demo/` is now the "live demo" | |
| O7 | In the new repository: require the DCO and CI checks on `main`, protect `main`, set required reviewers on the production environment | Settings do not travel with the code |
| O8 | **Done.** `@riskbound/sdk` and `riskbound` are published (0.1.1) through trusted publishers | |
| O9 | Deploying from the public repo needs new GitHub environments and secrets (`deploy/set-secrets.sh`) | Secrets never leave the private repo |
| O12 | **Done.** The dashboard uses the Riskbound wordmark from the website | |
| O13 | **Done.** `riskbound.ai`, the npm and PyPI names and the `riskboundhq` organisation are held | |
| O10 | Run the export again right before pushing, from a clean `main` | Other work lands in between |
