# Rules for coding agents

`riskbound.md` is one file of rules for an AI coding assistant. With it,
the assistant puts the action inside the guard, keeps limits in the policy
and writes Cedar that Riskbound accepts. Without it, assistants tend to
guess at the API.

It is written for Riskbound 0.10 and is updated with each release that
changes the SDKs or the policy model.

## Add it to your project

Copy the file into the project where your agent's code lives.

| Assistant | Where it goes |
|---|---|
| Claude Code | `.claude/rules/riskbound.md`, or add a line `@rules/riskbound.md` to your `CLAUDE.md` |
| Cursor | `.cursor/rules/riskbound.mdc` |
| Others that read `AGENTS.md` | Paste it into `AGENTS.md`, or link to it from there |

```bash
mkdir -p .claude/rules
curl -fsSL https://raw.githubusercontent.com/riskboundhq/riskbound/main/rules/riskbound.md \
  -o .claude/rules/riskbound.md
```

Read the file before you add it, as you would any instructions you give an
assistant.

## What it is not

It tells an assistant how to write code that uses Riskbound. It does not
check anything. To put a coding assistant's own shell commands, file edits
and web requests behind a policy, see `docs/coding-agents.md`.
