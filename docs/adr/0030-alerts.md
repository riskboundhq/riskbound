# 0030: Alerts tell a person, and never decide

Date: 2026-12-09. Status: accepted.

## Context

Riskbound already knows when something is off. An agent is blocked again
and again. Screening finds a key in what an agent tried to send. The
behaviour model scores an action far from the agent's normal. A risk score
climbs. Someone turns on the kill switch. All of it is recorded, and all of
it is silent: a person finds out only by opening the dashboard.

The one thing Riskbound pushes to a person is an approval request. That
covers an action a policy chose to hold. It does not cover the action a
policy blocked ten times in a minute, which is often the more urgent one:
the agent is broken, or someone is steering it.

Buyers ask who gets told. A control nobody is watching is half a control.

## Decision

Add alerts. An alert is a short record that says something needs a look.
It is raised from decisions and events that are already recorded, shown in
the dashboard, and sent to people once.

### An alert never decides

This is the same rule as the behaviour model (ADR 0021) and content
screening (ADR 0027), one step further out. Those two describe an action
to the policy, and the policy decides. An alert does not even reach the
policy. It is raised after the answer is given. It cannot change an
outcome, delay it or fail it.

In code: the decision path hands over what it decided and moves on. It
does not wait. Nothing the alert code does can throw into a decision. If
alerts cannot be stored at all, decisions go on exactly as before, and a
test deletes the table to prove it.

An allowed action with nothing found costs no query: the check that
something might be worth an alert reads only what the decision already
holds.

To make an alert stop something, write a policy rule on the same signal.
`context.screening.secrets` and `context.behaviour.score` are there for
that.

### What raises one

Seven kinds. Each has one rule, on by default, which an organisation can
turn off or tune.

| Kind | Raised when | Default |
|---|---|---|
| `blocked_repeatedly` | One registered agent is blocked N times within M minutes | 5 in 10 minutes |
| `secret_found` | Screening finds a secret in an action | on |
| `injection_found` | Screening finds wording that tries to steer a model | on |
| `unusual_action` | The behaviour model scores an action at or above a line, once it has learned the agent | 80 of 100 |
| `risk_score_high` | A saved risk score is at or above a line | 70 of 100 |
| `kill_switch_on` | The kill switch is turned on | on |
| `evidence_check_failed` | A check of the evidence log does not pass | on |

`blocked_repeatedly` counts only registered agents. A caller can send any
agent name it likes, and each would otherwise open its own alert.

### Raised once

At most one open alert for each kind and agent. A repeat adds to its count
and updates its numbers. It tells nobody again. A unique index in the
database holds this, so two decisions at the same moment cannot open two.

A person resolves an alert. The same thing happening again then opens a
new one, and people are told again. After a resolve, `blocked_repeatedly`
counts only blocks since the resolve, so the very next block does not
bring it straight back.

`kill_switch_on` closes itself when the switch is released.

### What an alert holds

Counts, codes, names and ids: how many blocks, which finding codes, which
tool, which decision. Never the params of an action, never screened text,
never the reason a person typed for a kill switch. An alert goes to a
Slack channel or an inbox, and those are not places for customer data. The
decision id leads back to the full record for someone with the right to
read it.

### Where it goes

Behind a port, `AlertNotifier`, like approvals:

- The dashboard, always. The Alerts page lists open and resolved alerts.
- Slack. The channel the organisation chose for approvals (ADR 0011), or
  the server's Slack webhook when there is no Slack app.
- A webhook the operator of the server sets, `ALERT_WEBHOOK_URL`. The alert
  is posted as JSON with `ALERT_WEBHOOK_SECRET` as a bearer token. The
  receiver turns it into an email, a page or a ticket.
- The log, always.

A sender that fails is logged and does not stop the others. The alert is
stored first, so it shows in the dashboard whatever happens to delivery.

### Who may do what

Anyone who can read the dashboard reads alerts. An approver or an admin
resolves one. Only an admin changes the rules. Agent and gateway keys
reach none of it.

### What is evidence

A change to the rules is an event in the signed log,
`alerts.settings_changed`, with who made it and the rules before and
after. Turning an alert off is a decision someone may have to answer for.

