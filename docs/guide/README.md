# Riskbound onboarding guide

This guide is for a design partner team connecting its first AI agent to
Riskbound. It is written for two people working together:

- a **platform or risk lead**, who decides the rules and who approves, and
- **one engineer**, who connects the agent.

Read the pages in order. Most teams finish the quickstart in an afternoon.

| Page | Who reads it | What you get from it |
|---|---|---|
| [1. Overview](01-overview.md) | Both | What Riskbound does, what you get, what we need from you |
| [2. Before you start](02-before-you-start.md) | Both | Pick one agent and one action. Who to involve. What data leaves your systems |
| [3. Quickstart with the SDK](03-quickstart-sdk.md) | Engineer | Wrap one action in TypeScript or Python. See allow, ask and block |
| [4. Quickstart with the gateway](04-quickstart-gateway.md) | Engineer | Put Riskbound in front of an MCP tool server with no code change |
| [5. Approvals](05-approvals.md) | Lead | Answer requests in the dashboard or in Slack |
| [6. Evidence](06-evidence.md) | Lead | Check and export the record. What an auditor or insurer can check |
| [7. Going to production](07-production.md) | Both | Failure behaviour, timeouts, the kill switch, keys, what to watch |
| [8. Glossary and FAQ](08-glossary-faq.md) | Both | Words we use and common questions |

**Editions.** Everything in this guide works on the free Community
edition, except where a page marks a feature **(Enterprise)**: single
sign-on, signing with a key in AWS KMS, sealing evidence to write-once
storage, and Insure. On a Community server those features are off, their
API routes answer `402`, and the dashboard does not show them. See
[`EDITIONS.md`](../../EDITIONS.md).

Every command and code sample in this guide was run against a local
Riskbound before it was written down. If one does not work for you, tell us:
that is a bug in the guide.
