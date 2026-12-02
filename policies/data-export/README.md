# Customer data export

Pulling customer records out of a system. Small internal exports are routine.
Personal data leaving the company is a breach.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `export_customer_data` | To write customer records to a file, sheet, bucket or another system |

## Params

| Param | Type | Required | Meaning |
|---|---|---|---|
| `row_count` | whole number | yes | How many records. Count them before you ask |
| `includes_pii` | boolean | yes | `true` if any column holds personal data: names, emails, addresses, phone numbers, IDs |
| `destination` | string | yes | `"internal"` for your own systems. Anything else counts as outside |

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Up to 1,000 rows, no PII, internal | `allow` | `export-small-internal` |
| Up to 100,000 rows | `ask_human` | `export-needs-approval` |
| More than 100,000 rows, caller has a dry run | `dry_run` | `export-large-dry-run` |
| More than 100,000 rows, no dry run | `block` | `no_matching_policy` |
| PII to anywhere but `"internal"` | `block` | `export-no-pii-outside` |
| More than 1,000,000 rows | `block` | `export-hard-cap` |

## Tune it

- Change `1000` in `export-small-internal` and `100000` in
  `export-needs-approval` to move the lines.
- To let some outside places take PII, give them names and list them:
  `when { context.includes_pii && !["internal", "dpa-vendor"].contains(context.destination) }`.
- The dry run is for a handler that counts rows and shows a sample. Pass it
  as `dryRun` to the guard. Without one, large exports are blocked.
