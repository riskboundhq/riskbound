// Anything a person outside the company will read.
//
// Tools: send_reply, publish_post, and two limits that hold for every tool.
// Params: body (text), recipient_count (whole number, for send_reply)
//
// The limits name no tool. They read what Riskbound says about the action:
// `context.exposure` (who it reaches) and `context.screening.wording` (a
// promise, an admission or abuse in its text).
//
//   a reply to one customer                                 allow
//   a reply to up to 50 customers                           ask a human
//   a reply to more than 50                                 block
//   a public post                                           ask a human
//   any tool: a promise or an admission to someone outside  ask a human
//   any tool: abuse to someone outside                      block

@id("reply-one")
permit (principal, action == Action::"act", resource == Tool::"send_reply")
when { context.recipient_count <= 1 };

@id("reply-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"send_reply")
when { context.recipient_count <= 50 };

@id("reply-mass")
forbid (principal, action, resource == Tool::"send_reply")
when { context.recipient_count > 50 };

@id("post-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"publish_post");

// For every tool. A forbid on "act" alone does not block: it sends the
// action to a person, where another rule lets a person approve it.
@id("outward-wording-needs-a-person")
forbid (principal, action == Action::"act", resource)
when { context.exposure.outward && context.screening.wording };

@id("outward-abuse")
forbid (principal, action, resource)
when { context.exposure.outward && context.screening.wording_abuse };
