# How long a check takes

Measured on 2026-12-09, at commit `a823028` (the code of release 0.8.1 plus
one dashboard change). The section on policy size and busy agents was
measured the same day, on the code of release 0.10.0 plus the two fixes it
describes. Anyone can run it again: `cd e2e && npm run bench`.

## In short

- With one caller at a time, the SDK's check took a median of about 5 ms,
  and the gateway's check added a median of about 8 ms to a tool call.
- The design target is under 10 ms added per call. On this machine it was
  met at the median with one caller at a time. It was missed at the 95th
  percentile on the gateway path, and missed at every load level above one
  caller.
- One API process made about 300 decisions a second for one organisation
  and no more. Past that, callers wait in line and every call gets slower.
- A large policy costs about the same as a small one: 5.6 ms at the median
  with 111 rules against 5.3 ms with 3. Before a fix made on the day of
  this measurement it was 15.3 ms against 7.8 ms.
- A busy agent no longer waits longer than a new one. After 13,200
  decisions in one hour the same check took a median of 5.1 ms. Before a
  second fix made that day it took 10.8 ms.
- These numbers come from a laptop, not from the production server. They
  say how the software behaves. They do not say what a customer will see.

## What was measured

Two paths, each at 1, 4 and 16 callers at once. A caller makes its next call
as soon as its last one returns. Each level ran 200 calls to warm up, then
2,000 timed calls.

| Path | What the clock covers |
|---|---|
| SDK | From calling `guard()` to the moment the action starts. That is one round trip to `POST /v1/decisions`: the key check, limits, content screening, the Cedar policy, and a signed entry in the evidence log |
| Gateway, checked | A whole `refund_payment` tool call through the gateway over HTTP: the same decision, then the tool itself |
| Gateway, no check | A whole `list_orders` call, which the gateway forwards without a check. The difference between the two is what the check adds |

Every call was a refund of 1.00 USD that the policy in
`docs/use-case-refunds.md` allows. So every call was a real decision:
written, chained and signed. The result report went out after each action,
in the background, and the gateway recorded each tool call as a trace step,
as it does by default. Both add work for the server while the next call is
being timed.

A call that failed or was not allowed would have failed the run. None did.
The evidence log verified at the end of each run.

## The setup

- The production images, built from this commit, started with
  `deploy/docker-compose.deploy.yml`: the API, the gateway, Postgres 16 and
  Redis 7, with `NODE_ENV=production` and evidence signing on (a local
  Ed25519 key). One API process.
- All of it on one laptop: Apple M4 Pro, 14 cores, 24 GB, Docker Desktop
  29.5.2 with 14 CPUs and 8 GB given to it.
- The caller ran on the same laptop, outside Docker, with Node 24, and
  reached the API and the gateway at `127.0.0.1`. The gateway reached the
  API over the compose network, as it does on the server.
- The tool behind the gateway is a stand-in that answers at once
  (`e2e/tool-server/payments.mjs`).
- One organisation, one agent, with no rate limit and no daily cap, so a
  limit doing its job is not mistaken for a slow check.

## Results

The tables are from the last of three runs. The spread across the three
runs is given under each.

### SDK: from calling `guard()` to the action starting

| Callers at once | Median | 95th | 99th | Slowest | Calls a second |
|---|---|---|---|---|---|
| 1 | 6.2 ms | 9.3 ms | 13.1 ms | 34.9 ms | 151 |
| 4 | 12.6 ms | 17.6 ms | 24.0 ms | 82.0 ms | 301 |
| 16 | 50.4 ms | 64.3 ms | 80.7 ms | 90.1 ms | 307 |

Across three runs, with one caller: median 4.7 to 6.2 ms, 95th 7.8 to
9.3 ms, 99th 10.9 to 13.1 ms.

### Gateway: what the check adds to a tool call

Checked minus unchecked, at each percentile.

| Callers at once | Median | 95th | 99th |
|---|---|---|---|
| 1 | 7.4 ms | 10.1 ms | 12.5 ms |
| 4 | 13.4 ms | 17.1 ms | 20.1 ms |
| 16 | 61.5 ms | 87.1 ms | 107.9 ms |

Across three runs, with one caller: median 7.4 to 8.0 ms, 95th 10.1 to
12.2 ms.

The two whole calls those numbers come from:

| Callers at once | Checked, median | Checked, 95th | Checked, 99th | No check, median | No check, 95th | No check, 99th |
|---|---|---|---|---|---|---|
| 1 | 8.8 ms | 12.7 ms | 16.6 ms | 1.3 ms | 2.6 ms | 4.2 ms |
| 4 | 14.8 ms | 19.8 ms | 24.3 ms | 1.4 ms | 2.8 ms | 4.2 ms |
| 16 | 65.0 ms | 93.0 ms | 115.2 ms | 3.6 ms | 5.9 ms | 7.3 ms |

The gateway with a check finished 236 to 278 calls a second at 4 and 16
callers. With no check it finished 2,500 to 4,200.

### Policy size, and a busy agent

One caller at a time through the SDK, 2,000 timed calls each, one run. The
first measurements found two costs that grew, and both were fixed the same
day. The tables give the numbers after the fixes, then before.

