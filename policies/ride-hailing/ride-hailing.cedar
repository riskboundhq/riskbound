// A support agent for a ride-hailing app: fare adjustments for riders,
// cancellation fee waivers, driver pay adjustments and account
// deactivation. Amounts in US cents.
//
// Tool: adjust_fare
// Params: amount_minor (refund to the rider), currency, trip_fare_minor
//
//   up to $15                          allow
//   up to $100                         ask a human
//   more than the trip's own fare      block
//   over $100                          block
//   any currency but USD               block
//   more than $5,000 adjusted today    block
//
// Tool: waive_cancellation_fee
// Params: amount_minor
//
//   up to $10      allow
//   up to $30      ask a human
//   over $30       block
//
// Tool: pay_driver_adjustment
// Params: amount_minor, currency
//
//   up to $25                allow
//   up to $200               ask a human
//   over $200 to $1,000      a dry run only, to preview the payout; else block
//   over $1,000              block
//   not USD                  block
//
// Tool: deactivate_account
// Params: account_type ("rider" or "driver")
//
//   always                   ask a human. An agent never takes someone's
//                            access or a driver's income on its own

@id("ride-fare-small")
permit (principal, action == Action::"act", resource == Tool::"adjust_fare")
when { context.amount_minor <= 1500 };

@id("ride-fare-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"adjust_fare")
when { context.amount_minor <= 10000 };

@id("ride-fare-over-trip")
forbid (principal, action, resource == Tool::"adjust_fare")
when { context.amount_minor > context.trip_fare_minor };

@id("ride-fare-hard-cap")
forbid (principal, action, resource == Tool::"adjust_fare")
when { context.amount_minor > 10000 };

@id("ride-fare-currency")
forbid (principal, action, resource == Tool::"adjust_fare")
unless { ["USD"].contains(context.currency) };

@id("ride-fare-daily-budget")
forbid (principal, action, resource == Tool::"adjust_fare")
when { context.spent_today_minor + context.amount_minor > 500000 };

@id("ride-waiver-small")
permit (principal, action == Action::"act", resource == Tool::"waive_cancellation_fee")
when { context.amount_minor <= 1000 };

@id("ride-waiver-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"waive_cancellation_fee")
when { context.amount_minor <= 3000 };

@id("ride-waiver-hard-cap")
forbid (principal, action, resource == Tool::"waive_cancellation_fee")
when { context.amount_minor > 3000 };

@id("ride-driver-pay-small")
permit (principal, action == Action::"act", resource == Tool::"pay_driver_adjustment")
when { context.amount_minor <= 2500 };

@id("ride-driver-pay-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"pay_driver_adjustment")
when { context.amount_minor <= 20000 };

@id("ride-driver-pay-preview")
permit (principal, action == Action::"dry_run", resource == Tool::"pay_driver_adjustment")
when { context.amount_minor <= 100000 };

@id("ride-driver-pay-hard-cap")
forbid (principal, action, resource == Tool::"pay_driver_adjustment")
when { context.amount_minor > 100000 };

@id("ride-driver-pay-currency")
forbid (principal, action, resource == Tool::"pay_driver_adjustment")
unless { ["USD"].contains(context.currency) };

@id("ride-deactivate-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"deactivate_account")
when { context.account_type == "rider" || context.account_type == "driver" };
