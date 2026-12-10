# Changelog

What each release of Riskbound changed, newest first. Sections from 0.8.2 on
are built from the change notes in `.changes/` (see `.changes/README.md`).
Earlier ones were written by hand.

<!-- releases -->

## 0.16.0 (2026-12-09)

### Added

- A hosted Riskbound's operator console can sign people in with passkeys: new operator routes keep each passkey's public half, one-time links to add one, and sessions (ADR 0036). The operator key stays on the console's server. Off unless the operator routes are on, so a self-hosted install is unchanged.

## 0.15.0 (2026-12-09)

### Added

- The Approvals page has an Email section where the server can send email: an admin turns the approval email on or off and names up to five addresses. The same setting is `GET` and `PUT /v1/approvals/email`. A change is in the evidence log, without the addresses.
- On a hosted service, an action that waits for a person is emailed to the organisation: the agent, the action, the rule, the amount and when the request runs out, with a link to the Approvals page. It carries no other detail of the action, and nobody can approve from the email. At most 20 an hour. A self-hosted server with no mail receiver behaves as before.

## 0.14.0 (2026-12-09)

### Added

- An agent key can be bound to its agent: `POST /v1/keys` takes `agents`. A bound key can ask, report and trace for those agents only, and cannot read another agent's decisions. A key made without `agents` may still name any agent, as before.
- An organisation can refuse agent keys that are bound to no agent: `PUT /v1/keys/binding-rule`, or the Keys page. Off by default. Turning it on stops every unbound agent key at once, and the page says how many that is first.
- The signed record of a decision now says whether the agent's name was proven by the key (`key_bound`), and the record of a new key names its agents.

### Changed

- `riskbound keys create` and `riskbound quickstart` bind the key they make to its agent, and `keys list` shows which agent each key is for. Against a server older than 0.14 the key is made as before and the CLI says so.
- The Keys form asks which agent a key is for, the list shows it, and the first-run step binds its key. A key bound to no agent is marked.

### Fixed

- The coding-agent hook no longer lets an action run under `RISKBOUND_FAIL_OPEN=1` when Riskbound refuses its key (401 or 403). Failing open is for when Riskbound cannot be reached, not for when it has said no.

## 0.13.0 (2026-12-09)

### Added

- `riskbound quickstart` makes a starter refund policy live, registers a sample agent with a key and checks three sample refunds as that agent. A new install shows a real allow, a real hold and a real block in one command, and gets the two variables its own agent needs. A policy that is already live is left as it is.
- An Add agent button on the Agents page registers an agent with its daily cap and rate. Until now an agent could only be registered through the API or the CLI.
- The Overview shows three first steps to a new organisation until its first action is checked: add an agent with its key, make a starter policy live, and put the check in the agent's code. It works on a hosted service too. A person with no code yet can see what the live policy answers for three sample refunds.

### Changed

- A new install's API listens on port 8200, the port every SDK sample and guide uses. An install made earlier keeps port 8000. The CLI also reads `RISKBOUND_URL`, the name the SDK docs use; `RISKBOUND_API_URL` still works.

## 0.12.0 (2026-12-09)

### Added

- A budget for one run of an agent: a limit on actions, spend or minutes, set on the agent. Over it, the run's next action is blocked and an alert opens; the agent's other runs go on. Only actions that name their run are counted, and the run id comes from the caller.
- The Agents page shows and sets each agent's budget for one run. A run's page shows what it has used and has a Stop run button.
- A policy can read `context.run`: how many actions the run has made, what it has spent and how long it has gone on. A rule can send a long run to a person, or refuse an action that names no run.
- Stop one run without stopping the agent: `POST /v1/runs/:id/stop`. Every later action that names the run is blocked, and the stop is in the evidence log. A stopped run stays stopped.

### Changed

- The gateway names one run for each session on every check, whether or not traces are on, so a run budget and a run stop always apply through the gateway. A session of more than 1,500 tool calls goes on in a new trace; its decisions stay with the session's run.

## 0.11.1 (2026-12-09)

### Added

- On a server that emails alerts, an admin chooses on the Alerts page whether alerts are emailed and to which addresses, up to five. Turning the email off stops the email only: the alert still opens. A change is recorded in the evidence log, without the addresses. Nobody confirms a new address, so an organisation's alert emails stop at 30 a day.

## 0.11.0 (2026-12-09)

### Added

- On a hosted service, an alert can reach the organisation by email. Where the operator has set a receiver for its notices, each raised alert is handed to it with the organisation's name and contact address, and the receiver sends the email. The API still sends no email itself, and a self-hosted server with no receiver behaves as before.

