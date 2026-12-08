# Contributing to Riskbound

Thank you for helping. This page says how to get a change in.

By taking part you agree to follow the `CODE_OF_CONDUCT.md`. To report a
security problem, do not open an issue: follow `SECURITY.md`.

## Before you start

- For a bug, open an issue with the bug template first, unless the fix is
  small and obvious.
- For a feature or a change in behaviour, open an issue with the feature
  template and wait for a maintainer to agree on the approach. It saves you
  writing code we cannot take.
- Read `docs/architecture.md` and the decision records in `docs/adr/`
  before you change how things fit together.
- Code in `ee/` is under a commercial license (see `EDITIONS.md`). We do
  not take outside contributions there for now.

## Sign your commits (DCO)

We use the Developer Certificate of Origin (DCO), not a contributor
license agreement. Read it at https://developercertificate.org. By signing
off a commit you state that you wrote the change, or otherwise have the
right to submit it under the project's license.

Sign off every commit with `-s`:

```bash
git commit -s -m "Explain the change in one line"
```

That adds a line like this to the message, with your real name and email:

```
Signed-off-by: Your Name <you@example.com>
```

The name and email must match the commit's author. A check on every pull
request fails if any commit is not signed off. To fix a branch:

```bash
git rebase --signoff main
git push --force-with-lease
```

Your contributions are licensed under the Apache License 2.0, the license
of this repository (see section 5 of `LICENSE`).

## The repository

| Folder | What it is | Language |
|---|---|---|
| `src/`, `test/`, `drizzle/` | The control plane API | TypeScript, NestJS |
| `sdk/` | The TypeScript SDK. Its own package | TypeScript |
| `sdk-python/` | The Python SDK. Its own package | Python 3.10 and up |
| `gateway/` | The MCP gateway. Its own package | TypeScript |
| `dashboard/` | The admin dashboard. Its own app | Next.js |
| `demo/` | A demo of agents running through the gateway | TypeScript |
| `e2e/` | End-to-end tests against the full stack | TypeScript |
| `deploy/` | Docker Compose for running Riskbound on one server | Shell, YAML |
| `docs/` | Architecture, guides and decision records | Markdown |

Some folders have a `CLAUDE.md` with notes for that package. They are
written for AI coding assistants, and they are just as useful for people.

## Run the checks

You need Node 22 or later, Docker (for the local Postgres and Redis), and
Python 3.10 or later for the Python SDK.

Run the checks for every package you change, before you open a pull
request. CI runs the same ones.

**Backend** (repo root):

```bash
npm ci
npm run lint && npm run format:check && npm run typecheck && npm test && npm run build
```

Tests use an in-process Postgres, so they need no Docker. The concurrency
tests need a real Postgres and are skipped without one:

```bash
docker compose up -d postgres
TEST_DATABASE_URL=postgres://riskbound:riskbound@localhost:5440/riskbound_test npm test
```

**TypeScript SDK**:

```bash
cd sdk
npm ci
npm run lint && npm run format:check && npm run typecheck && npm test && npm run build
```

**Python SDK**:

```bash
cd sdk-python
python -m pip install -e '.[dev]'
ruff check . && ruff format --check . && mypy && pytest
```

**Gateway** (build the SDK first; the gateway uses it from this repo):

```bash
(cd sdk && npm ci && npm run build)
cd gateway
npm ci
npm run lint && npm run format:check && npm run typecheck && npm test && npm run build
```

**Dashboard**:

```bash
cd dashboard
npm ci
npm run lint && npm run format:check && npm run typecheck && npm run build
```

**Demo**:

```bash
cd demo
npm ci
npm run lint && npm run format:check && npm run typecheck && npm test
```

**End-to-end** (needs Docker; starts the full stack):

```bash
cd e2e
npm ci
npm run e2e
```

## Rules the code follows

These hold everywhere. A pull request that breaks one will be asked to
change.

- **Fail closed.** If a step cannot reach a clear allow, the outcome is
  `block`. Never add a path that lets an action through on an error,
  a timeout or a missing value.
- **Core logic has no framework code.** Services in `src/modules/*/` are
  plain classes that take their dependencies in the constructor. Only
  controllers, the guard and `app.module.ts` use NestJS decorators. Wire a
  new service with a factory in `app.module.ts`.
- **Every table has `tenant_id`, and every query filters on it.** The
  tenant comes from the API key, never from a request body. Postgres also
  enforces this with row-level security (ADR 0015): a migration that adds a
  tenant table must call `riskbound_secure_tenant_table('<table>')`.
- **The `events` table is append-only.** No updates and no deletes. A
  correction is a new event. Write events with `EventLog.append` in the
  same transaction as the change they describe.
- **Policies are never edited in place.** A change is a new version.
- **Amounts are whole numbers in minor units** (cents, not dollars). Cedar
  has no floats.
- **External systems sit behind a port** (for example `RateLimiter` or
  `ApprovalNotifier`), with an in-memory or logging version for tests.
- **The SDKs and the gateway never decide.** Only the backend decides. They
  send the request and carry out the answer.
- **No runtime dependencies in the SDKs.** It keeps them easy to audit.
- **The wire contract moves together.** A change to the `/v1/decisions`
  routes needs the matching change in `sdk/src/types.ts` and in
  `sdk-python/`, in the same pull request.

## Tests

- Tests build services directly and run against an in-process Postgres
  with the real migrations (`test/helpers.ts`). Do not mock the database.
- A change to locking needs a run of `test/concurrency.pg.spec.ts` against
  a real Postgres (see above).
- Row locks that change only non-key columns use `FOR NO KEY UPDATE`, not
  `FOR UPDATE`.
- `test/decisions.spec.ts` mirrors the table in `docs/use-case-refunds.md`.
  Change both together.
- A bug fix comes with a test that fails without it.

## Schema changes

Edit `src/db/schema/index.ts`, then run `npm run db:generate` and commit
the generated SQL. A migration must work with the code that is already
running: add in one release, remove in a later one.

## Writing style

Plain, short sentences in code comments, docs and UI text. No em-dash
characters.

## Change notes

If someone who runs Riskbound would notice your change, add a small file to
`.changes/` that says what changed, in a sentence or two.
`.changes/README.md` has the format. These notes become `CHANGELOG.md` and
the text of the GitHub release, so nobody has to rebuild the story from
commits later. Refactors, tests and CI changes need no note.

## Pull requests

- Keep a pull request to one change. Small ones get reviewed faster.
- Fill in the pull request template.
- Say what you tested and how.
- Update the docs in the same pull request when behaviour changes.
- A maintainer reviews and merges. We may ask for changes; that is normal.
  `REVIEW.md` says what a reviewer looks for first, so you can check your
  own change against it before you open the pull request.

## Questions

Ask in [Discussions](https://github.com/riskboundhq/riskbound/discussions).
Issues are for bugs and agreed changes.
