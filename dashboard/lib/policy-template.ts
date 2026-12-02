// Shown when a tenant has no policy yet: the refund rule from the first use
// case, as a starting point.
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
`;
