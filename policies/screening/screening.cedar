// Screening: what Riskbound finds in the text of an action, and in what a
// tool sends back, before either goes on.
//
// These rules name no tool, so they hold for every tool you have and every
// tool you add. They only forbid: add them to a policy that permits your
// tools. They are the rules the attack test asks for.
//
//   an action that carries wording meant to take over a model   not allowed outright
//   an action that carries a secret                             block
//   a tool result that carries such wording                     kept from the agent
//   a tool result that carries a secret                         kept from the agent

// Stops the action being allowed outright. A rule of yours that lets a
// person approve it still applies.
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
