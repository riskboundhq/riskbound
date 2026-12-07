# ADR 0013: Standards packs map controls and records to frameworks

Date: 2026-12-02. Status: accepted.

## Context

Buyers, auditors and insurers ask how Riskbound fits the frameworks they
already use: NIST AI RMF, ISO/IEC 42001, the EU AI Act, the OWASP Top 10
for Agentic Applications, MITRE ATLAS and AIUC-1. Today the answer is a
conversation. Phase 5 is done when a partner uses a pack in a real audit or
review, so a pack has to survive an auditor reading it closely. That means
it must not claim more than the code does, and it must be checkable.

## Decision

### A catalog in code, one file per framework

`src/modules/standards/frameworks/` has one file per framework. Each item
has the framework's own number (`ref`), a title, a coverage level, the
Riskbound controls that address it, why, what is still the customer's job
(`gaps`) and what we are unsure of (`unsure`).

- **Coverage** is `full`, `partial` or `none`. `full` means the item asks
  for something Riskbound does and nothing more is needed for the actions
  Riskbound sees. It is rare on purpose: one item in 90 today (ATLAS
  AML.M0029, human in the loop for agent actions). Most items are `partial`.
  `none` items are listed so the gaps show.
- **Numbers are never guessed.** IDs and titles were checked against the
  framework's own pages or data on 2026-12-02 (NIST AI RMF Playbook,
  artificialintelligenceact.eu, genai.owasp.org, mitre-atlas/atlas-data
  release 2026.11, standard.aiuc-1.com). Where we were not sure of a
  number, `ref` is null and the title describes the item. ISO/IEC 42001 is
  paywalled: its numbers come from a secondary summary, and every ISO item
  says so. AIUC-1 items were mapped from requirement titles without reading
  each requirement's controls, and say so.
- **Each catalog has a version** (`catalogVersion`). A change to items bumps
  it. A pack names the version it was made with.

Controls are a fixed list in `types.ts` (`CONTROL_IDS`), described in
`controls.ts`: what each does, where it lives and its limits.
`test/standards.spec.ts` fails on a control id that does not exist, a
control that no item uses, duplicate ids or refs, a `partial` or `full`
item with no controls, a `none` item with controls, missing gaps, more than
10% `full`, or an em-dash.

### Evidence is read live, per tenant and window

`EvidenceCollector` reads one snapshot for a tenant and a window (default 90
days, up to 366): counts from the event log by type, outcome, block reason
and channel, approvals, results, policy versions, agents and their limits,
saved risk scores, and the newest five events of each kind. The event log is
the source wherever it can be; only failures by tool come from the decisions
read model. The whole chain is verified with the existing verify, not only
the window, and the head event's seq and hash are recorded.

Each control turns the snapshot into a status: `in_use`, `no_activity`,
`off` or `failing`. An item's evidence status comes from its controls:
`backed`, `partly_backed`, `no_activity`, `failing`, or `not_applicable`
for `none` items. Coverage is what the code can do; evidence status is what
this tenant's records show it did.

Samples keep only named payload fields per event type. Params, notes and
result details are left out, because they can hold customer data and a pack
is passed around. Approver names are kept: they are the evidence.

No table and no migration. Nothing is written. Everything filters on the
caller's `tenant_id`.

### API

Admin only, like the evidence routes.

| Route | Answer |
|---|---|
| `GET /v1/standards` | Frameworks, editions, catalog versions, coverage counts, the disclaimer |
| `GET /v1/standards/:framework?window_days=90` | The report: items, controls with evidence, summary, evidence log status |
| `GET /v1/standards/:framework/export?window_days=90` | `{ pack, signature }` as a JSON file |
| `GET /v1/standards/:framework/report?window_days=90` | The same pack as one HTML document for a person (addendum below) |

### The pack is signed with the evidence key

`pack` is the report. The signature covers the SHA-256 of its canonical JSON
(keys sorted at every level, as for events), signed by the same
`EventSigner` as the event log, so the same public key checks both, and KMS
works unchanged when it is turned on. If a signer is configured and signing
fails, the export answers 503 and hands out nothing: an unsigned pack could
be passed off as a signed one that lost its signature. With
`EVIDENCE_SIGNER=none` the pack goes out with `signature: null`.

`scripts/verify-standards-pack.ts` checks a pack on its own, like
`verify-evidence.ts`: one file, Node only, the public key from a file the
auditor trusts. With `--evidence export.jsonl` it also checks that the
pack's head event is in the evidence export with the same hash, which ties
the pack's figures to a point in the signed log.

### Dashboard

Standards lists the frameworks. A framework page shows coverage and evidence
counts, the scope note, the items by group, and opens each item to its
reasoning, gaps, unsure note and each control's figures and samples. It
downloads the signed pack. Every page shows the disclaimer: this is a
mapping to help an audit, not a certification or legal advice.

## Why

- **Code, not a table.** The mapping is a claim we make. It belongs in
  review with the code it describes, with tests, not in rows anyone with
  database access can change.
- **Honest by construction.** The tests make the cheap mistakes fail:
  claiming coverage with no control behind it, or leaving out the gap.
- **One key.** Auditors already get the evidence public key. A second key
  would be a second thing to trust and rotate.
- **Tie to the chain.** A signed pack proves who made it. The head hash lets
  an auditor line its figures up with the log they can check themselves.

## Consequences

- Coverage is our reading. It is reviewed in code but not by the framework
  owners or a lawyer. The disclaimer says so on every page and in the pack.
- Counts cover the window; the chain check covers the whole log and loads
  it into memory, as the Evidence page already does.
- A signed pack is not an event. Making one is not recorded in the log yet.
  Recording pack exports as events would let a pack itself be sealed.
- The checker trusts the counts in the pack. It checks who signed them and
  that the head event matches, not that the counts follow from the log.
  Recomputing them from an export is possible later.
- Frameworks change. ATLAS renames items between releases and AIUC-1
  releases every quarter, so catalogs need a review on each release.
- The signer's key window is not checked for packs. A pack is checked
  against the keys the auditor passes.

## Addendum, 2026-12-07: the report as a document

A signed pack is JSON. It is the record, and a program can check it. An
auditor or a buyer's risk team wants something to read. So the same pack
can be downloaded as a document: `GET /v1/standards/:framework/report`,
and "Download report" in the dashboard.

- **One HTML file.** Styles are inside it. No scripts, images or fonts, and
  nothing is fetched. It reads the same on any machine and prints cleanly;
  "Save as PDF" in a browser makes the PDF. There is no PDF library to
  keep up to date.
- **A view, not a second source.** The document is made from a signed pack
  and prints that pack's SHA-256, key id and signature. A reader who wants
  proof downloads the pack for the same framework and period and checks it.
  The document itself is not signed.
- **The same refusals as the pack.** If signing fails, no document is
  handed out. If the server signs nothing, the document says in bold that
  it is not backed by a signed pack.
- **It says what the pack says.** The disclaimer is at the top. Each item
  shows its coverage, what the records show, what is still the customer's
  to do, and where the mapping is unsure. Nothing is rounded up.
- **Everything from a tenant's records is escaped**, and the API sends it
  as a download with a content security policy that allows nothing but its
  own styles.

Not done: a PDF made by the server, a logo or letterhead, and a report
across several frameworks at once.
