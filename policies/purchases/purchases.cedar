// Buying: purchase orders, paying invoices, and adding a vendor.
//
// Tool: create_purchase_order
// Params: amount_minor (whole number, minor units), currency (string),
//         vendor_is_approved (boolean: true if the vendor is on your list)
//
//   approved vendor, up to $1,000      allow
//   any vendor, up to $10,000          ask a human
//   vendor not approved, over $2,500   block
//   over $10,000                       block
//   a currency not on the list         block
//   more than $25,000 ordered today    block (uses spent_today_minor)
//
// Tool: pay_invoice
// Params: amount_minor, currency,
//         has_matching_order (boolean: true if the invoice matches a
//         purchase order for the same vendor and amount)
//
//   matches an order, up to $1,000     allow
//   up to $10,000                      ask a human
//   no matching order, over $2,500     block
//   over $10,000                       block
//   a currency not on the list         block
//
// Tool: add_vendor
// Params: none required
//
//   always                             ask a human

@id("order-approved-vendor")
permit (principal, action == Action::"act", resource == Tool::"create_purchase_order")
when { context.vendor_is_approved && context.amount_minor <= 100000 };

@id("order-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"create_purchase_order")
when { context.amount_minor <= 1000000 };

@id("order-hard-cap")
forbid (principal, action, resource == Tool::"create_purchase_order")
when { context.amount_minor > 1000000 };

@id("order-unapproved-vendor-cap")
forbid (principal, action, resource == Tool::"create_purchase_order")
when { !context.vendor_is_approved && context.amount_minor > 250000 };

// spent_today_minor is set by Riskbound from the agent's decisions today.
@id("order-daily-budget")
forbid (principal, action, resource == Tool::"create_purchase_order")
when { context.spent_today_minor + context.amount_minor > 2500000 };

@id("invoice-matches-order")
permit (principal, action == Action::"act", resource == Tool::"pay_invoice")
when { context.has_matching_order && context.amount_minor <= 100000 };

@id("invoice-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"pay_invoice")
when { context.amount_minor <= 1000000 };

@id("invoice-hard-cap")
forbid (principal, action, resource == Tool::"pay_invoice")
when { context.amount_minor > 1000000 };

// An invoice nobody ordered is the classic fraud. A small one waits for a
// person; a large one is refused.
@id("invoice-no-order-cap")
forbid (principal, action, resource == Tool::"pay_invoice")
when { !context.has_matching_order && context.amount_minor > 250000 };

// Limits are in minor units of one currency. An amount in any other
// currency would slip past them, so it is refused.
@id("order-currency")
forbid (principal, action, resource == Tool::"create_purchase_order")
unless { ["USD"].contains(context.currency) };

@id("invoice-currency")
forbid (principal, action, resource == Tool::"pay_invoice")
unless { ["USD"].contains(context.currency) };

@id("add-vendor-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"add_vendor");
