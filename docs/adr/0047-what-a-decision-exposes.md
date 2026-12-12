# ADR 0047: What a decision exposes

Date: 2026-12-12. Status: accepted.

## Context

A policy decides an action by its tool, its parameters and what Riskbound
knows about the agent. It has no way to say what makes one action more
dangerous to the organisation than another of the same size: who will see
it. A refund of ten dollars is a line in a ledger. A reply to a customer,
or a post anyone can read, carries the organisation's name, and a wrong
one costs more than its amount.

Today an admin who wants "anything a customer reads waits for a person"
has to list every tool that reaches a customer, and keep the list up to
date as agents gain tools. Most do not, so the rule does not exist.

## Decision

Every decision says what the action exposes, and a policy can read it.

- **Four kinds, fixed.** `customer`: a customer will read or receive it.
  `public`: anyone can see it. `money`: it moves or commits money. `data`:
  it sends data outside the organisation. An action can be several.
- **The caller may state it.** `POST /v1/decisions` takes `exposure`, a
  list of kinds. The caller knows its own tool, so what it states is used
  as it is. An empty list means "this exposes nothing", and is kept.
- **Otherwise it is read from the tool's name.** The name is split into
  words and looked up in a short fixed list for each kind (`email`,
  `reply`, `post`, `publish`, `refund`, `pay`, `export`, `share` and the
  like). Whole words only: `payload` is not `pay`. Words with an everyday
  second meaning, such as `order` and `call`, are left out.
- **It says where it came from.** `source` is `stated`, `guessed` or
  `none`. `none` means nothing was said and nothing was recognised. It
  does not mean the action exposes nothing, and the policy can tell the
  two apart with `context.exposure.known`.
- **A policy reads `context.exposure`:** a flag for each kind, `any`,
  `outward` (a customer or the public), `known` and `source`. It is set
  by Riskbound after the request's own parameters, so a parameter called
  `exposure` cannot overwrite it.
- **It describes and never decides,** like screening and the behaviour
  model. A policy that does not read it behaves exactly as before.
- **It is recorded.** The kinds and the source are stored on the decision
  and signed into `decision.made`. The decision log can be filtered by a
  kind, and the dashboard shows the kinds on each decision.

## Limits, said plainly

- **A guess is a guess.** It reads a name, not what the tool does. A tool
  called `step_7` that emails customers is `none`; a tool called
  `post_process` is read as public and is not. A policy that matters
  should rest on what the caller states, and treat `known == false` as a
  reason to ask a person.
- **A caller can understate.** An agent's code that states an empty list
  for a tool that emails customers is believed. This is the same trust as
  the tool's name and parameters, which the caller also supplies. A
  gateway in front of the tool does not change it: the gateway sees the
  call, not what the tool does with it.
- **It says who is reached, not what is said.** Whether the words damage
  the organisation is a different question, for screening.
- **It is stated for a tool, not for a call.** Both SDKs take `exposes`
  on a guard and on `tool()`, and the gateway takes it for a tool in its
  config. A tool that sometimes reaches a customer and sometimes does not
  is stated as reaching one.
- **There is no per-tool setting by an admin yet.** A wrong guess cannot
  be corrected in the dashboard; it is corrected by the caller stating it.
- **Decisions made before this have no exposure,** and are not matched by
  the log's filter.

## Consequences

- Migration 0043 adds `decisions.exposure`.
- `src/modules/exposure/exposure.ts` holds the kinds, the word lists and
  what the policy sees. The simulator, policy replay and the attack test
  build the same context, so they see the guess a real decision would.
- `GET /v1/decisions` takes `exposure` as a filter and returns the kinds
  on each row.
- Both SDKs send it from `exposes` on a guard, and the gateway from
  `exposes` on a tool in its config.
- Next: an admin sets it per tool in the dashboard, and screening looks
  for wording that commits the organisation.
