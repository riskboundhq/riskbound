# ADR 0045: Requirements, a public list, and a tool wrapper for agent frameworks

Date: 2026-12-11. Status: accepted.

## Context

The last phase of the plan is that Riskbound is required, not sold: an
organisation uses it because someone it deals with asks for it. Three
things stand in the way today.

- An organisation that admits outside agents (ADR 0041) can list who it
  trusts, and its policy can read a passport action by action. It has no
  way to say, once and in words a supplier can read, "this is what we ask
  of any agent before it connects".
- A published attack test (ADR 0039) is a link the organisation sends to
  the people it chooses. Nobody can find one they were not sent.
- Putting Riskbound around a tool in an agent framework takes a dozen
  lines by hand, with a `try` around the guard so a block is told to the
  model. The examples each wrote those lines again.

None of this makes anyone require Riskbound. That takes customers and
insurers. These are the parts of it that are code.

## Decision

All three are in every edition.

### 1. Requirements

`PUT /v1/requirements`. An organisation picks from a fixed list of rules.
Each is read from a passport, so each is a fact the issuing server holds:

| Rule | Asks |
|---|---|
| `key_bound` | The passport was asked for with a key that acts for that agent only |
| `bound_keys_only` | The organisation refuses agent keys not bound to an agent |
| `approved_tools_only` | It lets agents use approved tools only |
| `people_only` | People sign in to its dashboard as themselves |
| `live_policy` | It has a policy live |
| `attack_test` | `run`, `holds`, or `holds_current`: it ran one, the last held, or the last held on the policy that is live now |
| `attack_test_max_age_days` | The last attack test is no older than this |
| `min_decisions_30d` | The agent asked about at least this many actions in 30 days |

A rule not on the list is refused. The rules do nothing until `enforce` is
on. Then a passport that is otherwise good, from a listed organisation,
is refused with the reason `requirements_not_met` and the names of every
rule it failed, not only the first. The refusal is on the record, in the
Passports page, and blocks an action that comes on that passport, like any
other refusal. Rules that cannot be read refuse: a broken rule must not
admit.

Requirements are a gate at the door. The policy still decides every
action, and can still read `context.passport` for finer rules.

**Published.** `POST /v1/requirements/publish` with a name gives a link,
`/v1/required/<id>`, that anyone can read with no key: the name, the rules,
the rules in words, and whether they are enforced. Nothing else about the
organisation. Publishing again keeps the link.

**Checked beforehand.** `POST /v1/requirements/check/<id>` with one of the
caller's own agents reads what a passport for that agent would state now
against the published rules, and says which are met. Nothing is signed,
sent to the other organisation or recorded there. This is the step that
brings a supplier to its own Riskbound with a list of what to turn on.

### 2. A public list of attack tests

`POST /v1/attack-tests/:id/list` puts a published report in a list that
`GET /v1/verified` gives to anyone. Listing is a second, separate choice:
publishing gives a link to hand out, listing makes it findable.

- Only a published report can be listed, and only a report that holds can
  be published. Taking a report down takes it off the list.
- One report for an organisation at a time. Listing another replaces it.
- An entry shows what the report's link already shows: the name, the pack,
  the dates and the totals. It adds one fact worked out when the list is
  read: whether the organisation's live policy is still the one that was
  tested. An entry does not go stale silently.

### 3. `tool()` in the SDKs

`riskbound.tool(name, options, fn)` in TypeScript, and the decorator
`client.tool(name, agent=...)` in Python. It wraps the one thing every
agent framework takes, the function of a tool, so the tool asks Riskbound
before it runs.

- The arguments are sent as they are, or as `params` maps them to the
  names the policy reads.
- When the action may not run, the tool answers with a sentence for the
  model instead of raising into the framework's loop, or with what
  `onRefused` returns. Blocked, unanswered and unreachable all mean the
  action did not run, and all answer this way.
- A request Riskbound rejects, such as a bad key, is still raised. That is
  a bug, not an answer.
- In Python the wrapped function keeps its name, docstring and signature,
  which is what a framework reads to describe a tool to a model.

It is `guard()` with a different shape. It decides nothing.

## What this is not

- **Requirements are not a certification.** Meeting them shows what a
  passport states. A passport states facts and not behaviour, and the name
  in it is not verified (ADR 0041).
- **They bind only where both sides are on the same Riskbound.** A passport
  is checked by the server that issued it. That limit is ADR 0041's and is
  unchanged.
- **The beforehand check assumes a bound key.** A preview is made with no
  key of the agent's, so `key_bound` is reported as met. The page says so.
- **The list is not an endorsement.** Each entry is a test an organisation
  ran on itself with a fixed pack. The list says so, and so does each
  report. Nobody reviews a name before it is listed, beyond refusing one
  with a link in it.
- **The list has no search, no categories and no ranking.** It is a list.
- **`tool()` has no dry run** and is not tied to a trace. Use `guard()` or
  `run.guard()` for those.
- **The Python wrapper was run under two frameworks**, the OpenAI Agents
  SDK and LangChain. The TypeScript wrapper is tested on its own.
- **Insurers naming Riskbound as a condition of cover is not built.** A
  cover (ADR 0044) can already ask for a proven agent and the gateway. A
  condition on an organisation's standing over time is a question for a
  provider.

## Consequences

- Migration 0041 adds `requirements`, `passports_seen.unmet`,
  `attack_tests.listed_at`, and two functions that read across
  organisations and return only what was published or listed.
- Three event types: `requirements.changed`, `requirements.published`,
  `attack_test.listed`.
- `PassportCheck` in both SDKs gains `unmet`.
- The dashboard reads `RISKBOUND_REQUIRED_URL` to show a link to published
  requirements on a page of the operator's own, as
  `RISKBOUND_VERIFIED_URL` does for a report.
