# Reviewing a change

For anyone who reviews a pull request here, a person or a coding agent. It
says what counts as a blocking problem in this codebase, what to check
every time, and what to leave alone. `CONTRIBUTING.md` has the rules the
code follows; this page says which of them a review must not miss.

Riskbound decides whether an agent's action may run, and keeps the record
of that decision. So the worst bugs are not crashes. They are an action
that ran when it should not have, a record that cannot be trusted, and one
organisation seeing another's data. Review with those three in mind.

## Blocking

Ask for a change before merge if a pull request does any of these. Say
which one, and name the file and line.

### An action can get through unchecked

- **A path that does not fail closed.** Any error, timeout, missing value
  or unknown state on the way to a decision must end in `block`. Look at
  every new `catch`, default value, optional field and early return in
  `src/modules/decisions/`, `policy/`, `limits/`, `screening/`, `usage/`
  and `auth/`. A `catch` that logs and carries on is a finding (ADR 0003).
- **An SDK or the gateway deciding.** They send the request and carry out
  the answer. A check moved into `sdk/`, `sdk-python/` or `gateway/` for
  speed or convenience is blocking (ADR 0005). `failMode: "open"` is the
  one exception, and only when the caller asked for it.
- **A fail-open that widened.** Fail-open must never apply to a rejected
  request (4xx), and never once a person has been asked.
- **The gateway forwarding a call it did not check.** Only tools in
  `readOnlyTools` skip the check. A new code path in `gateway/src/proxy.ts`
  that reaches the tool server must come after a decision.
- **Trusting `via: "gateway"` from a key that is not a gateway key**
  (ADR 0012), or a gateway key acting for an agent it is not bound to.
- **The kill switch or a limit read after the policy,** or skipped on one
  path. They come first.
- **An alert that can change, slow or fail a decision.** Alerts are raised
  after the answer, outside the decision's transaction, and are never
  awaited by it (ADR 0030). The same goes for traces and result reports.
- **A caller overwriting what Riskbound adds to the policy context:**
  `tool`, `agent`, `spent_today_minor`, `behaviour`, `screening`.

### The record can no longer be trusted

- **An update or delete on `events`.** It is append-only, with no
  exceptions. A correction is a new event (ADR 0004).
- **An event written outside the transaction of the change it describes,**
  or not through `EventLog.append`. A decision that commits without its
  event, or an event for a change that rolled back, breaks the chain's
  meaning.
- **A change to what goes into an event's hash or signature,** to the
  order of fields, or to the canonical form, without a version step. Old
  records must still verify with `scripts/verify-evidence.ts`, which
  outside parties run without us (ADR 0007).
- **A change to the lock that orders writes to the chain.** Writers for
  one organisation take turns on its row with `FOR NO KEY UPDATE`. A plain
  `FOR UPDATE` deadlocked concurrent decisions once. Any change here needs
  `test/concurrency.pg.spec.ts` run against a real Postgres, and the
  result in the pull request.
- **A policy edited in place.** A change is a new version.
- **A standards pack or report that claims more than the records show.**
  A pack is a mapping, not a certification. Steps an agent reported are the
  agent's own account and must stay labelled apart from steps the gateway
  saw.

### One organisation can reach another's data

- **A new table without `tenant_id`,** or a migration for a tenant table
  that does not call `riskbound_secure_tenant_table` (ADR 0015).
- **A tenant id taken from a request body, a query or a header.** It comes
  from the API key and nowhere else.
- **A query run as the table owner inside the API,** or work outside a
  request that does not use `runWithTenant`.
- **A new read of `signing_keys`** that looks up more than the key ids a
  tenant's own events name. It is the one table with no tenant.

### Secrets and text end up where they should not

- **A key, token or password in a log line, an error message, an event, a
  trace or an API answer.** Keys are shown once, when made, and stored as
  hashes.
- **Params or text in an alert.** An alert holds counts, codes and ids. It
  goes to a channel or an inbox.
- **Screened text being stored.** Screening records what it found, where
  and how many times. Never the text (ADR 0027).
- **Trace text kept without both switches on:** the organisation's setting
  and the SDK's `content`. A text with a secret in it is never kept
  (ADR 0029).
- **A credential in the gateway's config file.** They come from the
  gateway's environment.
- **Anything about a real deployment in a tracked file:** account ids,
  addresses, host names, people, customers.
- **A new export in a `"use server"` file, or a new route in the
  dashboard,** that does not check who is asking. Every such export is a
  public endpoint.

### A deploy can break

- **A migration that the running code cannot live with.** The old API runs
  while the migration is applied. Add in one release, remove in a later
  one. A new NOT NULL column with no default, a dropped or renamed column
  the old code reads: all blocking.
- **A change to `/v1/decisions` or the trace routes without the same
  change in `sdk/src/types.ts` and `sdk-python/`,** in the same pull
  request. Old SDKs in the field must keep working against a new server.
- **Code outside `ee/` importing from `ee/`.** Community must build, test
  and run with `ee/` deleted (ADR 0018). An Enterprise feature reached
  without its licence check is blocking too.
- **A new runtime dependency in either SDK.** They have none, on purpose.

## Check every time

Not blocking by themselves, but look for them in every pull request.

- **Cost on the decision path.** `POST /v1/decisions` runs before every
  agent action, and one decision is about 3 ms of server work
  (`docs/benchmark.md`). A new query, a new await or a new network call
  there is paid on every action. Ask whether it can run after the answer,
  as the result report and trace steps do. A change that could move the
  numbers should come with a run of `npm run bench`.
- **A read on the decision path that grows with history.** A check must
  cost the same for an agent's first action and its ten-thousandth. Sums
  and counts over `decisions` belong in the running totals (ADR 0032), not
  in a query on each check.
- **Long work on the API's one process.** A loop that evaluates many
  policies, or anything else that takes more than a few milliseconds
  without giving way, stalls every live decision. Policy replay gives way
  after each evaluation and stops at a time limit (ADR 0031). New work of
  that kind must do the same.
- **Work done while the organisation's row is locked.** Decisions for one
  organisation wait in line behind that lock. Anything slow inside it
  lowers the ceiling for every agent of that organisation.
- **A test that fails without the fix.** A bug fix with no such test is
  not done. Tests use the in-process Postgres with real migrations; a
  mocked database is a finding.
- **`test/decisions.spec.ts` and `docs/use-case-refunds.md` together.** One
  mirrors the other.
- **Amounts as whole numbers in minor units.** A float anywhere near money
  is a finding. Cedar has no floats.
- **Docs and a change note.** Behaviour a user would notice needs the docs
  updated and a file in `.changes/`.
- **Words on the page.** Plain, short sentences. No em-dash characters. No
  names of people or customers. A number is either measured, with where
  and how, or labelled a target.

## Leave alone

Do not spend a review on these.

- Formatting and import order. Prettier and ESLint decide, and CI runs
  them.
- Style preferences with no effect on behaviour.
- A request for mocks, or for unit tests that restate the code.
- Framework code in services. If a service in `src/modules/*/` gained a
  NestJS decorator, say so once; do not rewrite it in the review.
- Performance of code that is not on the decision path or under the lock,
  unless it is plainly unbounded.

## How to write a finding

Say what breaks, for whom, and how you know: the input, the path through
the code, the wrong result. "This could be a problem" is not a finding.
If you are not sure, say what you would need to see to be sure.
