# 0029: Traces record a run's steps, and hold no text unless a tenant asks

Date: 2026-12-07. Status: accepted.

## Context

Riskbound records each action an agent asks to take. It does not record
what led there: the model call, the document search, the tool result that
came before. When a reviewer asks "why did the agent try this refund?",
the record says which rule allowed it and nothing about how the agent got
there.

Agent platforms show a trace of each run for this. A trace is mostly text:
prompts, documents, replies. Storing it would make Riskbound a store of its
customers' prompts and documents, with the breach, deletion and residency
duties that brings. Content screening (ADR 0027) made the opposite choice
on purpose: it keeps what it found and never the text.

## Decision

Add traces. A **run** is one piece of work by an agent. It has **steps**:
a model call, a retrieval, a tool call. The agent's process reports them,
or the gateway does. Decisions made in the run are tied to it. When the run
ends, Riskbound seals it in the evidence log.

### No text

A step holds its kind, name, status, timing and a few attributes from a
fixed list: `model`, `provider`, `input_tokens`, `output_tokens`,
`doc_count`, `tool`, `error_type`. Any other attribute is dropped and
counted.

For each text a step read or wrote, it holds a name, the length (in
Unicode characters) and the SHA-256 of its UTF-8 bytes. The SDK hashes the text in the caller's process and sends only
those three. The API has no field that takes the text, and refuses one.

So a trace shows the order, the timing, what was called and what was
checked. Someone who holds a text can prove it is the one the step saw.
The wording stays in the customer's own logs.

Storing text is off unless a tenant turns it on. See the addendum at the
end.

### Steps are reported, decisions are witnessed

A step from the SDK is the agent's own account of what it did. Riskbound
did not see it happen. A step from the gateway was recorded by the gateway,
and a decision was made by Riskbound itself. Each step says which it is
(`source`), taken from the key that wrote it and never from the request,
and the dashboard labels it.

### Where things are kept

- `runs` and `run_steps`, both under row-level security. A step is written
  once: the API has no update or delete on `run_steps`.
- `decisions.run_id` and `decisions.step_id`, with no foreign key. A
  decision is recorded whether or not the run's steps ever arrive, and the
  decision path touches no trace table. The `decision.made` event names
  the run.
- Steps are **not** events. Ten or more appends for each run would take
  the lock on the evidence log that decisions wait for. Events are kept
  for ever, so nothing that may later be purged can go there. And the log
  should hold what Riskbound witnessed.

### Sealing

Ending a run computes a SHA-256 over its header, every step in order and
the ids of its decisions (`runDigest`, method `r1`), and appends one
`run.closed` event with that digest in the same transaction that marks the
run closed. If the event cannot be signed, the run stays open.

`GET /v1/runs/:id/verify` computes the digest again from the rows as they
are and compares it with the event. A step changed in the database after
the run closed shows up as a mismatch. After that, steps sent to the run
are refused.

The digest proves the trace was not changed after Riskbound received it.
It does not prove the trace is true or complete.

### A trace is a record, never an input

Nothing in the decision pipeline reads a run or a step. A lost, late or
false step cannot change an outcome or let an action through. The SDK
sends steps in the background, never waits on them before acting, and
reports a failure to send through `onError` and nowhere else.

A policy cannot read run state, such as "this run read a document with
injected wording". That would make an outcome depend on the agent's own
account, sent on a best-effort path. It needs its own decision record and
a path that fails closed.

### The API

| Route | Who | What |
|---|---|---|
| `POST /v1/runs/steps` | any key | Up to 100 steps of a run, and optionally its end. Answers 202 |
| `POST /v1/runs/:id/end` | any key | Closes and seals the run. Asking again returns the same digest |
| `GET /v1/runs`, `GET /v1/runs/:id` | admin | Runs, and one run with its steps and decisions |
| `GET /v1/runs/:id/verify` | admin | Checks a closed run against the evidence log |

`POST /v1/decisions` takes an optional `run_id` and `step_id`. Since ADR
0033 the pipeline reads the run id, for a run's budget and stop. It still
never reads a step.

