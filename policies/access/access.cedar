// Changing access or permissions.
//
// Tool: grant_access
// Params: grantee (string: who gets the access), role (string),
//         duration_hours (whole number)
//
//   viewer, up to 24 hours           allow
//   viewer or editor                 ask a human
//   any other role                   block
//   the agent granting to itself     block (uses the agent key Riskbound sets)
//   longer than 30 days              block
//
// Tool: revoke_access
// Params: role (string)
//
//   any role but admin and owner     allow
//   admin or owner                   ask a human

@id("grant-viewer-short")
permit (principal, action == Action::"act", resource == Tool::"grant_access")
when { context.role == "viewer" && context.duration_hours <= 24 };

@id("grant-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"grant_access")
when { ["viewer", "editor"].contains(context.role) };

@id("grant-roles-not-allowed")
forbid (principal, action, resource == Tool::"grant_access")
unless { ["viewer", "editor"].contains(context.role) };

// context.agent is the agent's key, set by Riskbound. Request params cannot
// overwrite it.
@id("grant-not-to-self")
forbid (principal, action, resource == Tool::"grant_access")
when { context.grantee == context.agent };

@id("grant-max-duration")
forbid (principal, action, resource == Tool::"grant_access")
when { context.duration_hours > 720 };

@id("revoke-ordinary")
permit (principal, action == Action::"act", resource == Tool::"revoke_access")
unless { ["admin", "owner"].contains(context.role) };

@id("revoke-privileged-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"revoke_access");