Alerts themselves are not evidence. Like saved risk scores they are a read
model: every alert can be traced to decisions and events, which are
signed. Raising and resolving write no event.

## Consequences

- People hear about the things the records already showed. The dashboard
  stops being the only way to find out.
- There is no webhook an organisation can set for itself on a shared
  server. A URL a tenant chooses is a way to make the server call
  addresses inside its own network, and guarding that well is its own
  piece of work. For now the operator names one address for the whole
  server. On a server one organisation runs for itself this is the same
  thing.
- Riskbound sends no email itself. The API has no mail sender, by choice
  so far. Email goes through the webhook.
- An alert is raised by the API process that made the decision, after the
  answer. If that process stops in the same instant, the alert is lost.
  The decision and its event are not. The next block raises it.
- Rules are remembered for 30 seconds in each API process. A change made
  through one process takes up to that long to reach another. There is one
  process today (ADR 0008).
- `evidence_check_failed` is raised only when someone or something runs
  the check. Riskbound does not yet run it on a timer.
- No alert on a failed approval, on spend nearing a cap, or on an agent
  going quiet. Each is a new kind behind the same rule shape.

## Alternatives

- **Let alerts block.** An alert that stops an action is a second place
  where outcomes are decided, outside the policy and its versions. The
  same reason screening and the behaviour model do not decide.
- **Raise inside the decision's transaction.** It would never lose an
  alert. It would also put a count query and a write under the lock that
  orders the evidence chain, on every blocked action, and make a decision
  wait for it. The decision path is the one place that must stay small
  (`docs/benchmark.md`).
- **One alert for every occurrence.** A broken agent blocked 500 times
  would send 500 messages, and people would mute the channel.
- **A rule language.** Thresholds on seven fixed kinds cover what is
  recorded today, and a person can read all of them on one page. Cedar
  already exists for rules that decide.

## Addendum, 2026-12-09: email on a hosted service

On a hosted service, an organisation that has not set up Slack saw its
alerts only in the dashboard. The operator's own webhook does not help it:
that reaches the operator.

The API still sends no email. Where the operator has set a receiver for
its own notices (`USAGE_ALERT_WEBHOOK_URL` with the operator key, ADR 0025
and 0026), a raised alert is now handed to that receiver as `alert.raised`,
with the organisation's name and the address its invite was sent to. The
receiver sends the email. For Riskbound Cloud the receiver is a route on
the website.

- **What is handed over:** the alert's summary, its kind, the agent's name
  and the time. Not the alert's numbers, and never an action's params or
  text.
- **Who is told:** the organisation. The operator is not copied. What an
  organisation's agents did is its own to read (ADR 0026).
- **No address, no call.** An organisation that did not come from an invite
  has no contact address, and nothing is sent anywhere.
- **Once.** As with every sender, only when an alert opens. A repeat adds
  to the count and sends nothing.
- **Not built then:** a switch to stop the email and keep the alert, and a
  way to name another address. Both came the same day: see the second
  addendum.
- A server with no receiver set, which is every self-hosted one by default,
  behaves as before.

## Second addendum, 2026-12-09: who the email goes to

The email went to the address the organisation's invite was sent to, and
could only be stopped by turning the alert off. That address is often one
person's, and an organisation that did not come from an invite had none.

An admin now sets, on the Alerts page or with `PUT /v1/alerts/email`:

- whether alerts are emailed at all. Off stops the email and nothing else.
  The alert still opens, in the dashboard and in Slack.
- up to five addresses. With none set, the invite's address is used, as
  before.

The setting is stored for every server and used only where a receiver
sends the email. `GET /v1/alerts/email` says whether this server is one,
and the dashboard shows the section only there.

- **A change is in the evidence log,** as `alerts.settings_changed`, like a
  change to the rules. It records whether the email is on and how many
  addresses there are, not the addresses. The log cannot be changed
  afterwards, and an address is a person's.
- **Nobody confirms an address.** An admin can name any address, and the
  person at it is not asked. To keep that from being used to flood
  someone, an organisation's alerts are handed over at most 30 times a
  day, and there are at most five addresses. A confirming link sent to a
  new address would be the full answer. Not built.
- The receiver gets the list as `to`, and still gets `contact_email` with
  the first address, for a receiver that reads one.

