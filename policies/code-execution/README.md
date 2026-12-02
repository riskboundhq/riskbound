# Running code or shell commands

An agent that can run commands can do anything the machine can. The real
control is where it runs. This template makes the sandbox the line, and adds
a short deny list as a backstop.

## What it guards

| Tool | When an agent calls it |
|---|---|
| `run_code` | To run a shell command or a script |

## Params

| Param | Type | Required | Meaning |
|---|---|---|---|
| `command` | string | yes | The full command line |
| `sandboxed` | boolean | yes | `true` if it runs in an isolated container or VM with no access to production |
| `network` | boolean | yes | `true` if it can reach the network |

Set `sandboxed` and `network` from how your code will run the command, not
from what the model says.

## Outcomes

| Request | Outcome | Policy id |
|---|---|---|
| Sandboxed, no network | `allow` | `code-sandboxed-offline` |
| Sandboxed, with network | `ask_human` | `code-sandboxed-network` |
| Not sandboxed, caller has a dry run | `dry_run` | `code-show-only` |
| Not sandboxed, no dry run | `block` | `no_matching_policy` |
| Matches a deny pattern | `block` | `code-denied-patterns` |

## Tune it

- Add patterns to `code-denied-patterns`. In Cedar `like`, `*` matches any
  text. Patterns are easy to get around, so never rely on them alone.
- To let some commands run on the host, add a narrow `act` permit, such as
  `when { context.command == "git status" }`.
