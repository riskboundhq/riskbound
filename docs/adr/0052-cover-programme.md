# ADR 0052: The cover programme

Date: 2026-12-12. Status: accepted. Built and switched off. It is not to
be switched on before a lawyer who knows insurance law has read the
terms and said who may be the provider.

## Context

Cover so far (ADR 0044) is an Enterprise feature: a person records the
terms of one guarantee agreed with a provider they found themselves. A
small organisation on Riskbound Cloud has no provider to name.

The direction is connect, govern, certified, covered: an organisation
that governs its agents and can prove it should be able to get cover for
what remains, for a small fee. Whether Riskbound itself may stand behind
that cover, or a licensed carrier must, is a legal question that is not
settled. The mechanics are the same either way, so they are built once,
with the provider as a setting.

## Decision

- **A programme has one provider, one yearly cap and one set of terms.**
  The operator of a hosted Riskbound sets them: `COVER_PROGRAMME=on`,
  `COVER_PROGRAMME_PROVIDER`, `COVER_PROGRAMME_CAP_MINOR`,
  `COVER_PROGRAMME_CURRENCY`, `COVER_PROGRAMME_TERMS_VERSION` and
  `COVER_PROGRAMME_TERMS_URL`. With any of them missing the programme is
  off: no offer is shown, nobody can join, the dashboard has no link.
- **Who may join is three fixed rules,** read from the organisation's
  own record: it holds a certificate that is in force (ADR 0049), its
  actions have been checked for at least 30 days, and at least 100 were
  checked in the last 30.
- **A person joins by accepting the terms.** Not a key. The version
  accepted must be the one on offer. The provider, the version, the
  address of the terms, the cap and the currency go on the signed record
  as they stood, and are kept with the enrolment, so a later change of
  settings does not change what was agreed.
- **A claim is put in from an incident** (ADR 0050), for an amount. The
  record is read against it and five facts are written down: a decision
  in the incident is on the signed record; every decision was made after
  the terms were accepted; the incident records at least the amount in
  losses and costs; the amount fits under what is left of the cap; the
  certificate is in force today. A fact that fails does not stop the
  claim. Every line goes to the provider.
- **The provider decides, and the operator records it.** `GET
/v1/operator/programme/claims` is the queue across organisations.
  `POST .../decide` records approve (with an amount) or decline, with a
  reason. `POST .../paid` records that an approved claim was paid.
- **The cap is the one rule the server enforces on a decision.** An
  approval is refused if it is more than was claimed, or more than is
  left under the cap in the year of the enrolment it falls in. Years run
  from the day the terms were accepted. Approved and paid claims count;
  waiting ones do not.
- **It is in the core, not the Enterprise edition,** because Riskbound
  Cloud runs the core. Enterprise cover (ADR 0044) is unchanged.

## Limits, said plainly

- **Riskbound software gives no cover and decides no claim.** It checks
  who may join, records what was agreed, reads its record against a
  claim and keeps the cap. The provider named in the terms gives the
  cover on those terms.
- **Nobody checks the provider.** The server takes the name it is given.
  Whether that provider may lawfully give this cover, in which places,
  and whether a fee may be charged for it, is for the operator and its
  lawyers. If the provider is to be Riskbound Inc. itself, that is a
  warranty and a decision of the company, not of this code.
- **No fee is charged or shown here.** The price is whatever the terms
  say. Billing (ADR 0051) does not bill it.
- **No money moves.** "Paid" is a record that the provider paid.
- **A passing check is not a decision to pay,** and a failing one is not
  a refusal. Losses and costs in an incident are the organisation's own
  account and nobody has audited them.
- **Eligibility is checked when joining, not every day.** An
  organisation whose certificate lapses stays enrolled; a claim then
  shows the certificate is not in force.
- **The operator's decision is recorded by the name it gives,** behind
  the operator key. There are no roles among operators.
- **Leaving does not end claims already in.** What the terms say about
  them is for the terms.
- **One programme for a server.** No tiers, and no cover for one agent
  or one action; that is Enterprise cover.

## Before it is switched on

1. A lawyer reads the terms and settles who the provider is.
2. The terms are published at an address that does not change for a
   version.
3. The site says only what the terms say. Until then the site says cover
   on Cloud is planned.

## Consequences

- Migration 0048 adds `programme_enrolments` and `programme_claims`, and
  one function that crosses tenants for the operator's queue.
- `src/modules/programme/`. Routes under `/v1/programme` for admins and
  `/v1/operator/programme` for the operator.
- Six events: `programme.enrolled`, `.left`, `.claim_submitted`,
  `.claim_withdrawn`, `.claim_decided`, `.claim_paid`.
- A Cover programme page in the dashboard, in the menu only where the
  programme is open or was joined.
- The deploy workflow passes the Stripe and programme settings through.
