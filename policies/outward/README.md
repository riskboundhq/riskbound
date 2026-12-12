# Anything a person outside will read

A reply to a customer or a public post carries your company's name. A wrong
one costs more than its size: a promise you did not mean to make, an
admission, an insult. This template sends those to a person.

It guards two tools by name, a reply and a public post, and adds two limits
that hold for every tool. The limits read what Riskbound says about each
action, so they cover tools you add later.

## What it guards

| Tool           | When an agent calls it           |
| -------------- | -------------------------------- |
| `send_reply`   | To answer a customer             |
| `publish_post` | To post something anyone can see |
| every tool     | The two limits on wording, below |

## Params

| Param             | Type         | Required         | Meaning                                           |
| ----------------- | ------------ | ---------------- | ------------------------------------------------- |
| `body`            | text         | yes              | The words that will be sent. Riskbound reads them |
| `recipient_count` | whole number | for `send_reply` | How many people the reply goes to                 |

## What it reads

| Key                               | Meaning                                              |
| --------------------------------- | ---------------------------------------------------- |
| `context.exposure.customer`       | A customer will read or receive it                   |
| `context.exposure.public`         | Anyone can see it                                    |
| `context.exposure.outward`        | Either of the two                                    |
| `context.screening.wording`       | The text makes a promise, admits fault or is abusive |
| `context.screening.wording_abuse` | The text is abusive                                  |

Riskbound knows what an action exposes when your code says so (`exposes` on
the guard, or on the tool in the gateway's config). Otherwise it reads the
tool's name, which is a guess: `send_reply` is read as reaching a customer,
`step_7` is read as nothing. State it for every tool that matters.

## Outcomes

| Request                                                | Outcome     | Policy id                        |
| ------------------------------------------------------ | ----------- | -------------------------------- |
| A reply to one customer                                | `allow`     | `reply-one`                      |
| A reply to up to 50 customers                          | `ask_human` | `reply-needs-approval`           |
| A reply to more than 50                                | `block`     | `reply-mass`                     |
| A public post                                          | `ask_human` | `post-needs-approval`            |
| Any tool: a promise or an admission to someone outside | `ask_human` | `outward-wording-needs-a-person` |
| Any tool: abuse to someone outside                     | `block`     | `outward-abuse`                  |

`outward-wording-needs-a-person` forbids acting alone. The action then waits
for a person where another rule lets a person approve it, and is blocked
where none does.

## Tune it

- To make every reply wait for a person, delete `reply-one`.
- Change the two numbers in `reply-needs-approval` and `reply-mass` together.
- The two limits apply to every tool in your policy set, including ones
  from other templates. That is their purpose: an email that makes a
  promise waits for a person too.

## Limits

- The wording check is a short list of English phrases. It finds "we
  guarantee" and "it was our fault", and misses the same thing said another
  way. It is a reason to ask a person, not a judgement of the message.
- It reads the text you send as params. Text your code does not send is not
  read.
- A tool with a name Riskbound cannot read, and nothing stated, is not
  outward to these rules. A rule on `!context.exposure.known` can send those
  to a person too.