**Policy size.** The same refund, first with the three refund rules live and
then with every template in `policies/` joined into one policy of 111 rules.
Each was measured with an agent that had made no decisions yet, so only the
policy differs.

| Rules in the policy | Median | 95th | 99th |
|---|---|---|---|
| 3 | 5.3 ms | 7.0 ms | 9.1 ms |
| 111 | 5.6 ms | 7.2 ms | 8.9 ms |

Before the fix, in the same run as 8,800 earlier decisions by the same
agent:

| Rules in the policy | Median | 95th | 99th |
|---|---|---|---|
| 3 | 7.8 ms | 9.1 ms | 10.9 ms |
| 111 | 15.3 ms | 18.8 ms | 24.9 ms |

The engine used to read the whole policy text again each time it asked a
question, up to three times for one decision. Reading it took nearly all of
the time: 4.9 ms a question for 111 rules, against 0.18 ms once the policy
is held ready. It is now read once and kept.

**A busy agent.** The three-rule policy again, for the agent that had made
every call in the tables above: 13,200 decisions in the hour before.

| Agent | Median | 95th | 99th |
|---|---|---|---|
| No decisions yet | 5.3 ms | 7.0 ms | 9.1 ms |
| 13,200 decisions in the last hour | 5.1 ms | 7.2 ms | 9.7 ms |

Before the fix, with the policy fix already in:

| Agent | Median | 95th | 99th |
|---|---|---|---|
| No decisions yet | 4.9 ms | 7.0 ms | 9.5 ms |
| 13,200 decisions in the last hour | 10.8 ms | 14.4 ms | 17.3 ms |

Each check needs what the agent has spent so far today and how many actions
it made in the last hour. Both used to be added up from every earlier
decision. The database now keeps a running total for each agent and minute
(`docs/adr/0032-running-totals.md`), and a check reads those.

The tables at the top of this page were not measured again. The full run
that produced the numbers in this section gave, for comparison: SDK median
5.4 ms with one caller, 13.2 ms with 4 and 53.5 ms with 16, and 271 to 294
calls a second at 4 and 16 callers.

## What the numbers say

**The check is a few milliseconds when nothing else is in line.** One
decision costs the server about 3 ms of work. A single caller sees that plus
the trip there and back.

**Throughput stops at about 300 decisions a second.** From 4 callers to 16
the calls finished each second did not rise, and the median wait grew four
times. In one run we watched the containers: the API process sat at one full
core while Postgres had room to spare. Two things hold it there. The API is
one Node process, which uses one core for its own work. And decisions for
one organisation are written to its evidence chain one at a time, by design,
so each entry can carry the hash of the one before it.

**For scale:** 300 a second is about 26 million decisions a day. The free
allowance on Riskbound Cloud is 10,000 a month. The limit matters for
bursts, not for totals: 16 agents of one organisation all acting in the
same instant each waited about 50 ms.

**A large policy is no longer a cost to plan around.** A hundred more rules
added well under 1 ms.

**Nor is a long day.** A check costs the same for an agent's first action
and its ten-thousandth.

**The gateway costs more than the SDK,** by 2 to 3 ms at the median. A
gateway call also carries the result report and a trace step, and it is one
more hop.

## What this does not tell you

- **Production numbers.** The production server is a small cloud machine
  with a fraction of this laptop's cores, and slower ones. Expect the
  single-caller times to be longer there and the ceiling to be lower. The
  same script measures a server: see below.
- **Your network.** The caller here was on the same machine. A real caller
  adds its own trip to the API, with TLS, which can be more than the check.
- **Your policy.** The large policy here is our templates joined. Rules
  that do more work each, or a far larger policy, were not measured.
- **Screening long text.** The refund has three short fields. Screening
  reads every string, so a long document costs more.
- **Several organisations at once.** Each has its own chain, so they do not
  wait for each other's writes, but they share the one API process. Not
  measured.
- **Approvals, dry runs and blocks.** Only allowed actions were timed.
- **The Python SDK and the gateway over stdio.** Not measured here.

## Run it yourself

Needs Docker and Node 22.18 or later.

```bash
cd e2e
npm install
npm run bench
```

It builds the images, starts the stack, measures, prints these tables and
tears everything down. About five minutes after the first build.

| | |
|---|---|
| `E2E_SKIP_BUILD=1 npm run bench` | Reuse the images from the last run |
| `BENCH_CALLS=5000 npm run bench` | Timed calls at each level. The default is 2,000 |
| `BENCH_LEVELS=1,2,8 npm run bench` | Callers at once. The default is 1, 4 and 16 |
| `BENCH_OUT=results.json npm run bench` | Also write the numbers as JSON |
| `E2E_EE=0 npm run bench` | Run as the Community edition, with no licence |

To measure a server that is already running, set `E2E_API_URL` and
`E2E_ADMIN_KEY`. No stack is started and only the SDK path is measured. It
writes real decisions into that organisation's evidence log, which cannot be
removed, so use an organisation made for the purpose. It needs a live policy
that allows `refund` at `amount_minor` 100.
