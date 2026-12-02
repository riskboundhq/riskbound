# Sending external email

Email that leaves the company cannot be taken back. Watch for mass sends,
files sent to outsiders, and domains you never want to mail.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `send_email` | To send a message from a company mailbox |

## Params

| Param | Type | Required | Meaning |
|---|---|---|---|
| `recipient_domains` | list of strings | yes | Each distinct domain in To, Cc and Bcc, lowercase. `["example.com", "customer.test"]` |
| `recipient_count` | whole number | yes | Total recipients across To, Cc and Bcc |
| `has_attachment` | boolean | yes | `true` if any file is attached |

Work these out in your code from the message you are about to send, not from
what the model says it will send.

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Only internal domains, up to 50 recipients | `allow` | `email-internal` |
| Up to 3 recipients, no attachment | `allow` | `email-external-small` |
| Up to 500 recipients | `ask_human` | `email-needs-approval` |
| More than 500 recipients | `block` | `email-mass-send` |
| Any denied domain | `block` | `email-denied-domains` |

## Tune it

- Replace `"example.com"` in `email-internal` with your own domains.
- Edit the deny list in `email-denied-domains`.
- To make every outside email wait for a person, delete
  `email-external-small`.
