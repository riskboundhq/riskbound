# Riskbound SDK (Python)

The Python SDK. It asks Riskbound before an AI agent acts, then carries out
the answer. It matches the TypeScript SDK in `../sdk` in behaviour and on the
wire. It has no runtime dependencies and needs Python 3.10 or later.

```sh
pip install riskbound
```

```python
import os
from riskbound import Riskbound, RiskboundBlockedError

rb = Riskbound(api_key=os.environ["RISKBOUND_API_KEY"], base_url="http://localhost:8200")
refund = rb.guard("refund", agent="support-bot")

try:
    result = refund(
        {"order_id": "ord_2291", "amount_minor": 48000, "currency": "USD"},
        lambda: payments.refund("ord_2291", 48000),
    )
    # result.outcome is "allow" or "ask_human"; result.value is what the action returned.
except RiskboundBlockedError as err:
    # err.reasons says why: a policy id, "spend_cap", "kill_switch", ...
    ...
```

For asyncio code, use `AsyncRiskbound`. Actions may be `async` or plain
functions. HTTP runs in a worker thread, so the event loop is not blocked.

```python
from riskbound import AsyncRiskbound

rb = AsyncRiskbound(api_key=..., base_url=...)
refund = rb.guard("refund", agent="support-bot")
result = await refund({"amount_minor": 48000, "currency": "USD"}, do_refund_async)
```

## What happens for each outcome

| Outcome     | What the SDK does                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allow`     | Runs the action and reports the result                                                                                                                                                                        |
| `ask_human` | Waits for a person, polling every `approval_poll_interval` seconds. Runs on approval; raises `RiskboundBlockedError` on rejection or expiry, `RiskboundApprovalTimeoutError` after `approval_timeout` seconds |
| `dry_run`   | Runs the `dry_run=` handler you passed, never the real action. Without a handler, policy never offers a dry run, and if it does anyway the call is blocked                                                    |
| `block`     | Raises `RiskboundBlockedError`. The action does not run                                                                                                                                                       |

## When Riskbound cannot be reached

By default the guard fails closed: it raises `RiskboundUnavailableError` and
the action does not run. That covers no connection, a timeout (`timeout=`,
3 seconds by default) and any 5xx answer. Pass `fail_mode="open"` to a guard
to run the action unchecked instead; the result says `outcome="fail_open"`
and the error goes to `on_error`. Fail-open never applies to a rejected
request (4xx, `RiskboundRequestError`), and never once a person has been asked.

## Saying what a tool exposes

Tell Riskbound what a tool reaches outside your organisation, so a policy
can treat it by who will see it and not only by its size:

```python
reply = riskbound.guard("send_reply", agent="support-bot", exposes=["customer"])
```

The four kinds are `customer` (a customer reads it), `public` (anyone can see
it), `money` (it moves or commits money) and `data` (it sends data out). A
policy reads them as `context.exposure`, for example
`when { context.exposure.outward }`. Left out, Riskbound reads the kinds from
the tool's name, which is a guess. An empty list says the tool exposes
nothing. The `tool` decorator takes the same argument.

## Reporting the result

After the action runs, the SDK tells Riskbound whether it worked. A raised
exception is reported as failed, with its message, and raised again
unchanged. By default the guard waits for the report. Pass
`report_result="background"` to send it after: on a daemon thread for
`Riskbound`, as a task for `AsyncRiskbound` (call `await rb.drain()` before the
program exits). A failed report goes to `on_error` and never changes the
result.

## Traces

A run records the steps that led to an action, so a reviewer can see why
the agent tried it.

```python
with rb.run(agent="support-bot", name="ticket-8812") as run:
    with run.step("retrieval", "kb_search") as s:
        found = search(question)
        s.set(doc_count=len(found))
        s.io(query=question)

    refund = run.guard("refund")
    refund({"amount_minor": 4000, "currency": "USD"}, do_refund)

