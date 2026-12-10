# ADR 0043: What a failure cost, a price that reads it, and a pooled benchmark

Date: 2026-12-11. Status: accepted.

## Context

ADR 0014 built an indicative price and a signed insurer pack, and said in
its first lines what was missing: "There is no loss or claims data." The
price is base rates times exposure, the base rates are placeholders, and
the pack says `loss_data: none`.

An insurer prices on losses. Without them the pack is a description of
controls, which is useful and is not what a quote is made from. And one
organisation's losses are thin: an underwriter wants to know how it
compares.

Riskbound cannot find a loss. It sees the action, not what the action cost
a week later. So the losses have to be told to it.

## Decision

Three things. Recording losses and the benchmark are in every edition.
The price and the pack stay Enterprise (ADR 0014, 0018).

### 1. A person records what a failure cost

`POST /v1/losses`, and a Losses page. A loss has:

- the decision it came from, or none. With a decision, the agent, the
  tool, the currency and the time come from it, and the loss keeps what
  Riskbound had answered. With none, the person names the agent: the
  action never went through Riskbound, which is worth knowing in itself.
- a kind: wrong amount, wrong person or account, done twice, should not
  have run, nobody allowed it, data changed or lost, something else
- the amount lost, and what came back so far, in minor units of one
  currency
- open or closed. Closed is final until someone opens it again.
- a note, in the person's own words

Recording a loss and changing its figures or its state are events,
`loss.recorded` and `loss.updated`, with the amounts and who did it. The
note is kept on the row only: it is free text about what went wrong, and
the record is for ever.

`GET /v1/losses/figures` adds them up for each agent and currency beside
the money that agent's actions moved in the same window, and gives a loss
rate in basis points.

### 2. The price reads recorded losses

The factor model becomes `factor-v2`, as ADR 0014 requires of any change
to it. One factor is added for each agent, after its controls:

1. The agent's net recorded losses in the window, in the pricing
   currency, are scaled to a year.
2. They get a weight of the square root of (losses / 30), at most 1. One
   loss weighs 18%, eight weigh 52%, thirty or more weigh all.
3. The blend is weight times the yearly losses plus the rest times the
   figure so far.
4. **The figure never goes down.** If the blend is lower than the figure
   the model reached without losses, the figure stays.

The last rule is the important one. Losses are recorded by the
organisation being priced. An empty list could mean nothing was lost, or
that nobody wrote it down, and nothing here can tell the two apart. So a
clean record earns no credit, and a bad one costs. An insurer that audits
the losses can decide otherwise in its own model, which is what the port
is for.

The factor is shown like every other, with its inputs: how many losses,
how many from actions that were never checked, gross, recovered, net, the
yearly figure and the weight.

### 3. The pack carries the losses

Pack version 2. `track_record.loss_data` now says the losses are recorded
by the organisation itself and not audited, and `track_record.losses`
lists, for each agent and currency: the count, how many were never
checked, gross, recovered, net, the money moved, the loss rate, and the
count and net by kind. No note and no name of a person.

### 4. A pooled benchmark

Five ratios, each worked out inside one organisation and then pooled:

| Ratio                    | What it is                                                                   |
| ------------------------ | ---------------------------------------------------------------------------- |
| `blocked_share`          | Actions blocked, of all checked                                              |
| `held_share`             | Actions sent to a person, of all checked                                     |
| `failed_share`           | Actions that ran and were reported failed, of all that ran                   |
| `losses_per_10k_actions` | Recorded losses for each 10,000 actions that ran                             |
| `loss_rate_bps`          | Net recorded losses, of the money moved, in the organisation's main currency |

For each, the benchmark gives the middle organisation and the middle half
(the 25th and 75th percentiles), and how many organisations stand behind
it.

- **Off by default, and give to get.** An organisation is counted only if
  an admin turned it on, and only an organisation that is counted can read
  it. Turning it on or off is an event.
- **Never fewer than five.** A ratio fewer than five organisations have is
  left out. An organisation counts once it has 100 checked actions in the
  period.
- **One function does it.** It crosses tenants, so it is a database
  function that returns only those rows. The floor of five and the opt-in
  are in the function, where no caller can change them. Nothing is
  converted: each ratio is taken in an organisation's own main currency.

`GET /v1/benchmark` gives an organisation the pooled figures with its own
beside them. `GET /v1/operator/benchmark` gives the operator the pooled
figures alone, to publish.

## Limits, said plainly

- **Losses are self-reported.** Nobody audits them. Every place they are
  shown says so.
- **A clean record proves nothing,** which is why it lowers nothing.
- **The weight is a rule of thumb.** Thirty for full weight is a
  placeholder like the base rates, and an insurer will have its own.
- **One currency.** The price reads losses in the pricing currency. Losses
  in another are in the pack and not in the figure.
- **The benchmark is small until it is not.** With fewer than five
  organisations counted it says nothing, and with five the middle half is
  three organisations wide. It describes those who opted in, who are not a
  sample of anyone else.
- **Quartiles of a small pool say something about its members.** With
  five organisations, someone who knows four of them can work out a range
  for the fifth. Five is a floor, not a promise of anonymity. The
  operator can raise it by changing the function.
- **The loss ratios in the benchmark are as complete as the recording.**
  An organisation that records nothing pulls them down.
- **Still indicative.** Nothing here is a quote, an offer of insurance, or
  advice. Riskbound does not carry risk.

## Consequences

- Migration 0039 adds `losses`, `tenants.benchmark_opt_in` and the
  function `riskbound_benchmark`.
- Three event types: `loss.recorded`, `loss.updated`,
  `tenant.benchmark_opt_in_changed`. The security feed has a `loss`
  category, with the kind and the ids and without the amounts.
- The price method is `factor-v2` and the pack version is `2`. Anyone who
  reads a pack should check both.
- A hosted service that offers the benchmark must say so in its privacy
  policy before anyone turns it on.
