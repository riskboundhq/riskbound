# 0037: What a tool sends back is screened, and policy decides if the agent reads it

Date: 2026-12-10. Status: accepted. Builds on ADR 0027.

## Context

Content screening reads what an agent sends out: the params of an action
and any text the caller names (ADR 0027). It did not read what comes back.

That is the wrong way round for the attack that matters most. An agent is
rarely told to misbehave by its operator. It is told by something it read:
a web page, an email, a ticket, a file, the answer of another tool. The
wording arrives in a tool's result, the model takes it for an instruction,
and the next action is the attacker's. A review of the product on
2026-12-09 named this as the largest gap left.

The gateway is in the right place to close it. Every result passes through
it on the way to the agent.

## Decision

What a tool sends back is screened before the agent reads it, and the
organisation's policy decides whether it is delivered.

**Screening still never decides.** It is the same screening as ADR 0027,
with the same thirteen findings and no model. It reads the result and says
what it found. A policy decides what that means.

**A new action, `receive`.** A rule about results names
`Action::"receive"`:

```cedar
// Injected wording in what a tool sent back never reaches the agent.
@id("no-injected-results")
forbid (principal, action == Action::"receive", resource)
when { context.screening.injection };

// A page the agent read must not hand it a secret.
@id("no-secrets-from-the-web")
forbid (principal, action == Action::"receive", resource == Tool::"fetch_page")
when { context.screening.secrets };
```

A rule about results sees `context.tool`, `context.agent` and
`context.screening`, in the same shape as for an action. It does not see
the params: the action was decided already.

**Only rules that name `receive` are asked.** A rule written for actions,
or for every action, says nothing about results. This is deliberate. Such
rules were written before results were checked. Many read params a result
does not have, and a rule like "a secret never leaves" would withhold
every lookup that returns an email address. An upgrade must not change
what an existing policy does. A rule can name both, with
`action in [Action::"act", Action::"receive"]`.

**With no rule against it, a result is delivered.** This is the opposite
of an action, where no rule means block. A result is not a request to do
something: the tool has already run. Until an organisation writes a rule,
screening only describes, and what it finds still goes to the evidence
log and raises an alert.

**A result that cannot be checked is withheld.** If screening fails, a rule
about results errors, or Riskbound cannot be reached, the gateway does not
pass the result on. A gateway set to fail open passes it on only when
Riskbound is unreachable, never when Riskbound refused.

**The route.** `POST /v1/results/check` takes `agent`, `tool`, `text` (up
to 8 texts of 50,000 characters), and `decision_id` when a decision
allowed the call. It answers `outcome` (`deliver` or `withhold`),
`reasons`, `findings` and `recorded`. A gateway key and a bound agent key
may check results only for their own agents. A `decision_id` must be a
decision for that agent and that tool whose action could have run. At most
600 checks a minute for one agent.

**The gateway checks every result,** for checked tools and for read-only
tools. A read-only tool's call is still not checked, but a lookup is where
injected wording usually arrives. An error a tool returns is checked too:
that text reaches the agent as well. A withheld result is replaced by a
message that names the rule and says the tool was called, so the agent
does not try again as if nothing happened. `results.check: false` in the
gateway's config turns it off.

**The SDKs carry the answer.** `checkResult` in TypeScript and
`check_result` in Python ask the same route. They do not decide
(ADR 0005): on `withhold` the caller must not hand the result to the
model.

**What is recorded.** A `result.screened` event when something was found
or the result was withheld: the agent, the tool, the outcome, the rules,
and the findings as codes and places with the length and SHA-256 of each
text. Never the text. A clean result that is delivered leaves no record:
it is the common case, and a record of each would double the log for no
finding.

**Alerts.** A result that carries injected wording or a secret raises the
same alert as an action that does (ADR 0030), saying that it was a result
and whether it was withheld.

## Limits, said plainly

- **Fixed patterns, as before.** Screening finds wording it knows. An
  instruction that is reworded, translated or split across results gets
  through. This lowers the risk. It does not end it.
- **The tool has already run.** Withholding a result does not undo what
  the tool did. A refund that was made stays made; only its answer is
  kept from the agent.
- **Text only.** A picture, audio or a file in a result is not read. Text
  hidden inside one is not found.
- **Long results are read in part.** The gateway sends up to about
  400,000 characters. Past that it says so, and a rule can ask
  `context.screening.truncated`.
- **Through the gateway it is automatic. Through an SDK it is not.** Code
  that calls a tool itself has to call `checkResult` and act on the
  answer.
- **One more request for each tool call.** About the cost of a decision.
- **An older Riskbound has no such route.** A gateway that finds none says
  so once in its log and delivers results unchecked, as it did before.
- **No person is asked.** A result is delivered or withheld. Holding one
  for a person to read is not built.

## Consequences

- No migration. One new event type, `result.screened`.
- `evaluateResultPolicy` in the policy engine picks the rules that name
  `receive` by reading each rule's scope, and adds the default that
  delivers.
- The dashboard shows result alerts on the Alerts page. The decision log
  does not show result checks yet.
- The simulator and policy replay still ask about actions only.
