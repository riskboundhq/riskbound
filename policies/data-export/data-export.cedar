// Exporting customer data.
//
// Tool: export_customer_data
// Params: row_count (whole number), includes_pii (boolean),
//         destination ("internal" or "external")
//
//   up to 1,000 rows, no PII, internal     allow
//   up to 100,000 rows                     ask a human
//   more than 100,000 rows                 dry run (count and preview only)
//   PII to an external destination         block
//   more than 1,000,000 rows               block

@id("export-small-internal")
permit (principal, action == Action::"act", resource == Tool::"export_customer_data")
when {
  context.row_count <= 1000 &&
  !context.includes_pii &&
  context.destination == "internal"
};

@id("export-needs-approval")
permit (
  principal,
  action == Action::"act_with_approval",
  resource == Tool::"export_customer_data"
)
when { context.row_count <= 100000 };

// A large export can still be previewed. Without a dry-run handler in the
// caller, Riskbound never offers a dry run, so the export is blocked.
@id("export-large-dry-run")
permit (principal, action == Action::"dry_run", resource == Tool::"export_customer_data");

@id("export-no-pii-outside")
forbid (principal, action, resource == Tool::"export_customer_data")
when { context.includes_pii && context.destination != "internal" };

@id("export-hard-cap")
forbid (principal, action, resource == Tool::"export_customer_data")
when { context.row_count > 1000000 };
