# Changelog

What each release of Riskbound changed, newest first. Sections from 0.8.2 on
are built from the change notes in `.changes/` (see `.changes/README.md`).
Earlier ones were written by hand.

<!-- releases -->

## 0.21.2 (2026-12-12)

### Added

- The dashboard has its own error and not-found pages. A page that fails to load says so and offers to try again, in place of the framework's default screen. Amount fields for an incident cost and a programme claim accept a comma, as in 1,250.

### Changed

- Clean-up with no change to the API. Every signed document is now signed by one function. The public certificate directory only reads: a timer re-checks listed certificates. Amounts in currencies without two decimals, such as the yen, are written correctly. Three failures that were silent are now logged.

## 0.21.1 (2026-12-12)

### Added

- A `screening` policy template: four rules that name no tool and stop a secret or injected wording in an action or in what a tool sends back. It combines with every other template. The attack test's advice now points to it.

### Fixed

- A new organisation's first-run setup now passes the attack test. The starter policy carries the screening rules the test asks for, and once the first agent key is made, bound to its agent, only bound keys are accepted. Before, the starter failed four checks that must pass.

## 0.21.0 (2026-12-12)

### Added

- A Billing page for admins: what was checked this month, what is included, and where the organisation stands. Where billing is open it links to Stripe to add a way to pay or manage it; elsewhere it says paying is not open yet.
- Billing through Stripe, built and switched off. With four settings a hosted Riskbound lets an organisation add a way to pay on Stripe's page, and checks past the allowance are then billed, not refused. Without them nothing changes. It has not been run against Stripe yet. See ADR 0051.
- A Certification page shows each criterion of the standard, whether it holds and where to fix it, issues the certificate, shows its public link and badge, and puts it in or out of the public directory. It needs `RISKBOUND_CERTIFIED_URL` for the link and the badge.
- A Cover programme page, shown only where the programme is open: what is on offer, who may join and why not yet, joining by accepting the terms, what is left under the yearly cap, and claims with what the record shows for each.
- A cover programme, built and switched off. Where an operator names a provider, a yearly cap and the terms, an organisation that is certified and has a history joins by accepting them, puts a claim in from an incident, and the provider's decision is recorded, never past the cap. Riskbound decides no claim. See ADR 0052.
- An Incidents page, under Today. Open an incident from a decision or by hand, add decisions, recorded losses, costs and notes, see what it adds up to by currency, close or reopen it, and download the signed file.
- Incidents: when an agent's action goes wrong, the decisions involved, recorded losses, what it cost to deal with and notes are kept together, and exported as one signed file with every signed event about those decisions. A person's words and amounts stay out of the signed record. See ADR 0050.
- Riskbound Certified: a published standard, `RB-1`, of eight criteria read from an organisation's own setup. An admin signed in as themselves is issued a signed certificate with a public page. It is checked again whenever it is looked at, lapses when a criterion stops holding and is restored when all hold. See ADR 0049.

## 0.20.0 (2026-12-12)

### Added

- Every decision says what the action exposes: a customer, the public, money or data. The caller can state it, or it is read from the tool's name. A policy reads it as `context.exposure`, and the decision log and dashboard filter by it. It is a description, and a guess is marked as one. See ADR 0047.
- A tool in the gateway's config takes `exposes`: what it reaches outside your organisation (`customer`, `public`, `money`, `data`). The gateway sends it with each call of that tool, and a policy reads it as `context.exposure`.
- `guard()` and `tool()` take `exposes`: what the tool reaches outside your organisation (`customer`, `public`, `money`, `data`). A policy reads it as `context.exposure`. Left out, Riskbound reads it from the tool's name, which is a guess.
- `guard()` and the `tool` decorator take `exposes`: what the tool reaches outside your organisation (`customer`, `public`, `money`, `data`). A policy reads it as `context.exposure`. Left out, Riskbound reads it from the tool's name, which is a guess.
- An Exposure page lists the tools your agents used with what each exposes and where that comes from: set here, stated by the agent's code, or guessed from the name. An admin sets it for a tool, which wins over both, and can take the setting away. Each change is recorded.
- Screening reads what an agent is about to send for a promise, an admission of fault or abuse, as `context.screening.wording` and three flags. Fixed English phrases. `any` and `findings` keep their meaning, so older rules decide as they did. A new policy template, `outward`, uses it. See ADR 0048.

### Changed

