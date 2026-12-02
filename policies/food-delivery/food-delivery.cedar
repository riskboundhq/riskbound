// A support agent for a food delivery app: order refunds, wallet credit,
// delivery partner incentives and cancellations. Amounts in paise
// (₹1 = 100 paise).
//
// Tool: refund_order
// Params: amount_minor, currency, reason ("missing_item", "wrong_item",
//         "late", "quality" or "not_delivered"), delivery_confirmed (boolean:
//         the partner's app marked the order delivered),
//         customer_refunds_7d (this customer's refunds in the last 7 days)
//
//   up to ₹500                                          allow
//   up to ₹3,000                                        ask a human
//   "not delivered" on an order marked delivered        ask a human
//   a customer with 3+ refunds in 7 days                ask a human
//   over ₹3,000                                         block
//   any currency but INR                                block
//   more than ₹2,00,000 refunded by this agent today    block
//
// Tool: credit_wallet
// Params: amount_minor, currency
//
//   up to ₹100     allow
//   up to ₹500     ask a human
//   over ₹500      block
//   not INR        block
//
// Tool: pay_partner_incentive
// Params: amount_minor, currency
//
//   up to ₹200     allow
//   up to ₹1,000   ask a human
//   over ₹1,000    block
//   not INR        block
//
// Tool: cancel_order
// Params: restaurant_accepted (boolean), food_prepared (boolean)
//
//   not accepted yet            allow
//   accepted, not prepared      ask a human
//   food already prepared       a dry run only, to show the cost; else block

@id("food-refund-small")
permit (principal, action == Action::"act", resource == Tool::"refund_order")
when { context.amount_minor <= 50000 };

@id("food-refund-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"refund_order")
when { context.amount_minor <= 300000 };

@id("food-refund-contested-delivery")
forbid (principal, action == Action::"act", resource == Tool::"refund_order")
when { context.reason == "not_delivered" && context.delivery_confirmed };

@id("food-refund-frequent-refunder")
forbid (principal, action == Action::"act", resource == Tool::"refund_order")
when { context.customer_refunds_7d >= 3 };

@id("food-refund-hard-cap")
forbid (principal, action, resource == Tool::"refund_order")
when { context.amount_minor > 300000 };

@id("food-refund-currency")
forbid (principal, action, resource == Tool::"refund_order")
unless { ["INR"].contains(context.currency) };

@id("food-refund-daily-budget")
forbid (principal, action, resource == Tool::"refund_order")
when { context.spent_today_minor + context.amount_minor > 20000000 };

@id("food-wallet-small")
permit (principal, action == Action::"act", resource == Tool::"credit_wallet")
when { context.amount_minor <= 10000 };

@id("food-wallet-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"credit_wallet")
when { context.amount_minor <= 50000 };

@id("food-wallet-hard-cap")
forbid (principal, action, resource == Tool::"credit_wallet")
when { context.amount_minor > 50000 };

@id("food-wallet-currency")
forbid (principal, action, resource == Tool::"credit_wallet")
unless { ["INR"].contains(context.currency) };

@id("food-incentive-small")
permit (principal, action == Action::"act", resource == Tool::"pay_partner_incentive")
when { context.amount_minor <= 20000 };

@id("food-incentive-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"pay_partner_incentive")
when { context.amount_minor <= 100000 };

@id("food-incentive-hard-cap")
forbid (principal, action, resource == Tool::"pay_partner_incentive")
when { context.amount_minor > 100000 };

@id("food-incentive-currency")
forbid (principal, action, resource == Tool::"pay_partner_incentive")
unless { ["INR"].contains(context.currency) };

@id("food-cancel-before-accept")
permit (principal, action == Action::"act", resource == Tool::"cancel_order")
when { !context.restaurant_accepted };

@id("food-cancel-before-prep")
permit (principal, action == Action::"act_with_approval", resource == Tool::"cancel_order")
when { context.restaurant_accepted && !context.food_prepared };

@id("food-cancel-prepared-preview")
permit (principal, action == Action::"dry_run", resource == Tool::"cancel_order")
when { context.food_prepared };
