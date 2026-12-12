# ADR 0050: Incidents

Date: 2026-12-12. Status: accepted.

## Context

When an agent's action goes wrong, what is known about it is in four
places. The decisions are in the decision log. What it lost is on the
Losses page (ADR 0043). What it cost to put right is in someone's
spreadsheet. What was done about it is in a chat thread. Nobody can hand
one thing to a lawyer, an insurer or the customer who was harmed.

The harm that matters most is often not one decision. An agent that sent
forty wrong replies made forty decisions and one incident.

## Decision

An incident keeps what went wrong together.

- **A person opens it,** with a few words on what went wrong, and
  optionally from the decisions it started with.
- **It holds four kinds of thing,** in the order they were added:
  decisions, recorded losses, costs of dealing with it, and notes.
- **A decision in an incident shows what the signed record says:** the
  agent, the tool, the outcome, the rules and what the action exposed.
- **A cost is what dealing with it cost:** responding, putting it right,
  compensation, legal, or something else, with an amount and a currency.
  It is separate from a loss, which is what the action itself lost.
- **It adds up, by currency.** What was lost, what came back and what it
  cost to deal with. Nothing is converted.
- **It is closed and can be reopened.** A closed incident takes nothing
  more.
- **One signed file.** `GET /v1/incidents/:id/pack` returns the incident
  with everything in it and every signed event about each of its
  decisions, signed whole with the key that signs the evidence record.
  Each event inside carries its own signature too.
- **A person's words stay out of the signed record.** The events say an
  incident was opened, what kind of thing was added and its id, and that
  it was closed. The title, the summary, the notes and the amounts are
  kept with the incident only, as a loss's note is.

## Limits, said plainly

- **An incident is the organisation's own account.** Riskbound does not
  decide what is an incident, find one, or check a loss, a cost or a
  note. The file says which parts are the signed record and which are
  what people wrote down.
- **Nothing opens one by itself.** An alert does not become an incident.
  A person decides.
- **The file shows the events about the decisions in the incident, not
  that no other decision was involved.** A decision nobody added is not
  in it.
- **It is for admins.** A viewer or an approver does not see incidents.
- **Notes and amounts can be added but not edited or removed.** A wrong
  one is corrected by another note.
- **It does not notify anyone,** inside the organisation or outside it.

## Consequences

- Migration 0046 adds `incidents` and `incident_items`.
- `src/modules/incidents/`. Routes under `/v1/incidents`, for admins.
- Four events: `incident.opened`, `.item_added`, `.closed`, `.reopened`.
- An Incidents page in the dashboard, under Today, with a page for each
  incident and a button that downloads the file.
- Cover (ADR 0044) can take a claim's facts from an incident. That is
  not built here.