## 0.10.2 (2026-12-09)

### Security

- The API and dashboard images no longer carry npm, npx, corepack or yarn, which the server never ran. The gateway image keeps an up-to-date npm, because a tool server can be started with `npx`. The library that reads request bodies is updated past a flaw that could let one request stop the API; we could not make it happen on our own stack.
- A request with a very long list is refused on its length, before any item is read. A caller with a valid key could send a 1 MB list of junk items that cost the API about 170 ms and 170 MB to turn down, on three fields. `docs/image-scan.md` says what the image scan still reports and why.

## 0.10.1 (2026-12-09)

### Added

- The benchmark also measures a large policy against a small one, and a busy agent against a new one. `docs/benchmark.md` has the results.

### Fixed

- A check with a large policy is fast. The engine read the whole policy text again for every question it asked, which took about 5 ms each time for 111 rules; it now reads a policy once and keeps it. On a laptop, a check with 111 rules took a median of 5.8 ms, down from 15.3 ms. Decisions are the same.
- A check no longer gets slower as an agent's day gets longer. It used to add up every earlier decision to find the day's spend and the last hour's actions; the database now keeps running totals. On a laptop, a check for an agent with 13,200 decisions in the last hour took a median of 5.1 ms, down from 10.8 ms. The daily cap is enforced as before. Adds a migration.

## 0.10.0 (2026-12-08)

### Added

- Policy replay. Before a policy goes live, see what it would have decided for the actions your agents really asked for: in the dashboard under the policy editor and on a stored version's page, with `riskbound policy replay <file>`, or `POST /v1/policies/replay`. It records nothing. A long replay is cut short and says so.

## 0.9.0 (2026-12-08)

### Added

- Alerts. Riskbound now tells a person when an agent is blocked again and again, an action carries a secret or injected wording, an action is far from the agent's normal, a risk score is high, the kill switch is on, or an evidence check fails. One alert is raised and stays open until someone resolves it. An alert never changes what an agent may do.
- A raised alert shows on the new Alerts page in the dashboard, goes to Slack when Slack is set up, and is posted as JSON to `ALERT_WEBHOOK_URL` when you set one. Riskbound sends no email itself; the webhook's receiver can.
- Rules for coding agents in `rules/`: one file to give Claude Code, Cursor or another assistant so it writes guards and Cedar policies for Riskbound correctly.
- A benchmark of how long a check takes through the SDK and the gateway: `npm run bench` in `e2e/`, with the method and results in `docs/benchmark.md`. The published numbers are from a laptop, not a production server.
- A changelog in the repository. `CHANGELOG.md` lists what each release changed, and the GitHub release carries the same text.

### Fixed

- On the single sign-on settings page, a long group name stays on one line. It used to wrap, which made one group look like two.

### Security

- The code is scanned with CodeQL, and the API, gateway and dashboard images are scanned for known vulnerabilities, on every change and once a week. The scans report; they do not yet block a merge.

## 0.8.1 (2026-12-08)

The standards packs now count traces as evidence, and an Enterprise admin can set up single sign-on in the dashboard.

- Standards packs count traces. A new control reads how many runs were recorded and sealed, how many steps the gateway saw itself, and whether text is kept. The EU AI Act, ISO/IEC 42001 and AIUC-1 packs map it where they ask for logs of what a system did.
- A pack shows what the records show. It is not a certification, and steps an agent reported itself are still the agent's own account.
- Enterprise: a settings page for single sign-on. An admin sets up OpenID Connect or SAML and says which groups are viewers, approvers and admins. The page holds no secret, only the name of one kept on the server.
- Requiring single sign-on is a separate switch that asks first. Saving settings that would leave nobody as an admin asks too.
- Group names are entered one on each line, so a directory name with commas in it stays one group.
- This is 0.8.1 because the 0.8.0 release did not finish: only the SDKs went out under that number, and they are the same code.

## 0.7.0 (2026-12-08)

Traces no longer need a change to agent code, opening kept text leaves a record, and Enterprise sign-in works with SAML.

- The gateway records every tool call as a step of a trace: the tool, the timing, whether it failed, and a fingerprint of what went in and came out. The agent's code does not change. These are steps Riskbound saw happen, and are marked so, next to steps an agent reports itself.
- Recording never affects a call. If the steps cannot be sent, tool calls go on as before, still checked.
- Opening the text kept for a trace is written to the signed evidence log, with who opened it. The entry holds no text.
- A run nobody ended is closed after a day and sealed. The steps of old runs are deleted after 90 days by default; each run's seal stays.
- Enterprise: sign in with SAML 2.0 as well as OpenID Connect, with the same viewer, approver and admin roles. Sign-in must start at the dashboard, and a response nobody asked for is refused.

