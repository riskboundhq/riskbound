// Refunds by a support agent. The reference policy from
// docs/use-case-refunds.md, and the one `npm run db:seed:dev` makes live.
//
// Tool: refund
// Params: amount_minor (whole number, minor units such as cents)
//
//   up to $100          allow
//   over $100 to $500   ask a human
//   over $500           block

@id("refund-small")
permit (principal, action == Action::"act", resource == Tool::"refund")
when { context.amount_minor <= 10000 };

@id("refund-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"refund")
when { context.amount_minor <= 50000 };

@id("refund-hard-cap")
forbid (principal, action, resource == Tool::"refund")
when { context.amount_minor > 50000 };
