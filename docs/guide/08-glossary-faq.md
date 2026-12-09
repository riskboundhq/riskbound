# 8. Glossary and FAQ

## Glossary

| Word | Meaning |
|---|---|
| **Action** | Something your agent does that changes the world, such as a refund |
| **Agent** | One AI agent, registered in Riskbound under a short name such as `support-bot` |
| **Tool** | The name of an action as policy sees it, such as `refund` |
| **Params** | The details your agent sends with a request, such as the amount. Policy reads them as `context` |
| **Decision** | Riskbound's answer to one request: `allow`, `ask_human`, `dry_run` or `block` |
| **Reason** | Why a decision came out the way it did: a rule's `@id`, or a word like `spend_cap` |
| **Policy** | Your rules, written in Cedar. Each change is a new version. One version is live at a time |
| **Cedar** | An open policy language. Riskbound uses it to evaluate your rules |
| **Approval** | A request waiting for a person to approve or reject it |
| **Approver** | A person allowed to answer approvals |
| **Dry run** | A safe practice version of an action. Only your dry-run handler runs, never the real action |
| **Minor units** | The smallest unit of a currency, such as cents. $480.00 is `48000` |
| **Daily spend cap** | The most an agent may spend in a day, summed from `amount_minor` |
| **Rate limit** | The most actions an agent may take in a minute |
| **Kill switch** | One control that blocks every agent in your account at once |
| **Tenant** | Your account in Riskbound. Your data is kept apart from every other tenant's |
| **Admin key** | A key for people and setup: rules, agents, approvals, evidence |
| **Agent key** | A key for an agent. It can only ask for decisions and report results |
| **SDK** | The small library you call from agent code: `guard()` |
| **Gateway** | A proxy that checks every MCP tool call, with no change to agent code |
| **MCP** | Model Context Protocol, a common way for AI agents to call tools |
| **Fail closed** | When Riskbound cannot be reached, the action does not run. The default |
| **Fail open** | When Riskbound cannot be reached, the action runs unchecked. Off by default |
| **Event** | One entry in the evidence log |
| **Evidence log** | The record of every decision, approval and change. It is append-only, hash-chained and signed |
| **Hash chain** | Each event holds a hash that covers the event before it, so a change anywhere breaks every hash after it |
| **Signature** | Proof, made with our private key, that an event came from Riskbound. Anyone with our public key can check it |
| **Seal** | A copy of a batch of events in write-once storage that nobody can change. Enterprise |
| **Export** | Your whole evidence log as a file, one JSON object per line |
| **Risk score** | A score for each agent in five parts, each with the numbers behind it. Shown on **Watch / agent** |

## What the reasons mean

| Reason | What happened | What to do |
|---|---|---|
| a rule `@id`, such as `refund-hard-cap` | That rule decided | Expected, if the rule is right |
| `no_matching_policy` | No rule permits this tool with these params | Add a rule, or check the tool name and params |
| `no_active_policy` | No policy version is live | Make a version live |
| `unknown_agent` | The agent name is not registered | Register it, or fix the name in code |
| `agent_paused` | Someone paused the agent | Resume it when it is safe |
| `agent_not_bound` (an error, 403, not a decision) | The key is bound to another agent than the one the request names | Use the key made for this agent, or make one on the Keys page |
| `key_not_bound` (an error, 403, not a decision) | The organisation only accepts keys bound to an agent, and this key is bound to none | Make a new key for the agent and revoke the old one |
| `agent_killed` | Someone killed the agent | Register a new agent |
| `kill_switch` | The kill switch is on | Release it when it is safe |
| `rate_limited` | Over the agent's per-minute limit | Check for a loop, or raise the limit |
| `spend_cap` | This amount would go over the daily spend cap | Wait for tomorrow (UTC), or raise the cap |
| `run_action_cap`, `run_spend_cap`, `run_time_cap` | This run of the agent reached its budget of actions, spend or minutes | Check the run for a loop. Begin a new run, or raise the budget on the Agents page |
| `run_stopped` | Someone stopped this run | Begin a new run when it is safe. The agent's other runs were not stopped |
| `approval_rejected` | A person said no | Expected |
| `approval_expired` | Nobody answered in time | Check approvers are getting requests |
| `dry_run_unsupported` | Policy asked for a dry run, but the call had no dry-run handler | Add one, or change the policy |
| `policy_error`, `limit_error` | Riskbound hit an error and failed closed | Tell us |

## FAQ

**Does Riskbound see my customers' data?**
Only what you put in params. Send ids and amounts, not names, emails or card
numbers. What the action returns is never sent. See page 2.

**What if Riskbound is down?**
Your sensitive actions stop, and your code gets `RiskboundUnavailableError`.
Nothing runs unchecked unless you chose fail open. See page 7.

**How much delay does a check add?**
One round trip to Riskbound. On a laptop against a local Riskbound, the
gateway check added about 5 ms. That is a local measurement, not a
production number. Measure on your own setup.

**Can the agent approve its own request?**
No. Only admin keys can approve, and an agent has an agent key.

**Can the agent change the rules?**
No. Only admin keys can write or activate policy.

**Can we change a rule without redeploying the agent?**
Yes. Save a new policy version and make it live. The next request uses it.

**Can we go back to an old rule?**
Yes. Make the older version live again. Every version is kept.

**Can someone delete or edit an entry in the log?**
Not through Riskbound. And if anyone changed the database directly, the
chain and signatures would show it. See page 6.

**Is the daily spend cap per currency?**
No. It adds up `amount_minor` across all requests for the agent that day,
whatever the currency. If your agent works in several currencies, tell us.
Requests that are allowed, approved, or still waiting for approval count.
Blocked, rejected and failed ones do not.

**When does "a day" start for the spend cap?**
At midnight UTC.

**Can we use the SDK and the gateway together?**
Yes. Both use the same agents, rules and log.

**Do you support languages other than TypeScript and Python?**
Not yet. Any language can call the HTTP API directly (`POST /v1/decisions`).
The [main README](../../README.md#api) lists the routes. The SDKs also
handle approvals, fail closed and result reports for you, so tell us before
you build your own.

**Can we run Riskbound in our own cloud?**
Not today. We run it for you.

**Single sign-on?**
Enterprise. With OpenID Connect, through your identity provider. On the
Community edition, people sign in to the dashboard with an admin key and a
name.

**Insurance?**
Insure, the insurer pack and its indicative price, is Enterprise. The
evidence you build now, on any edition, is the input. See page 1.

**Which edition do we have?**
`GET /v1/edition` on your server says `community` or `enterprise`, with no
key. See [`EDITIONS.md`](../../EDITIONS.md).

**Who do we call when something looks wrong?**
Us, directly. Pull the kill switch first if you need to.
