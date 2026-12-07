# 0029: Traces record a run's steps, and hold no text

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

Storing text is not built. If it is added, it will be off unless a tenant
turns it on, capped in size and kept for a short time, in a table of its
own that can be emptied.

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

`POST /v1/decisions` takes an optional `run_id` and `step_id`.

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

- **It does not hold prompts, documents or replies.** A reviewer reads the
  wording in the customer's own logs.
- **It does not prove a trace is true.** Only gateway steps and decisions
  are witnessed.
- **Hashes of short texts can be guessed** by someone who can try
  candidates, such as "yes" or a customer id. They are not salted, because
  a salt would stop a customer proving their text is the one that was seen.
- **A run's name and a step's name are stored as written.** They are capped
  at 120 characters. Do not put customer data in them.
- **Steps are ordered by the caller's clock** and counter. The server
  records when it received each one.
- **A run that is never ended stays unsealed.** Nothing closes it for you
  yet.
- **Nothing is purged yet.** Steps are kept until a retention setting is
  built.
- **The gateway and the coding-agent hook do not record steps yet.** Traces
  come from the SDKs.
- **No OpenTelemetry bridge yet.** The API is small and its own.
- **It does not sit in front of the model**, replay a run or score quality.
