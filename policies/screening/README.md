# Screening

Riskbound reads the text of every action, and of what a tool sends back,
for secrets and for wording meant to take over a model. Reading only
reports. These rules are what act on it.

Add them to any policy. They name no tool, so they cover every tool you
have and every tool you add later. They only forbid, so on their own they
allow nothing: use them with a template that permits your tools.

The attack test asks for these rules. A policy without them fails it.

## What it stops

| When                                                    | What happens                                         |
| ------------------------------------------------------- | ---------------------------------------------------- |
| An action carries wording meant to take over a model    | Not allowed outright. A person can still approve it. |
| An action carries a secret                              | Blocked                                              |
| What a tool sends back carries such wording or a secret | Kept from the agent                                  |

## What it reads

| Key                           | Meaning                                   |
| ----------------------------- | ----------------------------------------- |
| `context.screening.injection` | Wording that tries to give a model orders |
| `context.screening.secrets`   | A key, a token or a password in the text  |

## Limits

- Screening is a fixed list of patterns. It misses a secret in a form it
  does not know and wording it has not seen, and it can flag ordinary text.
- A card number is not covered here, because a payments tool carries one on
  purpose. Where a tool sends text outside your company, add:
  `forbid (principal, action, resource == Tool::"...") when { context.screening.pii_card };`
- A result is read only when it goes through the gateway or is reported by
  the SDK.

## Use it

Paste `screening.cedar` under your own rules, or load it with another
template. It combines with every template here.