- Run and step ids are made by the caller, so steps can be sent in batches
  and sent again safely: a step that is already stored is left as it was.
- A gateway key writes only for the agents it is bound to (ADR 0012).
- A run belongs to the agent that started it.
- At most 2,000 steps in a run.
- Steps do not count toward a monthly allowance. Each key is held to 600
  trace requests a minute.

### The SDK

```ts
const run = riskbound.run({ agent: "support-bot", name: "ticket-8812" });

const docs = await run.step("retrieval", "kb_search", async (s) => {
  const found = await search(question);
  s.set({ doc_count: found.length });
  s.io({ query: question });   // hashed here, never sent
  return found;
});

const refund = run.guard("refund");   // decides as guard() does
await refund({ amount_minor: 4000, currency: "USD" }, doRefund);

await run.end();
```

Both SDKs keep no runtime dependencies.

## What it does not do

- **It does not hold prompts, documents or replies unless a tenant turns
  storing on.** Without it, a reviewer reads the wording in the customer's
  own logs.
- **It does not prove a trace is true.** Only gateway steps and decisions
  are witnessed.
- **Hashes of short texts can be guessed** by someone who can try
  candidates, such as "yes" or a customer id. They are not salted, because
  a salt would stop a customer proving their text is the one that was seen.
- **A run's name and a step's name are stored as written.** They are capped
  at 120 characters. Do not put customer data in them.
- **Steps are ordered by the caller's clock** and counter. The server
  records when it received each one.
- ~~A run that is never ended stays unsealed.~~ It is closed after a day.
  See the second addendum.
- ~~Steps are not purged yet.~~ They are deleted after a retention
  period. See the second addendum.
- **The coding-agent hook does not record steps yet.** The gateway does
  since the second addendum.
- **No OpenTelemetry bridge yet.** The API is small and its own.
- **It does not sit in front of the model**, replay a run or score quality.

## Addendum, 2026-12-07: text, when a tenant turns it on

"No text" is the right default, and the wrong answer for a team that wants
a reviewer to read why an agent acted without opening a second system. So
a tenant can turn storing on.

### Two switches, both needed

Text is kept only when **the tenant has turned storing on** and **the
caller asks for it**. Either alone keeps nothing.

- The tenant setting is `content_mode`: `none` (the default) or `store`,
  with `content_retention_days` from 1 to 30, 7 by default. An admin sets
  it (`PUT /v1/runs/settings`, or the Runs page). Each change is a
  `traces.settings_changed` event in the evidence log, with who made it.
- The caller sets `content` on the run: `none` (the default), `screen` or
  `store`. With `none` the text never leaves the caller's process, as
  before.

### Every text that is sent is screened

A text sent with `screen` or `store` is read by content screening (ADR
0027). What it found is recorded on the step, as codes and places, and is
part of the run's digest. So a trace can say "the document this step
retrieved carried injected wording" whether or not the text is kept.

With `screen`, the text is then dropped. This is the middle ground: most
of the value, and Riskbound still holds no text.

**A text with a secret in it is never kept**, whatever the settings. Only
its hash stays. The response counts these as `withheld`.

### What is kept, and for how long

- Up to 16,000 characters of each text. The SDK cuts a longer one short.
  The length and hash are always those of the whole text, and the record
  says the text was cut.
- If a text is sent whole, its hash must be the one stated, or the step is
  refused. A stored text is the text the hash names.
- Text is in a table of its own, `run_step_content`, with an expiry. It is
  never in the evidence log, which is kept for ever.
- A read never returns text past its expiry. An hourly purge deletes it.
  The step, its hash and the seal stay.
- **Turning storing off deletes all text kept for the tenant, at once.**

### Reading it

`GET /v1/runs/:id/content` returns the text still kept for a run, to an
admin. It is a route of its own, so listing and opening runs never carries
text. The run page shows each kept text under its hash, with the day it
expires.

### What this does not do

- ~~Reading stored text is not recorded.~~ It is, since the second
  addendum.
- **Screening finds known forms only** (ADR 0027). A secret with no
  telling shape will be kept.