## 0.6.0 (2026-12-07)

A reviewer can read what an agent read and wrote, if your organisation turns that on. People who sign in with single sign-on now have roles.

- Traces can keep text. It is off by default. Text is kept only when an admin has turned storing on and the agent's SDK asks for it. Either alone keeps nothing.
- Every text that is sent is screened. A text with a secret in it is never kept. Kept text is deleted after 1 to 30 days, and turning storing off deletes it at once.
- A middle setting, screen, reads a text for secrets, personal data and injected wording, records what it found on the step, and drops the text.
- Each change to the setting is in the signed evidence log, with who made it. Reading kept text is not recorded yet.
- Enterprise: people who sign in with single sign-on are viewers, approvers or admins, from the groups your identity provider sends. A person no group gives a role may not sign in. Admin keys work as before.
- The API accepts requests up to 1 MB, and says so plainly when one is larger.

## 0.5.0 (2026-12-07)

Riskbound can now record the steps that led to an action, hand an auditor a document, and sit in front of a tool server at a URL.

- Traces. A run records the steps an agent took, such as model calls, searches and tool calls, and ties them to the decisions made along the way. Ending a run seals it in the signed evidence log.
- Traces hold no prompt or document text. For each text, Riskbound keeps its name, its length and a hash, made on your side. Steps reported by the SDK are the agent's own account and are labelled so.
- A standards pack can be downloaded as a report to read, print or save as a PDF. It shows coverage, gaps and what the records show for each item, and carries the signed pack's digest.
- The MCP gateway can front a tool server at a URL, over https, as well as one it starts itself. Credentials come from the gateway's environment, never from the config file.
- Both SDKs gain a run() call. A trace never changes what a guard decides.

## 0.4.0 (2026-12-07)

Riskbound now reads what an action carries, not only what it does, and tells the policy.

- Content screening reads the text of every action for secrets, personal data and wording that tries to take over a model. A caller can send extra text to be screened too, such as a model's reply before it goes out.
- Screening never decides. It reports what it found to the policy, and a rule you write decides. Nothing changes until a policy has such a rule.
- The signed record holds what was found, where and how many times, never the text.
- Screening uses fixed patterns, so it finds known forms only. A plain password, a name or reworded injection passes.
- The approvals page and the decision log show what screening found, so the person deciding can see why a rule sent an action to them.
- Screening is a control in the standards evidence, mapped to items in the OWASP Top 10 for Agentic Applications and MITRE ATLAS. Coverage of those items stays partial.

## 0.3.0 (2026-12-03)

Riskbound learns what is normal for each agent, and anyone can now create an organisation on Riskbound Cloud.

- A behaviour model learns each agent's normal from its own accepted actions and describes every new action against it: a tool it never uses, an amount far above its usual, an odd hour, a burst. It never decides; a policy rule does.
- The model is statistics, not a trained network. Every number in it can be shown to a person and recomputed from the decision log.
- Self-serve sign-up for Riskbound Cloud, with a free monthly allowance of checked actions and an email before the allowance runs out.
- When the allowance is used up, Riskbound stops checking and says so, and the action does not run. An unchecked action never looks checked.
- The dashboard shows this month's usage and sends security headers on every page.

## 0.2.1 (2026-12-02)

A small release on the day of the launch.

- The docs no longer say the packages are yet to be published. No change to how anything works.

## 0.2.0 (2026-12-02)

Riskbound is open source under Apache 2.0, with the SDKs on npm and PyPI.

- Control. A policy check before each sensitive agent action, with four outcomes: allow, ask a person, dry run or block. Approvals, rate limits, spending caps, and a kill switch per agent and for everything.
- Evidence. An append-only, hash-chained log of every decision, signed, that an outside party can verify without us.
- Watch. An inventory of agents, an explainable risk score for each, and failures grouped by cause.
- Standards packs. Evidence mapped to NIST AI RMF, ISO/IEC 42001, the EU AI Act, the OWASP Top 10 for Agentic Applications, MITRE ATLAS and AIUC-1, as signed files.
- SDKs for TypeScript and Python, an MCP gateway that checks tool calls with no change to agent code, a dashboard and a CLI.