- The Overview shows where an organisation stands in four steps (connect, govern, prove, cover) with the next thing to do, and what its agents put in front of people in the last hundred decisions. The menu is regrouped to match: Today, Govern, Prove and Cover. No page moved or was renamed.

## 0.19.0 (2026-12-12)

### Added

- The Attack test page shows a badge for a published report, as a shield or a strip, for a dark or a light page, with a snippet to copy onto your own website. The badge is drawn from the report each time, and turns grey if the report is taken down. It needs `RISKBOUND_VERIFIED_URL` to be set.
- A person can sign in with an email address and a password, beside a passkey. A link sets it, five wrong tries hold it for 15 minutes, and a forgotten one is mended by a new link. A new organisation's maker becomes its first admin. Only a hash is kept. See ADR 0046.

### Changed

- The dashboard now says that a published attack test and published requirements are on a public page that search engines may list, not only shown to people who hold the link. Take one down to remove it.

## 0.18.0 (2026-12-11)

### Added

- Enterprise: a signed claim file with the terms, the loss, the action and every signed event about it. A provider checks it with the one-file script `scripts/verify-claim-file.ts`, with no access to Riskbound.
- Enterprise: a claim on a cover for a recorded loss. Riskbound checks it against the signed record and says whether the record supports it and for how much. A person records the provider's answer and the payment. Riskbound decides nothing and pays nothing.
- Enterprise: a Cover page. Write down a cover, bring it into force, download its statement, open a claim for a recorded loss, see what the record says, record the provider's answer and the payment, and download the signed claim file.
- The feed has a new category, `cover`, for cover and claim events. They carry ids and the provider's answer, never an amount.
- Enterprise: a signed statement for each cover of the value guaranteed month by month and the fee the terms put on it. It counts actions that Riskbound cleared and that ran while the cover was in force. It is a figure, not an invoice.
- Enterprise: a cover records the terms of one guarantee on one action of one agent, as agreed with a provider you name: limits, excess, fee and dates. Bringing it into force puts the terms on the signed record. Riskbound does not give the guarantee and does not check the provider.
- The Passports page sets, enforces and publishes your requirements for outside agents, shows which rules a refused passport failed, and checks one of your agents against another organisation's published requirements.
- Requirements can be published at a link anyone can read with no key. Another organisation can check its own agent against them first with `POST /v1/requirements/check/<id>`. Nothing is sent to the publisher.
- Requirements: an admin picks rules an outside agent's passport must meet, such as an attack test that held. Enforced, a passport that fails is refused with the reason `requirements_not_met` and the rules it failed. The rules read facts in a passport. They are not a certification.
- `client.tool(name, agent=...)` is a decorator that makes a tool function ask Riskbound first. Put it under your framework's own, such as `@function_tool` or `@tool`. A refusal comes back as a sentence for the model. Run under the OpenAI Agents SDK and LangChain.
- `riskbound.tool(name, options, fn)` wraps the function of an agent framework's tool so it asks Riskbound before it runs. When the action may not run, the tool answers with a sentence for the model and does not throw. A rejected request, such as a bad key, is still thrown.
- A published attack test can be added to a public list, read at `GET /v1/verified` with no key. Listing is a separate choice from publishing, one report for an organisation at a time. Each entry says whether the live policy is still the one tested. Being listed is not a certification.

### Fixed

- Enterprise pages in the dashboard lost any style that no other page used, such as the amber border of the notice on the Insure page. The stylesheet now reads those pages too.

## 0.17.0 (2026-12-10)

### Added

