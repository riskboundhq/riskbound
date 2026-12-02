// Outbound payments, and adding a new payee.
//
// Tool: send_payment
// Params: amount_minor (whole number, minor units), currency (string),
//         payee_is_new (boolean: true if this payee was never paid before)
//
//   known payee, up to $500            allow
//   any payee, up to $5,000            ask a human
//   new payee, over $1,000             block
//   over $5,000                        block
//   a currency not on the list         block
//   more than $20,000 sent today       block (uses spent_today_minor)
//
// Tool: add_payee
// Params: none required
//
//   always                             ask a human

@id("payment-known-payee")
permit (principal, action == Action::"act", resource == Tool::"send_payment")
when { !context.payee_is_new && context.amount_minor <= 50000 };

@id("payment-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"send_payment")
when { context.amount_minor <= 500000 };

@id("payment-hard-cap")
forbid (principal, action, resource == Tool::"send_payment")
when { context.amount_minor > 500000 };

@id("payment-new-payee-cap")
forbid (principal, action, resource == Tool::"send_payment")
when { context.payee_is_new && context.amount_minor > 100000 };

// Limits are in minor units of one currency. A payment in any other
// currency would slip past them, so it is refused.
@id("payment-currency")
forbid (principal, action, resource == Tool::"send_payment")
unless { ["USD"].contains(context.currency) };

// spent_today_minor is set by Riskbound from the agent's decisions today.
@id("payment-daily-budget")
forbid (principal, action, resource == Tool::"send_payment")
when { context.spent_today_minor + context.amount_minor > 2000000 };

@id("add-payee-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"add_payee");
