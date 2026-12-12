# ADR 0048: Wording that commits the organisation

Date: 2026-12-12. Status: accepted. Adds to ADR 0027.

## Context

Content screening reads what an agent is about to send for secrets,
personal data and wording that tries to take over a model (ADR 0027).
Those are things that should not be in the text at all.

There is a second kind of harm, which is the organisation's own words. An
agent that tells a customer "we guarantee delivery by Friday" has made a
promise in the organisation's name. One that writes "it was our fault"
has conceded something a lawyer would want to see first. One that insults
a customer has done the damage by sending. None of these is a secret or an
injection, and none has an amount. With ADR 0047 a policy can tell that an
action reaches someone outside; it could not tell what the action says.

## Decision

Screening gains a fourth group, `wording`, with three findings.

- **`wording_commitment`:** a promise or a guarantee. "We guarantee", "I
  promise", "we will refund you in full", "money-back guarantee", "no
  questions asked".
- **`wording_admission`:** conceding fault or liability. "We are liable",
  "it was our fault", "we accept full responsibility", "we admit that we".
- **`wording_abuse`:** abuse aimed at the reader, from a short fixed list.
- **Fixed patterns, as for the rest of screening.** No model. A finding is
  explainable and repeatable, and it finds what its pattern describes.
- **It is read only in what an agent sends:** the params of an action and
  any text sent to be screened with it. It is not read in what an agent
  receives, such as a tool's result, a recorded step of a run or a tool's
  description. A promise on a web page is somebody else's.
- **A policy reads `context.screening.wording`** and a flag for each of
  the three. With `context.exposure.outward` a single rule sends a promise
  to anyone outside to a person, whatever the tool.
- **Older rules decide as they did.** `context.screening.any` and
  `context.screening.findings` keep their meaning: secrets, personal data
  and injected wording. The wording group does not count in them. A rule
  written on `any` before this existed is not made stricter by it.
- **It is recorded as the rest is:** the code and the place, never the
  text. The method is now `s2`. Everything `s1` found, `s2` finds.
- **It describes and never decides.** A new template, `policies/outward`,
  shows the rules: a promise or an admission to someone outside waits for a
  person, abuse is blocked.

## Limits, said plainly

- **English only, and a short list.** "We guarantee" is found. "You have
  my word", "consider it done" and the same promise in another language
  are not. A clean result does not mean the message is safe to send.
- **It reads phrases, not meaning.** "We guarantee nothing" is found as
  a commitment, because the phrase is there. A person approving it will
  see that it is fine; a policy should ask a person, not block.
- **It will find ordinary support language.** "No questions asked" is a
  normal returns policy for some organisations. Scope the rule to the
  tools and the exposure where a promise matters.
- **Abuse is a list of words.** It does not judge tone, sarcasm or
  rudeness that uses none of them.
- **It reads the text the caller sends.** A reply whose body is not in
  the params, and not sent to be screened, is not read.
- **Alerts do not use it.** No alert is raised for a wording finding. A
  policy decides what happens.

## Consequences

- Three new finding codes and the group `wording` in
  `src/modules/screening/screening.ts`. `screen()` takes an option to
  leave the group out, used for results, run steps and tool descriptions.
- `context.screening` gains `wording` and three flags.
- The dashboard shows the three findings by name.
- A thirteenth policy template, `policies/outward`.
- No migration: the findings are stored where the others are.
