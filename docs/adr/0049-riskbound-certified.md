# ADR 0049: Riskbound Certified

Date: 2026-12-12. Status: accepted. Changes ADR 0039 in one place: the
word "certified" is now used, for this and nothing else.

## Context

An organisation can run an attack test on itself and publish the report
(ADR 0039). The report and its badge say "attack test", and every page
about them says it is not a certification. That was right for what it is:
one test, on one day, of a policy.

It is not what an organisation wants to show a customer. A customer asks a
simpler question: is this organisation's use of AI agents under control?
One report does not answer it. The answer is a set of things that must all
be true, and stay true: a policy is live, it holds against known attacks,
keys cannot pretend to be other agents, tools are approved, people sign in
as themselves, and the thing is used and not only installed.

Riskbound already knows each of those. It reads them for a passport (ADR
0041) and checks them for requirements (ADR 0045).

## Decision

Riskbound publishes a standard and certifies organisations that meet it.

- **The standard is fixed and public.** `RB-1` has eight criteria:
  a policy is live; the last attack test held; the live policy is the one
  that test tried; the test is no more than 90 days old; only keys bound
  to their agent are accepted; agents are offered approved tools only;
  people sign in as themselves; and Riskbound checked at least 100
  actions in the last 30 days. `GET /v1/certified/standard` returns them.
- **Riskbound reads each criterion itself.** Nothing is typed in. Every
  one is a setting or a count in the organisation's own data.
- **A certificate is issued to a person.** An admin signed in as
  themselves asks for it and chooses the name on it. The certificate
  carries that name and the domain of the person's email address. An admin
  key cannot ask: it has no address.
- **It is signed.** The statement holds the standard, the name, the
  domain, the date and the criteria as they were asked. It is signed with
  the key that signs the evidence record, so anyone can check that the
  statement was not changed.
- **It is checked again and again.** Whenever the certificate's public
  page or the organisation's own page is opened, and the last check is
  older than five minutes, the standard is read again. A criterion that
  stopped holding makes the certificate lapse. When all hold again it is
  restored. Both are events. There is no grace period.
- **The public page says only what holds.** Each criterion is shown as
  met or not. The organisation's numbers, its policy and its tenant id are
  not shown.
- **The directory is a choice.** A certificate is listed only when its
  organisation asks. A certificate that lapses is taken out, and is not
  put back by itself. An entry whose last check is more than seven days
  old is left out until it is checked again; the directory checks a few
  stale entries each time it is read.
- **It can be given up.** Withdrawing a certificate stops its link at
  once. A new one can be asked for, with a new link.
- **In every edition, where the server signs.** A server with no signing
  key issues nothing.

## What "certified" means here, and does not

The word is used because it is what this is: an organisation that meets a
published standard, as checked by the body that publishes it. It is used
for this and for nothing else in Riskbound. The attack test keeps its own
name.

- **It is Riskbound's own standard, checked by Riskbound, about its own
  customers.** Nobody outside audits the organisation, the check, or
  Riskbound. Every page that shows a certificate says so.
- **It certifies a setup, not an outcome.** It says controls are in
  place and in use. It does not say the agents are safe, that the policy
  is a good one, or that nothing will go wrong.
- **It says nothing about any law or any other standard.** It is not
  ISO/IEC 42001, not the EU AI Act, not SOC 2.
- **The attack test inside it is still a fixed list** of known attacks,
  tried on the policy and the setup (ADR 0039).

## Limits, said plainly

- **The name is what the person typed.** The domain is the domain of
  their sign-in address. On a hosted service that address was reached by
  a link. Nothing checks that the name and the domain belong together, or
  that the person speaks for the organisation.
- **A free mailbox is a domain too.** A person who signs in with one gets
  a certificate that names it. A hosted service that only takes business
  addresses at sign-up does not have this.
- **A lapse is seen when someone looks.** Nothing checks a certificate
  that nobody opens. It says when it was last checked, and its badge is a
  look.
- **The count of actions can be made.** One hundred actions in thirty
  days is a low bar and can be met by a script. It shows the thing is
  wired in, not that everything goes through it.
- **An admin key can change the settings the standard reads,** as it can
  change everything else (ADR 0040). The certificate then lapses or is
  restored at the next check.
- **Two organisations can hold certificates with the same name.**

## Consequences

- Migration 0045 adds `certificates` and two functions for the public
  reads.
- `src/modules/certification/`: the standard (pure), the service and two
  controllers. Routes under `/v1/certification` for admins and
  `/v1/certified` for anyone.
- Five events: `certificate.issued`, `.lapsed`, `.restored`, `.listed`,
  `.withdrawn`. A lapse shows in the security feed at medium severity.
- A Certification page in the dashboard, with each criterion, a link to
  what fixes it, the certificate, its badge and the directory choice.
- The website gets a page for a certificate, a directory, a badge and the
  standard, and `RISKBOUND_CERTIFIED_URL` tells the dashboard where.
