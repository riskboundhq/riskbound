# ADR 0044: Cover, claims on the signed record, and a fee on the value guaranteed

Date: 2026-12-11. Status: accepted.

## Context

Insure so far describes risk. ADR 0014 gave an indicative price and a
signed insurer pack, and ADR 0043 gave them losses to read. Nothing yet
holds the thing those lead to: a guarantee on an action, and what happens
when the action goes wrong.

A guarantee is given by someone licensed to give it. Riskbound is not, and
does not carry risk. No such partner is signed, there is no legal entity,
and no wording has been reviewed by counsel. So this ADR cannot build a
product that guarantees anything, and must not look like one.

What can be built now is the part that is Riskbound's whatever the partner
turns out to want: the record. A claim under a guarantee turns on a few
questions. Did the agent ask? What was it told? Was it who it said it was?
Was the loss inside the terms? The signed record answers each of them, and
answers them the same way for the organisation and for the provider.

## Decision

Three things, all in the Enterprise edition under `/v1/insure` (ADR 0018).

### 1. A cover is the terms of one guarantee, written down by a person

`POST /v1/insure/covers`. A cover is narrow on purpose: one agent, one
tool, one currency. It holds:

- the provider's name, and the provider's own number for what was agreed
- the most paid for one action, the most paid over the whole term, and the
  excess: the part of each loss the organisation keeps
- the fee, as a share of the value guaranteed, in hundredths of a percent
- a start and an end
- how many days after an action a claim may be opened (90 unless said)
- two optional conditions the record can show: the agent's name was proven
  by its key (ADR 0034), and the action came through the gateway (ADR 0012)

A cover starts as a draft. A person brings it into force with
`POST /v1/insure/covers/:id/activate` and must give the provider's number.
From then on the terms do not change. A cover is ended, and another is
written.

- It is in force from the later of its start and the moment it was brought
  into force. A cover cannot be made to reach back over actions that
  already ran.
- Only one cover may be in force for an agent, a tool and a currency at a
  time. Otherwise a claim would have two homes.
- Coming into force and ending are events. The first carries the terms
  whole and their SHA-256, so the record shows what the terms were on the
  day.

Riskbound does not check that the provider exists, is licensed, or agreed.
The cover is a statement by a person in the organisation, signed into the
organisation's own record. Every place a cover is shown or exported says
so.

### 2. What was guaranteed, and the fee on it

`GET /v1/insure/covers/:id/statement` counts, month by month, the actions
of that agent and tool, in that currency, that Riskbound cleared and that
ran while the cover was in force, and that met its conditions. Each action
counts up to the per-action limit. The fee is that total times the cover's
rate. The statement is signed like the insurer pack.

This is the pricing the plan calls for: a share of the value guaranteed,
not a charge per call. It is a figure worked out from the terms and the
record. Riskbound does not bill it. Billing is not built.

An action that named no amount is not counted. An action that never came
through Riskbound is not on the record and cannot be counted at all.

### 3. A claim is checked against the record, and decided by the provider

`POST /v1/insure/claims` with a loss (ADR 0043). The loss must be tied to
a decision: with no decision the record has nothing to say, and the claim
is refused. Riskbound finds the cover that was in force for that action
when it was decided, and asks the record:

| Check | Passes when |
|---|---|
| `cleared_to_run` | Riskbound allowed the action, or a person approved it. An action that was blocked, refused or left waiting was not cleared, whatever happened next |
| `agent_proven` | Only if the cover asks. The agent's name was proven by its key |
| `through_gateway` | Only if the cover asks. The action came through the gateway |
| `claimed_in_time` | The claim was opened within the cover's claim period |
| `loss_over_excess` | The loss, after what came back, is more than the excess |
| `limit_left` | Other claims have not used up the term limit |
| `record_intact` | The whole signed record checks, seals included where they are on |

If every check passes, the record supports the claim, and the amount is the
loss after what came back, less the excess, capped by the per-action limit
and by what is left of the term limit. If any fails, the amount is zero and
the claim says which and why.

A claim then moves through steps a person takes:

- **Send.** The checks run again, because the loss may have changed, and
  are fixed. A claim the record does not support is not sent. From here it
  counts against the term limit.
- **Answer.** The provider accepts, for an amount no more than was claimed,
  or declines. A person writes the answer down with the provider's claim
  number.
- **Paid.** No more than was agreed.
- **Withdraw**, before an answer.

Every step is an event tied to the decision, so the story of one action
reads in one place: asked, answered, ran, lost, claimed, paid. A note a
person adds to a claim stays off the record, like the note on a loss.

Riskbound decides nothing. It has no say in the answer and holds no money.
A payment does not change the loss: what a guarantee pays is not money the
failure gave back, so the loss rate and the price (ADR 0043) are as they
were.

### The claim file

`GET /v1/insure/claims/:id/file` is one signed JSON document: the claim,
the terms and their hash, the loss, the action, the checks, and every
event on the record about that action, each with its own hash and
signature. `scripts/verify-claim-file.ts` checks it with no backend and no
packages, like `verify-evidence.ts`: the signature over the file, then each
event against its own hash and signature. Given the evidence export as
well, it checks that every event in the file is in the log.

The first event holds the action's parameters as the agent sent them. The
file is the organisation's to send, and the page says to read it first.

### The feed

Cover and claim events are in the feed (ADR 0042) under the category
`cover`, with ids and the answer and no amount.

## What this is not

- **Not a guarantee, and not insurance.** No money is promised by Riskbound
  or moved by it. With no provider, a cover is a row in a table.
- **Not a check on the provider.** The name and the number are what a
  person typed.
- **Not a check on the loss.** The loss is what the organisation recorded
  (ADR 0043). The record proves what the agent asked and what it was told.
  It does not prove money was lost, how much, or that the action as run
  matched the action as asked. A provider will want its own proof of loss.
- **Not a view for the provider.** The provider gets a file. It cannot
  sign in, see the claim or answer it here. One side writing down the
  other side's answer is the weakest part of this design.
- **Not agreed wording.** The checks are our reading of what a provider
  would ask. A real partner will change them. They are code, not
  configuration, so a change is a release.
- **`cleared_to_run` trusts the caller's report.** The record shows the
  action was cleared. Whether it then ran as cleared is what the agent, the
  SDK or the gateway reported.

## Consequences

- Migration 0040 adds `insure_covers` and `insure_claims`, both under
  row-level security. Community code never reads them
  (`test/edition.spec.ts`).
- Seven event types: `cover.activated`, `cover.ended`, `claim.opened`,
  `claim.submitted`, `claim.decided`, `claim.paid`, `claim.withdrawn`.
- The checks call the full evidence verify, which reads the whole log. It
  is the same cost as the insurer pack and is paid when a claim is opened,
  sent or exported, not on any agent's path.
- When a provider is signed, the likely next steps are a way for the
  provider to read and answer a claim itself, and terms that come from the
  provider signed, in place of terms a person types.
