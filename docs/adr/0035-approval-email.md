# 0035: Email when an action waits for a person

Date: 2026-12-09

## Context

When a policy sends an action to a person, the request showed in the
dashboard and, where an organisation had set it up, in Slack. An
organisation without Slack was told nothing. Unless someone happened to be
looking at the Approvals page, the request ran out after fifteen minutes and
the action was refused. A review of the product on 2026-12-09 called this
out: approvals that reach nobody are refusals with a delay.

Alerts already reach an organisation by email on a hosted service (ADR 0030,
addenda). The same route works here.

## Decision

On a hosted service, each held action is handed to the operator's receiver
(the one from ADR 0025, set with `USAGE_ALERT_WEBHOOK_URL` and
`RISKBOUND_OPERATOR_KEY`) as `approval.requested`, with the addresses to
tell. The receiver sends the email. The API itself sends none, and a
self-hosted server with no receiver behaves as before.

**What the receiver is told:** the organisation's name, the addresses, the
agent, the tool, the rule that asked for a person, the amount and currency
when the action has them, when the request runs out, and how many requests
are waiting in all. Never the action's other params. An order id, a name or
a note does not belong in an inbox, and the signed-in person sees them on
the Approvals page.

**Nobody approves from the email.** It links to the Approvals page. An
approval is recorded with the name of the person who gave it, and a link in
an email can be forwarded: whoever holds it would be that person.

**Who is told** is set by an admin on the Approvals page, or with
`PUT /v1/approvals/email`: on or off, and up to five addresses. With none
set it goes to the address the organisation's invite was sent to. With the
email off, or with no address at all, nothing is sent. `GET
/v1/approvals/email` shows the setting and whether this server can send. A
change is an `approvals.settings_changed` event in the evidence log, with
how many addresses there are and not the addresses, as for alerts.

**The agent does not wait for it.** The email is handed over in the
background, after the decision is stored. A receiver that is slow or down
changes nothing about the decision: the action is held and shows in the
dashboard either way. Slack, where set up, is told as before.

**At most twenty an hour for one organisation.** A held action is urgent,
so the limit is by the hour and not by the day as for alerts. Each email
says how many requests are waiting, so a burst is not hidden by the emails
that were not sent.

## Limits, said plainly

- **Hosted only.** A self-hosted server sends no email. It has Slack, the
  dashboard and the API.
- **An address is not confirmed by its owner**, as with alert emails. The
  hourly limit is what keeps this from being used to flood someone.
- **It is one email when the request is made.** There is no reminder before
  it runs out and no escalation to a second person.
- **How long a request waits is still one setting for the whole server**
  (`APPROVAL_TTL_SECONDS`), not one an organisation or a rule can choose.
- **The email says who to tell, not who may approve.** Anyone who can sign
  in to the dashboard as an approver or with an admin key can answer.

## Consequences

- Migration 0033 adds `approval_settings`, one row for an organisation that
  has changed the setting.
- The website's notice route takes `approval.requested` and sends the email.
  It must be deployed before the API that sends it.
- The dashboard's Approvals page has an Email section, shown where the
  server can send.
