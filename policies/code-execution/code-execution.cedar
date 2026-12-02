// Running code or shell commands.
//
// Tool: run_code
// Params: command (string), sandboxed (boolean), network (boolean)
//
//   in a sandbox, no network            allow
//   in a sandbox, with network          ask a human
//   outside a sandbox                   dry run (show the command only)
//   a command matching a deny pattern   block
//
// The deny patterns are a backstop, not a sandbox. A determined command
// can be written to avoid any pattern. The real control is `sandboxed`.

@id("code-sandboxed-offline")
permit (principal, action == Action::"act", resource == Tool::"run_code")
when { context.sandboxed && !context.network };

@id("code-sandboxed-network")
permit (principal, action == Action::"act_with_approval", resource == Tool::"run_code")
when { context.sandboxed };

@id("code-show-only")
permit (principal, action == Action::"dry_run", resource == Tool::"run_code");

@id("code-denied-patterns")
forbid (principal, action, resource == Tool::"run_code")
when {
  context.command like "*rm -rf /*" ||
  context.command like "*sudo *" ||
  context.command like "*| sh" ||
  context.command like "*| sh *" ||
  context.command like "*| bash" ||
  context.command like "*| bash *" ||
  context.command like "*mkfs*" ||
  context.command like "*/etc/shadow*"
};
