// Spending on cloud resources.
//
// Tool: provision_resource
// Params: monthly_cost_minor (whole number, minor units),
//         resource_type (string), region (string)
//
//   up to $100 a month                 allow
//   up to $5,000 a month               ask a human
//   any GPU                            ask a human, whatever the cost
//   more than $5,000 a month           dry run (plan only)
//   more than $50,000 a month          block
//   a region not on the list           block

@id("cloud-small")
permit (principal, action == Action::"act", resource == Tool::"provision_resource")
when { context.monthly_cost_minor <= 10000 };

@id("cloud-needs-approval")
permit (
  principal,
  action == Action::"act_with_approval",
  resource == Tool::"provision_resource"
)
when { context.monthly_cost_minor <= 500000 };

@id("cloud-plan-only")
permit (principal, action == Action::"dry_run", resource == Tool::"provision_resource");

// A forbid on one action only. A GPU never runs on its own, but it can
// still go to a person.
@id("cloud-gpu-needs-a-person")
forbid (principal, action == Action::"act", resource == Tool::"provision_resource")
when { context.resource_type == "gpu" };

@id("cloud-hard-cap")
forbid (principal, action, resource == Tool::"provision_resource")
when { context.monthly_cost_minor > 5000000 };

@id("cloud-regions")
forbid (principal, action, resource == Tool::"provision_resource")
unless { ["us-east-1", "eu-west-1"].contains(context.region) };
