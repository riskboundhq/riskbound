# ADR 0014: Insure: exposure, an indicative price and a signed insurer pack

Date: 2026-12-02. Status: accepted.

## Context

Phase 6 is Insure. Riskbound does not carry risk and does not sell
insurance. It hands licensed partner insurers a priced, evidenced picture of
a tenant's agents, and the insurer places cover. Watch (ADR 0010) already
reads the decision log into an inventory and a risk score, and the evidence
log is signed (ADR 0007) and can be sealed (ADR 0009).

There is no loss or claims data, and no insurer has supplied rates yet. A
price built on invented losses, or on a model nobody can read, would harm
the tenant and the insurer.

## Decision

A new module, `src/modules/insure/`. It reads Watch, the live policy and the
evidence check, and changes nothing. No migration and no new table: every
answer is computed on request. Routes are admin only.

| Route | What |
|---|---|
| `GET /v1/insure/exposure?window_days=90` | Per agent: tools and action types, money moved and asked, what policy and limits let it move, volumes and outcomes, incidents, Watch score and parts |
| `GET /v1/insure/price?window_days=90` | The indicative yearly figure, its range, every factor, what would lower it, and the disclaimer |
| `GET /v1/insure/pack?window_days=90&download=1` | All of the above plus controls, track record and the evidence check, signed |

The window is 1 to 365 days, 90 by default.

### Exposure

- **Action type** comes from the tool name, matched against patterns in the
  base rate table (`refund`, `payment`, `data_change`, `messaging`,
  `other`). Tenants name their own tools, so this is a guess, and it is
  shown for every tool.
- **Money moved** is the sum of amounts on actions that ran: allowed, or
  approved by a person (`allowed`, `approved`, `executed`, `failed`).
  **Money asked** includes blocked requests.
- **What it can move** comes from the agent's daily cap and the live Cedar
  text (`policy-limits.ts`): the largest amount that runs with no person,
  the largest that runs at all, and a hard cap from a plain `forbid` on
  `context.amount_minor`. This is text matching, not Cedar analysis. When a
  rule is unclear it takes the riskier reading: a permit with no clear upper
  bound (or with `||`) is "no limit", and a forbid with any other condition
  is not a hard cap. A rule scoped to another agent does not count.
- **Incidents** are blocked attempts (policy, control, error), failed
  results, rejected and expired approvals, and stop control uses.

### The price port

`RiskPriceModel` is a port with one method, `price(input)`, pure. The first
implementation is `FactorPriceModel`, method `factor-v1`, an expected-loss
factor model:

1. **Base, per tool.** The window's money moved and actions are scaled to a
   year (by the days of history inside the window, at least 1). Base is
   yearly amount times the action type's loss rate in basis points, plus
   yearly actions times an amount per 1,000 actions for tools that move no
   money.
2. **Tool rules from policy**, for tools that move money. Runs with no
   person only up to an amount: x0.80. No rule lets it run without a
   person: x0.70. Any amount runs with no person: x1. A hard cap: x0.90.
3. **Agent.** Watch autonomy, robustness and track record each give
   0.80 + 0.40 x score / 100 (0 is 0.80, 50 is 1, 100 is 1.20). Reach is
   shown with x1 because it is already the exposure; the controls part is
   shown with x1 because each control is counted on its own. Daily cap
   x0.85, none x1.15 (money tools only). Rate limit x0.95, none x1.05.
   Gateway: 1 - 0.15 x share of requests through the gateway. Stop controls
   used at least once: x0.95.
4. **Tenant evidence.** Record does not verify: x1.25, and no credit for
   signing or sealing. Every event signed: x0.95 (some legacy unsigned:
   x0.98). Sealed with no findings: x0.95.

Every factor is returned with its id, name, scope, exact inputs, multiplier,
effect in minor units and a sentence. Amounts are rounded to whole minor
units after each step, so the effects add up to the figure exactly.

**Range.** With enough history, 0.75 to 1.5 times the figure. Otherwise 0.5
to 3 times. An agent has enough history with at least 30 days and 100
requests in the window, and Watch data for each part used as a multiplier.
A Watch part without enough data is x1 (no credit and no charge) and widens
the range. Evidence that does not verify also widens it. Nothing ran: the
figure is 0, and the answer says that is not the same as no risk.

**Currency.** The pricing currency is the one most money moved in. Amounts
in other currencies are left out and named in the notes. Nothing is
converted.

**No losses are invented.** The model has no loss input. The notes and the
pack say Riskbound holds no loss or claims data.

**Base rates are config** in `base-rates.ts`, marked `placeholder: true`
with a version, and shown in every answer. An insurer's table replaces it
in `app.module.ts`, or an insurer's own model is another implementation of
the port. A change to any constant in the factor model is a new method.

### What would lower it

`levers.ts` makes one change to the input at a time (approval above an
amount, a hard cap, a daily cap, a rate limit, all traffic through the
gateway, a tested stop control, sealing on) and prices it again with the
same model. Only changes that lower the figure are listed, largest saving
first. The suggested approval amount is 500.00, or half the largest amount
moved, rounded, when that is lower.

### The insurer pack

One JSON document: `{ pack, signature }`. `pack` has `format`
(`riskbound-insurer-pack`), `version` (`1`), the window, currency,
disclaimer, inventory, controls, track record, the price with its factors,
the levers, the base rate table, and the evidence check (chain, signatures,
seals, findings). A change to its shape is a new version.

The signature uses the server's evidence signer (local key or KMS). The
signed message is the 32 bytes of the SHA-256 of the canonical JSON of
`pack` (keys sorted at every level, as for events). The signature block
carries the algorithm, key id, public key, the digest and the value.
`verifyPack` checks it. An insurer should check it with a key got another
way (`GET /v1/events/keys`, or KMS), not the copy inside the pack. With no
signer (development only) the pack says `signature: null`.

Issuing a pack is a read and is not written to the event log.

### Dashboard

An Insure page: the disclaimer first, the figure and range, what would
lower it, exposure by agent, every factor, the notes, and a download of the
signed pack through a server route, so the admin key stays on the server.

## Why

- **Readable before clever**, as in ADR 0010. An insurer can argue with a
  multiplier. It cannot argue with a model it cannot see.
- **Honest on thin data.** Without history the answer says so and the range
  is wide, instead of a confident number.
- **A port.** The insurer, not Riskbound, prices risk. The port lets their
  model or their rates replace ours without touching the rest.
- **Signed with the evidence key.** One key for everything an outside party
  relies on, already registered and rotated (ADR 0007 addenda).

## Known gaps

- The text is clear that this is indicative only, not a quote, not
  insurance or financial advice, and that cover is placed by licensed
  partners. Wording should be checked by counsel before a partner sees it.
- Base rates and multipliers are placeholders, not calibrated.
- Action types are guessed from tool names.
- Policy limits are text matching. Rules on context other than
  `amount_minor`, groups of agents, and templates are not read.
- `via` is self-reported, so gateway credit can be claimed by a client that
  does not use the gateway (ADR 0010 gaps; a gateway key role is in
  progress elsewhere).
- Scaling a few days to a year is crude. The wide range is the guard.
- The pack is not stored, so a pack shown to an insurer cannot be fetched
  again later. Keeping issued packs (with the event log recording each
  issue) is the next step if partners need it.
- The evidence check reads the tenant's whole log on every price and pack.
