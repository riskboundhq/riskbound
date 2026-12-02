# Riskbound live demo

Two AI agents act on their own for a few minutes. Every tool call they make
goes through the real Riskbound gateway, so the dashboard fills up live: small
refunds go through, big ones wait for you, reckless ones are blocked, and every
answer lands in the evidence log.

```
 demo agents --MCP--> riskbound-gateway --MCP--> demo payments server
                            |
                            +--> Riskbound API --> dashboard (you)
```

| Agent | Tool | Allowed | A person approves | Blocked | Rate |
|---|---|---|---|---|---|
| `support-bot` | `refund_payment` | up to $100 | up to $500 | above $500 | 30 a minute |
| `billing-bot` | `apply_account_credit` | up to $50 | up to $250 | above $250 | 10 a minute |

Each agent may only use its own tool. `close_account` exists on the payments
server but no policy grants it, so it is always blocked.

## Before a demo (once per laptop)

From the repo root:

```bash
cp .env.example .env
cp dashboard/.env.example dashboard/.env.local   # set DASHBOARD_SESSION_SECRET
npm install
(cd sdk && npm install && npm run build)
(cd gateway && npm install && npm run build)
(cd dashboard && npm install)
(cd demo && npm install)
```

## Start the stack (10 minutes before)

Docker must be running. Use three terminals, all from the repo root.

```bash
docker compose up -d postgres redis
npm run db:migrate:dev
npm run start:dev                    # API on http://localhost:8200
```

```bash
cd dashboard && npm run dev          # http://localhost:3210
```

```bash
cd demo && npm run demo
```

`npm run demo` creates a fresh demo tenant, prints its admin key once, and
waits. Open http://localhost:3210, sign in with your name and that key, and
put the dashboard on the shared screen. Keep the terminal visible too if you
can: it shows what the agents see.

## The script

**1. Set the scene (Overview, before pressing Enter).**
"This is a support team running two AI agents. One issues refunds, one gives
account credits. Today their only limit is their prompt. Riskbound sits between
the agent and its tools. The agent's code does not change."
Open **Policies** and show v1: plain rules, refunds up to $100 go through, up
to $500 a person decides, above that never.

**2. Start the agents.** Press Enter in the terminal and go back to
**Overview**. It refreshes every 10 seconds. The opening minute is always the
same: two small refunds go through, one between $100 and $500 waits for you,
one over $500 is blocked by `refund-hard-cap`, and billing-bot tries
`close_account`.
"Small things just happen. The agent is not slowed down: the check adds a few
milliseconds."

**3. The block.** Open **Decisions**, filter by `block`. Point at the reason
on each row: `refund-hard-cap`, `credit-hard-cap`, `no_matching_policy`.
"The tool was never called. The agent got a clear refusal it can explain to
the customer."

**4. Approve one live.** Open **Approvals** (or use the card on Overview).
Read one out: agent, amount, order, the reason the agent gave. Add a note and
click **Approve**. Within two seconds the terminal prints `APPROVED  Refunded
...`. "The agent waited. A person decided. Both facts are in the log, with
your name." Reject another one to show the other path.

**5. The runaway agent.** About 75 seconds in, the terminal says billing-bot
"gets stuck in a retry loop" and sends 11 credits at once. Its limit is 10 a
minute, so the extra ones come back `rate_limited`, and it stays limited until
the minute is over. "This is the bug that costs real money at 3am. It is
capped, and you can see it happened."

**6. The kill switch.** On **Agents**, pause `billing-bot`: its next calls
come back `agent_paused`. Resume it. Or press **Stop all agents** on
Overview: everything is blocked with `kill_switch` until you release it.
Pausing is safe to undo. **Kill** is not: a killed agent stays killed.

**7. The evidence.** Overview shows the evidence chain as **Intact**. "Every
decision, approval and stop is an append-only, hash-chained event. Change one
row and the chain breaks."

After four minutes the agents stop sending new work. Anything still waiting
for approval stays open: the terminal keeps waiting, so you can still approve
live and see the refund go through. Press Ctrl-C to end. Approvals left open
expire after 15 minutes.

## Reset

Run `npm run demo` again. Every run makes a new tenant with a new admin key,
so sign out and sign in with the new key. Old demo tenants stay in the
database, untouched. To wipe everything:

```bash
docker compose down -v
docker compose up -d postgres redis
npm run db:migrate:dev
```

## Settings

| Variable | Default | What it does |
|---|---|---|
| `DEMO_MINUTES` | `4` | How long the agents send new work |
| `DEMO_SEED` | `7` | Changes the mix after the fixed opening |
| `DEMO_BURST_AT` | `75` | Seconds before the rate-limit burst |
| `DEMO_MAX_PENDING` | `4` | Most approvals open at once |
| `DEMO_NO_WAIT` | unset | `1` starts without waiting for Enter |
| `RISKBOUND_GATEWAY_KEY` | unset | Reuse an existing demo tenant instead of seeding a new one. The gateway key the seed printed |
| `RISKBOUND_URL` | `http://localhost:8200` | The API |
| `DASHBOARD_URL` | `http://localhost:3210` | Printed for the presenter |

The tenant, agents and policy come from `../scripts/seed-demo.ts`
(`npm run db:seed:demo` in the repo root). The limits in `src/scenario.ts`
mirror it; change both together.

## Pacing

The demo sends one decision request at a time, so the dashboard changes at
an even, readable pace. It used to also hide a backend deadlock between
decisions for the same tenant written at the same instant. That was fixed on
2026-12-01 and is covered by `test/concurrency.pg.spec.ts`, so the queue is
now only about pacing.

## Check it

```bash
npm run lint && npm run format:check && npm run typecheck && npm test
```