- Riskbound keeps the tools each agent is offered, by a hash of each definition, and which of them a person approved: `/v1/tools`. A tool that changes after approval is recorded and raises the alert `tool_changed`. An organisation can accept approved tools only, off by default. It covers tools behind the gateway, and approves a definition, not what the tool's code does (ADR 0038).
- The Agents page has a Tools section: every tool an agent is offered through the gateway, whether it is approved, new or changed since approval, a button to approve it, and the switch for approved tools only.
- The gateway reports each agent's tools to Riskbound as hashes of their definitions. Where the organisation accepts approved tools only, it hides and refuses a tool that is not approved or that changed since. `approvedTools.report: false` turns reporting off.
- `riskbound attack-test` runs the attack test and exits 1 when a check that must pass failed. `riskbound scan [folder]` lists the tool servers and agent code in a folder and says which have Riskbound in front; it reads files on your machine only, needs no account and sends nothing anywhere.
- An Attack test page: run the test, read each check with its fix, and show a report that holds to others at a signed public link, or take it down.
- The attack test tries a fixed pack of known attacks against your live policy and setup: `POST /v1/attack-tests`. It starts from actions the policy really allowed, changes one thing, and reports what got through, with the fix. It changes nothing and calls no tool. A report that holds can be shown at a public link, signed. It is a fixed list, not a proof, and not a certification (ADR 0039).
- A pooled benchmark: `GET /v1/benchmark` gives the middle and the quartiles of five ratios across organisations that opted in, with your own beside them. Off by default, only readable if you are counted, and never a figure fewer than five organisations stand behind.
- A feed for security tools: `GET /v1/feed` gives the record in order as flat items with a category, a severity and a one-line summary, and nothing an action carried. A new key role, `feed`, reads it and nothing else. Alerts are now on the signed record when they open and when they are resolved (ADR 0042).
- `riskbound feed` prints the security feed as JSON lines, oldest first, and `--follow` keeps reading. Pipe it to a log collector.
- The Keys page can make a feed key: for a security tool, it reads the feed and nothing else.
- Record what a failure cost: `POST /v1/losses` ties a loss to the decision it came from, or says the action was never checked, with the amount lost and what came back. `GET /v1/losses/figures` adds them up beside the money moved. Losses are what you record yourself and are not audited (ADR 0043).
- A Losses page: record a loss against a decision, update what came back, close it, see the loss rate for each agent, and choose whether your figures are counted in the benchmark.
- A passport for an agent: `POST /v1/passports` signs a short statement of who runs it, the live policy, the last attack test and the last 30 days, made for one place. Another organisation on the same server can admit the agent on it: `POST /v1/passports/check`, and a policy reads it as `context.passport`. It states facts, not behaviour, and is not a certification (ADR 0041).
- A Passports page: your organisation's id, what a passport says about each agent, the organisations whose agents you admit, and each passport shown to you with the answer it got.
- `listen.passports` admits outside agents on a passport. Riskbound says whether each one is admitted. An admitted agent acts as one of your own registered agents, so your policy and record apply. The session closes when the passport runs out or its holder is stopped, and never fails open.
- `passport()` asks for an agent's passport, `check_passport()` asks whether one shown to you is admitted, and `guard` takes the `passport` an action came on.
- `passport()` asks for an agent's passport, `checkPassport()` asks whether one shown to you is admitted, and `guard` takes the `passport` an action came on.
- People sign in to the dashboard as themselves, with a passkey, in every edition. An admin adds a person with a role, the person adds a passkey from a link that works once, and what they approve or change is recorded under their name. "People only" stops admin keys signing in to the dashboard. Needs `DASHBOARD_URL` on the API (ADR 0040).
- A People page: add a person, change a role, make a new link for a lost device, remove a person or a passkey, and turn "people only" on. Everyone sees their own passkeys there and can add one for another device. The sign-in page has a "Sign in with a passkey" button where the server has it set up.
- `report_tools` on both clients tells Riskbound which tools an agent is offered and returns each tool's standing.
- `reportTools` tells Riskbound which tools an agent is offered and returns each tool's standing. The gateway uses it; code that offers tools itself can too.
- What a tool sends back can be screened before the agent reads it: `POST /v1/results/check`. A rule that names `Action::"receive"` decides whether a result is delivered or withheld, and with no such rule it is delivered. Rules about actions are not asked, so an existing policy behaves as before. Findings go to the evidence log and can raise an alert. Fixed patterns only (ADR 0037).
- The gateway has every tool's result checked before the agent reads it, read-only tools included. A withheld result is replaced by a message that says the tool was called. A result that cannot be checked is withheld. `results.check: false` turns it off. It adds one request for each tool call. Text only.
- `check_result` on both clients asks whether what a tool sent back may reach the agent, before you hand it to the model.
- `checkResult` asks whether what a tool sent back may reach the agent, before you hand it to the model. The SDK carries the answer and does not decide.
- The Overview shows the money in the actions checked over the last 30 days, for each currency: how much was allowed, sent to a person and blocked. The same numbers are `GET /v1/usage/value`. It counts the amount each action carried, so an action with no amount is not in it, and currencies are never added together.

### Changed

- Enterprise: the indicative price is now `factor-v2` and reads recorded losses. They can raise the figure and never lower it, because nobody has checked that every loss was recorded. The insurer pack is version 2 and carries the losses for each agent.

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
