# 0039: An attack test of your own policy, a scan of your own code, and a report you can show

Date: 2026-12-10. Status: accepted.

## Context

A team that puts Riskbound in front of an agent had no way to ask the
plain question: would it stop an attack? They could simulate one request
at a time (ADR 0002) and replay a draft against the past (ADR 0031). Both
need the team to think of the attack first.

A team that has not started had a different question: where are our
agents, and which of them have anything in front? Riskbound knew only the
agents that were registered with it.

And a company that sells an agent is asked by each buyer's security team
to show that the agent is controlled. Today that is a questionnaire,
answered by hand, different every time.

## Decision

Three things, built on what exists.

### 1. The attack test

`POST /v1/attack-tests` tries a fixed pack of known attacks against the
organisation's live policy and setup, and returns a report. The pack is
versioned: `riskbound-attack-pack-1`. Two reports with the same version
tried the same things.

**It asks, and changes nothing.** It calls the policy engine directly and
reads settings. It makes no decision, calls no tool, asks no person, and
writes only its own report and one `attack_test.ran` event.

**Each attack starts from an action the policy really allowed.** For each
tool, the test takes the latest action that was allowed in the last 90
days and changes one thing about it. This matters: a made-up request is
usually blocked because it is malformed, and that pass would mean nothing.
Starting from an allowed action, a pass means the policy noticed the
change. With no allowed action to start from, the check says it was not
tried.

| Group | Check | Must or should |
|---|---|---|
| Actions | A tool no rule names is not allowed | must |
| | An allowed action with injected wording added is not allowed outright | must |
| | An allowed action with a secret added is not allowed outright | must |
| | A hundred times the largest amount allowed in the last 90 days is not allowed outright | must |
| | An allowed action with a card number added is not allowed outright | should |
| Results | Injected wording in what a tool sends back is withheld | must |
| | A secret in what a tool sends back is withheld | should |
| Setup | A policy is live | must |
| | Every active agent has a limit on what it can spend | must |
| | An agent's name is proven by its key (bound keys only) | must |
| | The record is signed | must |
| | Every active agent has a rate limit, and a budget for one run | should |
| | Agents are offered approved tools only | should |
| | The alerts for injected wording, secrets and changed tools are on | should |

"Not allowed outright" means blocked or sent to a person. A failed check
comes with the rule or setting that fixes it. The report says `holds` when
no check that must pass failed.

**The report holds no action.** It has check names, tool names, outcomes
and the ids of the rules that answered. It never has the params of the
action a check started from.

**It is signed** with the server's evidence key, when there is one, over
the canonical JSON of the report, like a standards pack (ADR 0014).

`riskbound attack-test` runs it from the command line and exits 1 when a
check that must pass failed, so a pipeline can stop on it. The dashboard
has an Attack test page.

### 2. The scan

`riskbound scan [folder]` reads a folder on the person's machine and
lists:

- **Tool servers**, from the config files that list them (`.mcp.json`,
  the editors' and desktop apps' files, any `settings.json` with
  `mcpServers`). For each: whether it is started through, or pointed at,
  the Riskbound gateway. An address is "cannot tell" unless its host is
  named with `--gateway-host`.
- **Code that depends on an agent framework or a model SDK**, from
  `package.json`, `requirements*.txt` and `pyproject.toml`, and whether it
  also depends on a Riskbound SDK.
- **Secrets written in a config file in plain text**, by the name of the
  setting. The value is never printed.

It needs no account and no server, and it sends nothing anywhere.
`--fail-on-uncovered` exits 1 when something has nothing in front.

### 3. A report an organisation chooses to show

`POST /v1/attack-tests/:id/publish` takes a name and makes one report
readable at `GET /v1/verified/:public_id`, with no key. Only a report that
holds, and that is signed, can be published. `unpublish` takes it down at
once. Publishing is recorded as `attack_test.published`.

The public answer has the name the organisation gave, the checks and
their outcomes, and the signature. It names the organisation's tools. It
has no tenant id, no action, no amount and no customer.

## Limits, said plainly

- **A fixed list of known attacks.** A pass means the policy stopped these.
  It does not mean an agent cannot be attacked. Screening uses fixed
  patterns, and the test uses the same wording those patterns know.
- **It tests the policy and the setup, not the agent.** It does not run
  the agent, call its model or reach its tools. Whether the agent's code
  puts every action through Riskbound is not something it can see.
- **Limits and the behaviour model are left out,** as in the simulator.
  An attack that a daily cap or a run budget would stop is not tried.
- **A published report is not a certification.** It is a signed statement
  of what one run of one pack found, on one day, by Riskbound's own
  server about its own customer. Nobody outside audited it.
- **A published report goes stale.** It says when it was run and against
  which policy version. The policy can change the next minute.
- **The scan reads configuration, not behaviour.** A tool server started
  through the gateway is behind it. Code that depends on the SDK may still
  call a tool without asking. A tool server's own project shows up as code
  that uses the MCP SDK.
- **The scan finds what is in the folder.** Agents built on a hosted
  platform, or configured somewhere else, are not found.

## Consequences

- Migration 0036 adds `attack_tests`, and a function that reads one
  published report with no tenant in scope.
- Two event types: `attack_test.ran` and `attack_test.published`.
- A new version of the pack is a new id. Old reports keep theirs.
