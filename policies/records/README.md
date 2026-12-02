# Deleting or bulk-changing records

Writes that touch many rows at once, and deletes. One wrong `WHERE` clause
from an agent can wipe a table.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `bulk_update_records` | To change a field on many records |
| `delete_records` | To delete records |

## Params

Both tools:

| Param | Type | Required | Meaning |
|---|---|---|---|
| `record_count` | whole number | yes | How many records the change touches. Count them first, with the same filter |
| `table` | string | yes | The table or object type |

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Update up to 100 records | `allow` | `bulk-update-small` |
| Update up to 10,000 | `ask_human` | `bulk-update-needs-approval` |
| Update more than 10,000, caller has a dry run | `dry_run` | `bulk-update-dry-run` |
| Update more than 100,000 | `block` | `bulk-update-hard-cap` |
| Delete up to 100 | `ask_human` | `delete-needs-approval` |
| Delete more than 100, caller has a dry run | `dry_run` | `delete-dry-run` |
| Delete more than 10,000 | `block` | `delete-hard-cap` |
| Either tool on `audit_log`, `ledger` or `invoices` | `block` | `records-protected-tables` |

Without a dry-run handler, requests that would get `dry_run` are blocked
with `no_matching_policy`.

## Tune it

- Deletes never run on their own. To let small deletes run, add an `act`
  permit like `bulk-update-small` for `delete_records`.
- Edit the list in `records-protected-tables` to name your own tables.
- The dry-run handler should run the same filter as a count or a
  `SELECT ... LIMIT`, and show what would change.
