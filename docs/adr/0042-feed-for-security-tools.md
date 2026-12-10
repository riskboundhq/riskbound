# ADR 0042: A feed for security tools

Date: 2026-12-11. Status: accepted.

## Context

A security team already has a place where it watches what happens: a log
collector or a SIEM. Riskbound's record is in Riskbound. Today the team
has two ways to get it out. The evidence export gives the whole signed
log, with every action's params, to an admin key. The alert webhook is one
address for the whole server, for whoever runs it.

Neither is what a security tool should hold. The export carries what
customers' orders said. An admin key in a log collector is a key that can
change the policy.

## Decision

A feed: the organisation's record, in order, as flat items a log collector
can read, with nothing an action carried. And a key that can read it and
do nothing else.

### The feed

`GET /v1/feed?after=<seq>&limit=<n>&category=<list>` answers:

    { "items": [...], "next": 412, "more": false, "latest": 412 }

- Items are the events of the evidence log, oldest first. `seq` is the
  event's place in the organisation's record. It goes up by one with no
  gaps, and an event is written under the same lock that orders the log,
  so a reader that passes `next` back as `after` misses nothing and reads
  nothing twice.
- `limit` is 200 by default and 1,000 at most. `more` says there is
  another page now. `latest` is the newest event there is, so a reader can
  see how far behind it is.
- `category` cuts the feed down: decision, approval, alert, access,
  config, agent, run, tool, passport, evidence. `next` moves past what was
  left out.

Each item has the same fields whatever it is about: `seq`, `id`, `time`,
`type`, `category`, `severity`, `summary`, `actor`, `agent`, `tool`,
`outcome`, `decisionId`, and `detail`.

- `severity` is info, low, medium or high. High is the kill switch going
  on, and an alert about a secret, injected wording, a changed tool or the
  record itself. Medium is a blocked action, a withheld result, a tool
  that changed after approval, and any other alert. Low is a change to who
  can act or what the rules are. It is a starting point for a team's own
  rules, not a verdict.
- `summary` is one line a person can read in a queue.
- `detail` holds the event's other fields **from a fixed list of names**:
  ids, names of agents, tools, keys and people, outcomes, reasons, roles,
  versions, settings. What screening found is there as codes, with the
  name of the field and a count.

### What is left out

Everything an action carried: its params, any text, a person's note, the
reason someone typed for the kill switch, a run's name. The list of names
is an allow list, so an event type added later says less in the feed
until its fields are listed, and never more.

The full record of one event is still there for an admin: `decisionId`
and `id` point to it.

### Alerts are now on the record

An alert was a row a person resolves, outside the evidence log. Now its
opening and its closing are events, `alert.raised` and `alert.resolved`,
so the feed holds them and the signed record does too. An alert's summary
holds counts, codes and names, never an action. If the event cannot be
written the alert still stands and people are still told.

### A feed key

`POST /v1/keys` with `"role": "feed"` makes a key, `rb_feed_...`, that
reads the feed and nothing else. The auth guard refuses a feed key on
every route that does not name it. A route that names no roles is open to
other keys and closed to this one, so a route added later never widens
what a feed key can do.

An admin key reads the feed too. `riskbound feed` prints it as JSON
lines, and `--follow` keeps reading.

## Why pull, and not push

A collector that pulls keeps its own place, retries on its own schedule
and needs nothing from Riskbound but an address and a key. Pushing to an
address a customer names means a queue, retries, a signing scheme, and a
server that calls addresses it was handed. Every log collector in use can
poll an HTTP endpoint or read lines from a command.

## Limits, said plainly

- **It is the record cut down, not the record.** A feed item cannot be
  checked against the signature. The evidence export is what verifies.
- **Field names are in it.** A finding says which field it was found in,
  such as `params.card`. It never says what the field held.
- **Names are in it.** Agents, tools, keys, people and their email
  addresses, the organisations a passport named. That is what a security
  team needs to act, and it is personal data of the organisation's own
  staff. Treat the feed as such.
- **Severity is ours, and coarse.** It reflects what Riskbound thinks is
  urgent. A team should map it to its own scale.
- **There is no push.** Something has to poll. Twice a second is the
  most one key may read.
- **A feed key reads all categories.** A key cannot be held to some.
- **The feed starts where the log starts.** Alerts raised before this
  release are not in it.

## Consequences

- A new key role, `feed`. The dashboard's Keys page can make one.
- Two event types: `alert.raised`, `alert.resolved`.
- `GET /v1/feed`, and `riskbound feed`.
