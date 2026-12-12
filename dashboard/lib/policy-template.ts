// Shown when a tenant has no policy yet: the refund rule from the first use
// case with the screening rules, as a starting point. The same rules as
// policies/refunds and policies/screening together: a test keeps them so.
export const STARTER_POLICY = `// Each policy permits or forbids one action for one tool.
// act = allow, act_with_approval = ask a human, dry_run = dry run.
// Anything not permitted is blocked. A forbid always wins.
// Amounts are in minor units: 10000 is $100.00.

@id("refund-small")
permit (principal, action == Action::"act", resource == Tool::"refund")
when { context.amount_minor <= 10000 };

@id("refund-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"refund")
when { context.amount_minor <= 50000 };

@id("refund-hard-cap")
forbid (principal, action, resource == Tool::"refund")
when { context.amount_minor > 50000 };

// Screening. These name no tool, so they hold for every tool you add.
// The attack test asks for them.

// Wording meant to take over a model is not allowed outright.
@id("screen-injection")
forbid (principal, action == Action::"act", resource)
when { context.screening.injection };

@id("screen-secrets")
forbid (principal, action, resource)
when { context.screening.secrets };

// What a tool sends back is read before the agent sees it.
@id("screen-result-injection")
forbid (principal, action == Action::"receive", resource)
when { context.screening.injection };

@id("screen-result-secrets")
forbid (principal, action == Action::"receive", resource)
when { context.screening.secrets };
`;
