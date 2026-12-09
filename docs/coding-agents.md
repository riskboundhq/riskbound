# Coding agents

Claude Code runs shell commands, reads and edits files and fetches pages on a
developer's machine or a build server, on its own. `riskbound hook` puts those
actions through the same check as any other agent: policy first, a person when
the policy says so, and a record of every decision.

## What is covered

| Claude Code does | Riskbound sees | How |
|---|---|---|
| Bash | `shell` | `riskbound hook` |
| Read, Glob, Grep | `read_file` | `riskbound hook` |
| Write, Edit, MultiEdit, NotebookEdit | `edit_file` | `riskbound hook` |
| WebFetch | `web_fetch` | `riskbound hook` |
| WebSearch | `web_search` | `riskbound hook` |
| A tool from an MCP server | The tool's own name | The MCP gateway (`gateway/README.md`) |

The hook leaves every other tool alone, including MCP tools: wrap those MCP
servers with the gateway, so each call is checked once, in one place.

Only Claude Code is supported so far. The hook is a small command that reads a
tool call and answers allow or deny, so another coding agent with a
before-the-call hook can be added the same way.

## Set it up

You need a running Riskbound (`riskbound up`, or a server elsewhere with
`RISKBOUND_API_URL` and `RISKBOUND_ADMIN_KEY` set).

```bash
riskbound hook install claude-code
```

This does four things:

1. Registers an agent named `claude-code` and makes an agent key for it.
2. Saves the key to `~/.riskbound/hooks/claude-code.json`, readable only by
   you. It is never printed.
3. Adds the hook to Claude Code's settings (`~/.claude/settings.json`). Your
   other settings and hooks stay as they are.
4. Makes the coding-agent rules live. With no live policy, they become the
   policy. With one, it asks before adding them to it; your other rules are
   kept. `--add-rules` says yes without asking, for a scripted install.

Restart Claude Code to load the hook.

| Option | Meaning |
|---|---|
| `--scope user` | Every project on this machine (the default) |
| `--scope project` | Only the project in the current folder (`.claude/settings.json`) |
| `--agent <name>` | The agent's name in Riskbound. Give each developer or build server its own, so each gets its own history, limits and kill switch |
| `--add-rules` | Add the coding-agent rules to the live policy without asking |

To take it out again:

```bash
riskbound hook uninstall claude-code
```

This removes only Riskbound's entries from the settings file. Revoke the agent
key in the dashboard if the machine is retired.

## What happens on each action

Before Claude Code runs a governed tool, the hook sends the action to
Riskbound and waits for the outcome.

| Outcome | What Claude Code does |
|---|---|
| allow | Carries on. Claude Code's own permission prompts still apply: Riskbound never approves a prompt for you |
| ask a person | Waits. The request shows in the dashboard under Approvals. Approved: it runs. Rejected or no answer in time: it does not run, and Claude Code is told why |
| block | Does not run. Claude Code is told which rule blocked it |

After the tool runs, the hook reports whether it worked, so the decision log
shows what was executed and what failed.

The rules are in `policies/coding-agents/`: what is routine, what waits for a
person (deleting recursively, pushing to main, publishing, reading a `.env`
file) and what is always blocked (wiping a disk, reading SSH or cloud
credentials). Change them like any other policy.

The behaviour model (ADR 0021) learns each coding agent's normal too: the
programs it runs and the files and domains it touches. A rule on
`context.behaviour.score` sends a command it has never run before to a person.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `RISKBOUND_HOOK_WAIT` | `300` | Seconds to wait for a person before giving up. Claude Code's own limit on a hook is 600 |
| `RISKBOUND_FAIL_OPEN` | not set | Set to `1` to let actions run when Riskbound cannot be reached. A key that Riskbound refuses (revoked, or bound to another agent) is not an outage: the action is stopped either way |
| `RISKBOUND_API_URL`, `RISKBOUND_AGENT_KEY` | from the saved file | Use these instead of the saved file, on a build server for example |
| `RISKBOUND_AGENT` | `claude-code` | The agent's name, when it differs per project or machine. The key `hook install` saved is bound to the agent it was installed for, so another name also needs `RISKBOUND_AGENT_KEY` set to a key made for that agent |

## When Riskbound is down

The hook fails closed: if Riskbound does not answer, the action does not run
and Claude Code is told to ask the developer to check that Riskbound is
running. This is the safe default for an agent that can change files and run
commands.

`RISKBOUND_FAIL_OPEN=1` reverses it. Actions then run unchecked and unrecorded
while Riskbound is down, with a note on each. Use it only where a stopped
agent costs more than an unchecked one.

## Limits

- A seatbelt, not a sandbox. The rules match a shell command as text. They
  catch the common forms, not every spelling: a script that deletes files, or
  a path held in a variable, will not match. Run agents that act on
  production in a container as well.
- The hook covers Claude Code on machines where it is installed. A developer
  who can edit the settings file can remove it. On managed machines, put the
  hook in Claude Code's managed settings so it cannot be removed.
- A request that timed out is finished. When Claude Code tries again, that is
  a new request and needs a new approval.
- The hook adds one round trip to Riskbound per action. Against a local
  Riskbound that is a few milliseconds; against a remote one it is the network
  round trip.