digest = run.end().digest
```

Leaving the block ends the run: `"ok"`, or `"error"` if the block raised.
You can also call `run.end(status="ok")` yourself. It returns the SHA-256
Riskbound sealed the run with, as `.digest`, or `None` if the run could not
be closed. Calling it again gives the same answer. A step may hold steps of
its own: `with s.step("model", "rerank"):`. A step whose block raises is
recorded as an error, and the exception is raised again unchanged.

With `AsyncRiskbound`, write `async with rb.run(...) as run:`,
`async with run.step(...) as s:` and `await run.end()`.

- **Text never leaves your process, unless you ask.** `s.io` hashes each
  text here and sends only its name, length and SHA-256.
- **Steps never change what a guard does.** Each `run.guard` call is
  recorded as a tool step. Steps are sent in the background: on a daemon
  thread for `Riskbound`, as a task for `AsyncRiskbound`. If they cannot be
  sent, `on_error` is called and nothing else changes.
- **`run.guard` tells Riskbound which run the action is in.** So the
  agent's budget for one run applies, and a person can stop this run
  without stopping the agent. A guard in a run over its budget is blocked
  with `run_action_cap`, `run_spend_cap` or `run_time_cap`, and one in a
  stopped run with `run_stopped`. Begin a new run to go on.
- **A decision can join a run that another client records.** Pass
  `trace=TraceLink(run.id, step.id)` to an ordinary guard call. The decision
  is tied to that step and no new step is recorded. `run.guard` does this
  for you, and its own link wins.
- **End the run before the program exits.** `end()` waits until the last
  steps are sent, and so does leaving the block. `run.flush()` sends what
  is waiting without closing the run.
- `name` is stored as written. Do not put customer data in it.

To send the texts as well, start the run with `content`:
`rb.run(agent="support-bot", content="screen")`.

- `"none"`, the default: texts are hashed here and never sent.
- `"screen"`: each text is sent, read for secrets, personal data and
  injected wording, and dropped.
- `"store"`: each text is also kept for a reviewer to read, but only if
  your organisation has turned storing on. Otherwise it is screened and
  dropped.

A text with a secret in it is never kept, and stored text expires. A text
longer than 16,000 characters is cut short when sent. Its length and hash
are always those of the whole text.

See `../docs/adr/0029-traces.md`.

## In an agent framework

Agent frameworks make a tool from a function. `client.tool(...)` is a
decorator for that function, to put under the framework's own. The function
keeps its name, docstring and signature, which is what a framework reads to
describe the tool to a model.

With the OpenAI Agents SDK:

```python
from agents import function_tool
from riskbound import AsyncRiskbound

rb = AsyncRiskbound(api_key=os.environ["RISKBOUND_API_KEY"])


@function_tool
@rb.tool(
    "refund",
    agent="support-bot",
    # What the policy reads. Left out, the arguments are sent as they are.
    params=lambda order_id, amount_minor: {
        "order_id": order_id,
        "amount_minor": amount_minor,
        "currency": "USD",
    },
)
async def refund_order(order_id: str, amount_minor: int) -> str:
    """Refund a customer's order.

    Args:
        order_id: The order to refund.
        amount_minor: The amount in cents.
    """
    refund = await payments.refund(order_id, amount_minor)
    return f"Refunded, refund id {refund.id}."
```

With LangChain or LangGraph it is the same, under `@tool` from
`langchain_core.tools`, and with `Riskbound` for a plain function.
`AsyncRiskbound.tool` takes an async or a plain function and gives an async
one. `Riskbound.tool` takes a plain function.

When the action may not run, the tool does not raise into the agent loop. It
answers with a sentence for the model, such as `Riskbound did not let this
action run (refund-hard-cap). Nothing was done.`, so the model can tell the
person. Pass `on_refused=lambda error, args: ...` to answer with something
else. A request Riskbound rejects, such as a bad key, is still raised: that
is a bug to fix, not an answer.

`tool` is `guard` with the framework's shape around it. It decides nothing
itself. It has no dry run: use `guard` for a tool that has one. It was run
under `@function_tool` of the OpenAI Agents SDK 0.26 and `@tool` of
LangChain Core 1.8. Other frameworks that read a function's signature should
work the same way and were not tried.

## Passports

A passport is a short signed statement from Riskbound about an agent, to
show another organisation on the same Riskbound server before it lets the
agent use its tools.

```python
issued = rb.passport(agent="support-bot", audience="https://tools.partner.example/mcp")
# Send issued["passport"] as the Bearer token to the other side's gateway.
```

It lasts 15 minutes unless you pass `minutes`, 60 at most, and works only
at the place it was made for.

The side that is shown one asks Riskbound whether it is admitted. The
gateway does this for you. Without it:

```python
answer = rb.check_passport(passport=token, audience=audience)
if not answer["admitted"]:
    raise PermissionError(answer["reason"])

refund = rb.guard("refund", agent="visitors", passport={"token": token, "audience": audience})
```

The passport gets the agent in. Your policy still decides each action, and
reads the passport as `context.passport`.

## Other options

- `idempotency_key=` on a call: send the same key again to get the same
  answer instead of a new decision.
- `screen=` on a call: extra text for Riskbound to read with the action,
  such as `screen={"output": draft}` for a model's output before it is
  sent. Riskbound looks for secrets, personal data and injected wording and
  tells the policy what it found. The text is never stored
  (`../docs/adr/0027-content-screening.md`). The `screening` template in
  `../policies/` holds the rules to start from.
- `check_result(agent=, tool=, text=)` on the client: asks whether what a
  tool sent back may reach the agent, before you hand it to the model. On
  `"withhold"`, do not. Your rules for `Action::"receive"` decide
  (`../docs/adr/0037-screening-what-tools-return.md`).
- Requests carry `via: "sdk"`, which the risk score uses
  (`../docs/adr/0010-risk-score.md`).
- `transport=`, `sleep=` and `clock=` are for tests.

## Amounts

Send amounts as whole numbers in minor units (`amount_minor: 48000` for
$480.00). Floats are rejected by the backend.

## Develop

```bash
uv venv .venv && uv pip install -e '.[dev]'
.venv/bin/ruff check . && .venv/bin/ruff format --check . && .venv/bin/mypy && .venv/bin/pytest
```

Tests run the SDK against a stand-in Riskbound API on a real local HTTP
server (`tests/fake_server.py`), so the real transport is used.
