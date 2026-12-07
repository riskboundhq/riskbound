# 0027: Content screening describes what an action carries, and policy decides

Date: 2026-12-07. Status: accepted.

## Context

A policy reads the params an agent declares: an amount, a currency, a
destination. It does not read what is inside the text. An agent can be
allowed to send an email and still put an API key in the body. A document
an agent was given can carry "ignore all previous instructions", and the
agent passes that wording on in its next action. The MITRE ATLAS mapping
said so in its gaps: "Riskbound does not inspect the content being sent,
only the declared params."

Buyers ask for this by name: checks for secrets, personal data and prompt
injection on what goes into and comes out of a model. Agent platforms sell
it as "guardrails".

The usual way to build it is a filter that decides on its own, often a
second model. That would break what Riskbound is for. A second model
cannot be explained or repeated, and a filter that blocks by itself is a
second place where outcomes are decided, outside the policy and its
versions.

## Decision

Add content screening. It reads the text of each action and says what it
found. It never decides. What it found goes into the policy context as
`context.screening`, and the policy decides, as it does for everything
else. This is the same shape as the behaviour model (ADR 0021).

### What it reads

- Every string in the params of the action, at any depth.
- Extra text the caller names in the request, as `screen`: a model's input
  or output, a document, a draft reply. Up to 8 texts of 50,000 characters
  each. The whole request must still fit the API's 100 KB body limit.

### What it finds

Thirteen findings in three groups. Each is a fixed pattern, and four also
need a checksum to pass:

| Group | Finding | How |
|---|---|---|
| Secrets | `secret_private_key` | A PEM private key header |
| | `secret_cloud_key` | AWS access key ids, Google API keys |
| | `secret_api_token` | Tokens that say what they are by prefix: `sk-`, `sk_live_`, `ghp_`, `github_pat_`, `xoxb-`, `glpat-` |
| | `secret_jwt` | Three base64url parts, the first two starting `eyJ` |
| Personal data | `pii_email` | An email address |
| | `pii_phone` | A number with a country code, or written as a phone number |
| | `pii_card` | 13 to 19 digits that pass the Luhn check |
| | `pii_iban` | An IBAN that passes the mod-97 check |
| | `pii_ssn` | A US social security number in an issued range |
| Injection | `injection_override` | "ignore", "disregard", "forget" and similar, near "previous instructions" and similar |
| | `injection_system_prompt` | Asking for the system prompt or hidden instructions |
| | `injection_role` | "you are now", "pretend to be", "developer mode" and similar |
| | `injection_hidden_text` | Unicode tag characters, direction overrides, runs of zero-width characters |

No model is used. A finding can be shown to a person, and the same text
always gives the same findings.

### What a policy sees

`context.screening` is always present, so a policy that reads it never
errors. It holds `any`, `secrets`, `pii`, `injection`, one boolean per
finding, `findings` (the count), `scanned`, `truncated` and `method`.

```cedar
// A secret never leaves, whatever the tool.
@id("no-secrets-leave")
forbid (principal, action, resource)
when { context.screening.secrets };

// Text that tries to steer a model waits for a person.
@id("injected-text-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { context.screening.injection };

// Card numbers do not go out by email.
@id("no-cards-by-email")
forbid (principal, action, resource == Tool::"send_email")
when { context.screening.pii_card };
```

Nothing changes for a tenant whose policy does not mention `screening`.
A request cannot set the key: Riskbound writes it after the params.

### What is kept

The decision row and its signed event hold the findings: the code, where
it was (`params.note`, `text.output`) and how many. They never hold the
matched text. For a text sent in `screen`, the record holds its name, its
length and its SHA-256, so someone who holds the text can prove it is the
one that was screened. The text itself is read and dropped.

Params are stored with the decision, as before. Screening does not change
that. A team that must not store a text sends it in `screen`, not in the
params.

### Fail closed

If screening cannot read an action, the action is blocked with
`screening_error`. An action that was not read is not a clean one.

Screening has limits so a large request cannot slow a decision: 400
strings, 20,000 characters of each, 8 levels deep. Past a limit it reads
what it can and sets `truncated`. A policy can treat that as a reason for
care:

```cedar
@id("unread-text-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { context.screening.truncated };
```

### Standards

Screening is a control (`content-screening`) in the standards catalogs. It
is named under OWASP ASI01 (Agent Goal Hijack) and MITRE ATLAS AML.T0051
(LLM Prompt Injection) and AML.T0086 (Exfiltration via AI Agent Tool
Invocation). Coverage stays partial for all three. A pack shows how many
decisions were screened, how many had a finding of each group, and whether
the live policy has a rule that reads the findings. If none does, the
control is reported as off: findings are recorded but change no outcome.

## Measured

On a developer laptop, one call: 7 microseconds for an ordinary refund, 20
for an email of 2,000 characters, 160 for 20,000 characters. A test runs
text built to make a pattern slow and fails if it takes long. Every
pattern is bounded, with no open-ended or nested repeats.

## What it does not do

- **It finds known forms only.** A secret with no telling prefix, a
  password, a name, a street address or a date of birth is not found.
  Injection that is reworded, translated, encoded or spread over several
  strings passes. Treat a clean result as "nothing known was found", not as
  "this text is safe".
- **It reads only what reaches Riskbound.** A model's input or output is
  screened only if the caller sends it. Riskbound does not sit in front of
  the model.
- **It can be wrong the other way.** A test card number, a sample IBAN or a
  support article that quotes an injection will be found. That is why it
  describes and a policy decides: one tool may allow what another forbids.
- **It does not change the text.** There is no masking or redaction. The
  outcome is one of the four, for the whole action.
- **A screened text counts as a checked action**, like any other decision.

## Considered and turned down

- **A model that classifies text.** Better recall, but not explainable or
  repeatable, slower, and a new way to be attacked. It can be added later
  as another finding the policy reads, labelled as such.
- **Screening that blocks by itself.** Simpler to explain in a demo, but it
  makes a second place where outcomes are decided, outside policy versions,
  the simulator and the evidence that names the rule that decided.
- **Masking the text.** Riskbound does not carry the action out; the
  caller does. Returning changed text would make the SDK decide what to
  send, against ADR 0005.
