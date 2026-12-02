# 1. Overview

## The problem

Your AI agent can take real actions: refund a customer, change a record,
send money. Today the only thing that limits it is its prompt. A prompt is
not a control. You cannot prove what it allowed, and you cannot stop it in
one click.

## What Riskbound does

Riskbound sits between your agent and the actions it takes. It does four
things for you.

**1. Governance before each action.** Before the agent acts, it asks
Riskbound. Riskbound checks your rules and gives one of four answers:

| Answer | What happens |
|---|---|
| `allow` | The action runs |
| `ask_human` | The action waits until a person approves it |
| `dry_run` | Only a safe practice version runs, never the real action |
| `block` | The action does not run, and your code gets the reason |

Your rules live in Riskbound, not in the agent. You can change them without
changing the agent. Each agent can also have a daily spending cap and a rate
limit, and anyone on call can pause one agent or stop every agent at once.

**2. A risk view.** The dashboard shows every agent Riskbound has seen, the
tools it uses, how its requests ended, and a risk score in five parts. Each
part shows the numbers behind it, so you can see why a score is what it is.
Failures are grouped by cause, so you can see what goes wrong most often.

**3. Evidence.** Every answer, every approval and every rule change is
written to a log that cannot be edited. Each entry is chained to the one
before it and signed. Anyone with your export and our public key can check
the whole record with one small script, without trusting us.

**4. Insurance, later.** The record Riskbound keeps is the kind of record an
insurer needs to price cover for AI agents. Standards packs, which map your
controls to common frameworks, are in every edition. Insure, which turns the
record into an insurer pack with an indicative price, is **(Enterprise)**.
Neither is part of this guide yet.

## Two ways to connect

| Way | Code change | Best for |
|---|---|---|
| **SDK** (TypeScript or Python) | A few lines around each sensitive action | Agents you build and run yourself |
| **Gateway** | None. You change the agent's tool configuration | Agents that use tools over MCP (Model Context Protocol) |

Both use the same rules, the same dashboard and the same evidence. You can
use both at once.

## What you get as a design partner

- Your own Riskbound account (we call it a tenant), run by us.
- The dashboard, the two SDKs and the gateway.
- Direct help from the team that builds Riskbound, while you connect your
  first agent and after.
- A real say in what we build next.

## What we need from you

- **One agent and one sensitive action** to start with. Page 2 helps you
  pick.
- **Two people**: a platform or risk lead, and one engineer.
- **Your rules in plain words**, for example "refunds over $500 never run".
  We help you turn them into policy.
- **Honest feedback.** Tell us what is confusing, slow or missing.

Next: [2. Before you start](02-before-you-start.md).
