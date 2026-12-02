// Deleting records, and changing many records at once.
//
// Tool: bulk_update_records
// Params: record_count (whole number), table (string)
//
//   up to 100 records          allow
//   up to 10,000 records       ask a human
//   more than 10,000           dry run (show what would change)
//   more than 100,000          block
//
// Tool: delete_records
// Params: record_count (whole number), table (string)
//
//   up to 100 records          ask a human (never runs on its own)
//   more than 100              dry run
//   more than 10,000           block
//
// Both tools: a protected table   block

@id("bulk-update-small")
permit (principal, action == Action::"act", resource == Tool::"bulk_update_records")
when { context.record_count <= 100 };

@id("bulk-update-needs-approval")
permit (
  principal,
  action == Action::"act_with_approval",
  resource == Tool::"bulk_update_records"
)
when { context.record_count <= 10000 };

@id("bulk-update-dry-run")
permit (principal, action == Action::"dry_run", resource == Tool::"bulk_update_records");

@id("bulk-update-hard-cap")
forbid (principal, action, resource == Tool::"bulk_update_records")
when { context.record_count > 100000 };

@id("delete-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"delete_records")
when { context.record_count <= 100 };

@id("delete-dry-run")
permit (principal, action == Action::"dry_run", resource == Tool::"delete_records");

@id("delete-hard-cap")
forbid (principal, action, resource == Tool::"delete_records")
when { context.record_count > 10000 };

// Tables that hold history or money. Nothing changes them through an agent.
@id("records-protected-tables")
forbid (principal, action, resource)
when {
  [Tool::"bulk_update_records", Tool::"delete_records"].contains(resource) &&
  ["audit_log", "ledger", "invoices"].contains(context.table)
};