- **No masking.** A text is kept whole or not at all.
- **Stored text is not sealed.** The seal covers its hash, so a kept text
  can be checked against the seal, but deleting it leaves no gap in the
  evidence.
- **No customer-held storage yet.** Text is in the Riskbound database. A
  store in the customer's own bucket is for Enterprise, later.
- **Requests are limited to 1 MB**, so the SDK sends text in several
  requests when there is a lot of it.

## Addendum, 2026-12-07 (second): the gateway records, and the loose ends

### Steps Riskbound witnessed

A step from the SDK is the agent's own account. The gateway is in the path
of every tool call, so it can record the call itself: Riskbound saw it
happen. It now does, with no change to agent code.

- Each `tools/call` is a `tool` step: the tool's name, the timing, whether
  it failed, and the SHA-256 and length of the arguments and the result.
- A checked call's decision names its step, so the run shows what
  Riskbound decided for it. A read-only call is recorded too, though
  Riskbound is not asked about it.
- One run for each session over HTTP, or for the process over stdio. A
  long session starts a new run every 1,500 steps.
- Steps are sent about two seconds after a call, and when the session
  ends.
- `traces.content` in `gateway.json` is `none` by default: hashes only,
  and the text never leaves the gateway. `screen` also sends the arguments
  and results to be screened, which is where text injected through a tool
  arrives. `store` also keeps them, if the tenant stores text.
- `traces.enabled` is on by default. Against a Riskbound from before
  traces, the gateway says once that traces are off, and stops trying.

**The record is best effort and the check is not.** Every use of the trace
in the gateway is written so that failing to record cannot change, delay
or stop a call. A tool call still goes through the same check, and fails
closed, exactly as before.

A step is marked `gateway` from the key that wrote it, never from the
request. So a `gateway` step means a gateway key wrote it. What it proves
is that the call passed through the gateway, not what the tool then did.

### A run nobody ended

An open run that has had no step for a day is closed by Riskbound as
`abandoned`, and sealed like any other. What did arrive is fixed in the
evidence log. Steps sent to it after that are refused.

### Steps are deleted, seals are kept

The steps of a run closed more than `TRACE_RETENTION_DAYS` ago (90 by
default, 0 to keep them for ever) are deleted, with any text kept for
them. The run stays, marked with when its steps went, and so does its
`run.closed` event. Checking such a run says the steps are gone and the
seal remains. Someone who kept an export can still check it against the
seal.

Both jobs run hourly, with the purge of expired text. They work across
tenants through two functions that return ids or a count and nothing
else, and each run is then closed inside its own tenant.

### Reading kept text is recorded

`GET /v1/runs/:id/content` appends a `run.content_read` event when it
returns any text: the run, how many texts, and who read them (the
signed-in person, or the admin key). The event holds no text. A read that
finds nothing records nothing, and opening a run without its text records
nothing.

### What this does not do

- **Steps are not sealed until the run ends.** A gateway that is killed
  loses the steps it had not sent yet, at most about two seconds' worth.
- **Reads through the database, not the API, are not recorded.**
- **Retention is one setting for the server**, not one for each tenant.

## Addendum, 2026-12-08: traces as standards evidence

Traces are a control in the standards catalogs, `run-traces`. A pack and
its report show, for the period: runs started and sealed, steps recorded,
how many of them the gateway recorded and how many agents reported, how
many decisions name their run, and whether the tenant keeps text.

It is named under the items about recording events: EU AI Act Article 12,
ISO/IEC 42001 A.6.2.8 and AIUC-1 E015. Coverage of each stays partial, and
the gaps now say what a trace is and is not: it holds that a model was
called and a hash of what it read and wrote, not the text unless storing
is on, and steps an agent reports are its own account.

It is **not** named under the items about keeping logs for six months (EU
AI Act Articles 19 and 26(6)). Steps are deleted after a retention period,
90 days by default. Those items rest on the event log, which is never
deleted, and on the seals. A tenant that needs steps for longer raises
`TRACE_RETENTION_DAYS` or keeps an export.

The three catalogs that changed are now version 1.1.0.

