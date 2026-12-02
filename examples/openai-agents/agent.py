"""A support agent built with the OpenAI Agents SDK. Its refund tool asks
Riskbound first.

Scripted mode needs no model key. A scripted model from the Agents SDK
(agents.testing.ScriptedModel) asks for the tool calls, and everything else
is real: the Runner, the tool, the Riskbound check and the fake payments API.

    RISKBOUND_API_KEY=rb_agent_... .venv/bin/python agent.py --scripted
    OPENAI_API_KEY=sk-... RISKBOUND_API_KEY=rb_agent_... .venv/bin/python agent.py "Refund ord_1001"
"""

from __future__ import annotations

import asyncio
import os
import sys

from agents import Agent, Runner, function_tool, set_tracing_disabled
from agents.testing import ModelCall, ModelStep, ScriptedModel, assistant_message, function_call
from payments import FakePayments, money
from riskbound import AsyncRiskbound, RiskboundBlockedError

api_key = os.environ.get("RISKBOUND_API_KEY")
if not api_key:
    raise SystemExit("Set RISKBOUND_API_KEY to an agent key")

rb = AsyncRiskbound(
    api_key=api_key,
    base_url=os.environ.get("RISKBOUND_URL", "http://localhost:8200"),
    approval_poll_interval=1.0,
    approval_timeout=300.0,
)
payments = FakePayments()

# The agent's name must match an agent registered in Riskbound.
guarded_refund = rb.guard("refund", agent="support-bot")


@function_tool
async def refund_order(order_id: str, amount_minor: int) -> str:
    """Refund a customer's order.

    Args:
        order_id: The order to refund, such as ord_1001.
        amount_minor: The amount in cents. 4000 is $40.00.
    """
    label = f"{money(amount_minor)} on {order_id}"
    try:
        result = await guarded_refund(
            {"order_id": order_id, "amount_minor": amount_minor, "currency": "USD"},
            lambda: payments.refund(order_id, amount_minor, "USD"),
        )
    except RiskboundBlockedError as err:
        # Tell the model, so it can tell the customer. The refund did not run.
        print(f"  [riskbound] {label}: blocked ({', '.join(err.reasons)})")
        return f"Riskbound blocked this refund ({', '.join(err.reasons)}). Nothing was refunded."
    print(f"  [riskbound] {label}: {result.outcome}")
    return f"Refunded {label}, refund id {result.value.id}."


INSTRUCTIONS = (
    "You are a support agent. Refund orders when the customer asks. "
    "Amounts are in cents. Report what happened to each refund."
)
DEFAULT_PROMPT = "Please refund ord_1001 ($40) and ord_1002 ($900)."


def scripted_model() -> ScriptedModel:
    """Stands in for the LLM: the tool calls a model would make, then a summary."""
    calls = [
        function_call("refund_order", {"order_id": "ord_1001", "amount_minor": 4000}, call_id="c1"),
        function_call(
            "refund_order", {"order_id": "ord_1002", "amount_minor": 90000}, call_id="c2"
        ),
    ]
    if os.environ.get("ASK_FOR_APPROVAL") == "1":
        print("$480 on ord_1003 waits for a person. Approve it in the dashboard,")
        print("or with the admin key: see examples/README.md.")
        calls.append(
            function_call(
                "refund_order", {"order_id": "ord_1003", "amount_minor": 48000}, call_id="c3"
            )
        )

    def summarize(call: ModelCall) -> ModelStep:
        outputs = [
            str(item["output"])
            for item in call.input
            if isinstance(item, dict) and item.get("type") == "function_call_output"
        ]
        return ModelStep(output=[assistant_message(" ".join(outputs))])

    return ScriptedModel([calls, ModelStep.respond(summarize)])


async def main() -> None:
    scripted = "--scripted" in sys.argv
    if scripted:
        set_tracing_disabled(True)  # Traces go to OpenAI, which needs a key.
        agent = Agent(
            name="support-bot",
            instructions=INSTRUCTIONS,
            tools=[refund_order],
            model=scripted_model(),
        )
        prompt = DEFAULT_PROMPT
    else:
        if not os.environ.get("OPENAI_API_KEY"):
            raise SystemExit("Set OPENAI_API_KEY, or run with --scripted")
        agent = Agent(name="support-bot", instructions=INSTRUCTIONS, tools=[refund_order])
        args = [a for a in sys.argv[1:] if not a.startswith("--")]
        prompt = args[0] if args else DEFAULT_PROMPT

    print(f"Customer: {prompt}")
    result = await Runner.run(agent, prompt)
    print(f"Agent: {result.final_output}")
    print(f"Refunds issued: {len(payments.refunds)}")


if __name__ == "__main__":
    asyncio.run(main())
