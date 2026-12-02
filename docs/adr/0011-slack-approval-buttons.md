# ADR 0011: Slack approval buttons

Date: 2026-12-02. Status: accepted.

## Context

An `ask_human` decision waits for a person. Until now the person had to
open the dashboard, or call the API, to answer. Slack is where the people
who answer refunds already are. The incoming webhook we had posts a message
with no buttons.

## Decision

Approval requests are posted to Slack with Approve and Deny buttons. It is a
second implementation of the `ApprovalNotifier` port and is off unless
`SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` are both set. With them unset,
nothing changes: the webhook or the log is used, as before.

How a press is handled (`src/modules/slack/`):

1. Slack posts the press to `POST /v1/slack/interactions`. This route has
   no API key. It is trusted only if the Slack signature over the raw body
   is correct (HMAC-SHA256 with the signing secret) and the timestamp is
   within five minutes. Otherwise 401 and nothing is read.
2. The button carries the tenant id and approval id. The tenant's Slack
   settings name one Slack workspace (`team_id`). A press from any other
   workspace changes nothing.
3. The Slack user must be in the tenant's `slack_approvers` list, which maps
   a Slack user id to the approver name that is recorded. Anyone else
   changes nothing and is told so, privately.
4. The approval is resolved through `ApprovalsService.resolve`, the same
   path the dashboard uses. The `approval.resolved` event records the
   approver name, `channel: "slack"`, the Slack user id and workspace id.
   Answers from the API and dashboard now record `channel: "api"`.
5. The message is replaced with who answered, so the buttons cannot be
   pressed again. A press on an approval that was already answered, or has
   expired, changes nothing and says why.

Setup is per tenant, through admin routes. Each change is an event:

| Route | What it does |
|---|---|
| `GET /v1/slack` | Whether buttons are on, the tenant's workspace and channel, and its approvers |
| `POST /v1/slack/settings` | `team_id`, `channel_id`, `actor`. Event `slack.settings_changed` |
| `POST /v1/slack/approvers` | `slack_user_id`, `approver`, `actor`. Event `slack.approver_changed` |
| `POST /v1/slack/approvers/:slackUserId/remove` | `actor`. Event `slack.approver_changed` |

A tenant with no Slack settings gets the old notifier, so turning Slack on
for the server does not move every tenant at once.

Agent-supplied text (params, agent and tool names) is escaped before it
goes into Slack markup, so it cannot ping a channel or make a link.

## Why

- **The same resolve path.** One place changes an approval, so the event
  log, expiry and "only once" rules hold whichever way the answer comes.
- **Named approvers, per tenant.** A Slack user id is stable; a display name
  is not. Mapping to an approver name keeps the record readable and lets an
  admin remove someone.
- **Off by default.** No new required config, and the dashboard keeps
  working with or without Slack.

## Known gaps

- One Slack app (one bot token and signing secret) for the whole server.
  Tenants in different Slack workspaces each need the app installed in
  theirs with the same app; per-tenant tokens (OAuth install) come later.
- Answering in the dashboard does not update the Slack message. Pressing a
  stale button there is refused with a clear message.
- A taken-over Slack account that is on the approver list can approve. SSO
  and step-up checks for large amounts are later work.
- Setup is API only. There is no dashboard page for Slack settings yet.
- If Slack is down, the request is still pending and visible in the
  dashboard. A failed post is logged, not retried.
