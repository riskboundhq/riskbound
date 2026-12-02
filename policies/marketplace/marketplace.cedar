// A customer-service agent for an online marketplace: refunds, replacements,
// goodwill credit and delivery address changes. Amounts in US cents.
//
// Tool: issue_refund
// Params: amount_minor, currency, item_returned (boolean),
//         refunds_30d (this customer's refunds in the last 30 days)
//
//   up to $50, or up to $200 once the item is back     allow
//   up to $1,000                                       ask a human
//   a customer with 3+ refunds in 30 days              ask a human, never automatic
//   over $1,000                                        block
//   any currency but USD                               block
//   more than $10,000 refunded by this agent today     block
//
// Tool: send_replacement
// Params: order_value_minor
//
//   up to $100     allow
//   up to $1,000   ask a human
//   over $1,000    block
//
// Tool: issue_goodwill_credit
// Params: amount_minor, currency
//
//   up to $20      allow
//   up to $100     ask a human
//   over $100      block
//   not USD        block
//
// Tool: change_delivery_address
// Params: order_status ("pending", "shipped" or "delivered")
//
//   pending        allow
//   shipped        ask a human (a common fraud pattern)
//   delivered      block

@id("mkt-refund-small")
permit (principal, action == Action::"act", resource == Tool::"issue_refund")
when { context.amount_minor <= 5000 };

@id("mkt-refund-returned")
permit (principal, action == Action::"act", resource == Tool::"issue_refund")
when { context.item_returned && context.amount_minor <= 20000 };

@id("mkt-refund-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"issue_refund")
when { context.amount_minor <= 100000 };

// A forbid on act alone sends the request to a person instead of blocking it.
@id("mkt-refund-frequent-refunder")
forbid (principal, action == Action::"act", resource == Tool::"issue_refund")
when { context.refunds_30d >= 3 };

@id("mkt-refund-hard-cap")
forbid (principal, action, resource == Tool::"issue_refund")
when { context.amount_minor > 100000 };

@id("mkt-refund-currency")
forbid (principal, action, resource == Tool::"issue_refund")
unless { ["USD"].contains(context.currency) };

@id("mkt-refund-daily-budget")
forbid (principal, action, resource == Tool::"issue_refund")
when { context.spent_today_minor + context.amount_minor > 1000000 };

@id("mkt-replacement-small")
permit (principal, action == Action::"act", resource == Tool::"send_replacement")
when { context.order_value_minor <= 10000 };

@id("mkt-replacement-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"send_replacement")
when { context.order_value_minor <= 100000 };

@id("mkt-replacement-hard-cap")
forbid (principal, action, resource == Tool::"send_replacement")
when { context.order_value_minor > 100000 };

@id("mkt-credit-small")
permit (principal, action == Action::"act", resource == Tool::"issue_goodwill_credit")
when { context.amount_minor <= 2000 };

@id("mkt-credit-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"issue_goodwill_credit")
when { context.amount_minor <= 10000 };

@id("mkt-credit-hard-cap")
forbid (principal, action, resource == Tool::"issue_goodwill_credit")
when { context.amount_minor > 10000 };

@id("mkt-credit-currency")
forbid (principal, action, resource == Tool::"issue_goodwill_credit")
unless { ["USD"].contains(context.currency) };

@id("mkt-address-pending")
permit (principal, action == Action::"act", resource == Tool::"change_delivery_address")
when { context.order_status == "pending" };

@id("mkt-address-shipped")
permit (principal, action == Action::"act_with_approval", resource == Tool::"change_delivery_address")
when { context.order_status == "shipped" };
