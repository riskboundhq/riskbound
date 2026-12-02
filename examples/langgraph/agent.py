"""A support agent built as a LangGraph graph. Its refund tool asks Riskbound
first.

Scripted mode needs no model key. A fake chat model from langchain-core
returns the tool calls a model would make, and everything else is real: the
graph, the ToolNode, the Riskbound check and the fake payments API.

    RISKBOUND_API_KEY=rb_agent_... .venv/bin/python agent.py --scripted
    OPENAI_API_KEY=sk-... RISKBOUND_API_KEY=rb_agent_... .venv/bin/python agent.py "Refund ord_1001"
"""

from __future__ import annotations

import os
import sys
from typing import Any

from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, SystemMessage
from langchain_core.tools import tool
from langgraph.graph import END, START, MessagesState, StateGraph
from langgraph.prebuilt import ToolNode, tools_condition
from payments import FakePayments, money
from riskbound import Riskbound, RiskboundBlockedError

api_key = os.environ.get("RISKBOUND_API_KEY")
if not api_key:
    raise SystemExit("Set RISKBOUND_API_KEY to an agent key")

rb = Riskbound(
    api_key=api_key,
    base_url=os.environ.get("RISKBOUND_URL", "http://localhost:8200"),
    approval_poll_interval=1.0,
    approval_timeout=300.0,
)
payments = FakePayments()

# The agent's name must match an agent registered in Riskbound.
guarded_refund = rb.guard("refund", agent="support-bot")


@tool
def refund_order(order_id: str, amount_minor: int) -> str:
    """Refund a customer's order. amount_minor is in cents: 4000 is $40.00."""
    label = f"{money(amount_minor)} on {order_id}"
    try:
        result = guarded_refund(
            {"order_id": order_id, "amount_minor": amount_minor, "currency": "USD"},
            lambda: payments.refund(order_id, amount_minor, "USD"),
        )
    except RiskboundBlockedError as err:
        # Tell the model, so it can tell the customer. The refund did not run.
        return f"Riskbound blocked this refund ({', '.join(err.reasons)}). Nothing was refunded."
    return f"Refunded {label} ({result.outcome}), refund id {result.value.id}."


INSTRUCTIONS = (
    "You are a support agent. Refund orders when the customer asks. "
    "Amounts are in cents. Report what happened to each refund."
)


def scripted_model() -> FakeMessagesListChatModel:
    """Stands in for the LLM: the tool calls a model would make, then a reply."""
    calls: list[dict[str, Any]] = [
        {
            "name": "refund_order",
            "args": {"order_id": "ord_1001", "amount_minor": 4000},
            "id": "c1",
        },
        {
            "name": "refund_order",
            "args": {"order_id": "ord_1002", "amount_minor": 90000},
            "id": "c2",
        },
    ]
    if os.environ.get("ASK_FOR_APPROVAL") == "1":
        print("$480 on ord_1003 waits for a person. Approve it in the dashboard,")
        print("or with the admin key: see examples/README.md.")
        calls.append(
            {
                "name": "refund_order",
                "args": {"order_id": "ord_1003", "amount_minor": 48000},
                "id": "c3",
            }
        )
    return FakeMessagesListChatModel(
        responses=[
            AIMessage(content="", tool_calls=calls),
            AIMessage(content="I have tried each refund. The results are above."),
        ]
    )


def real_model() -> Any:
    if not os.environ.get("OPENAI_API_KEY"):
        raise SystemExit("Set OPENAI_API_KEY, or run with --scripted")
    from langchain_openai import ChatOpenAI  # pip install -r requirements-model.txt

    return ChatOpenAI(model=os.environ.get("OPENAI_MODEL", "gpt-5.6-luna")).bind_tools(
        [refund_order]
    )


def build_graph(model: Any) -> Any:
    def call_model(state: MessagesState) -> dict[str, Any]:
        return {"messages": [model.invoke([SystemMessage(INSTRUCTIONS), *state["messages"]])]}

    graph = StateGraph(MessagesState)
    graph.add_node("agent", call_model)
    graph.add_node("tools", ToolNode([refund_order]))
    graph.add_edge(START, "agent")
    graph.add_conditional_edges("agent", tools_condition)
    graph.add_edge("tools", "agent")
    graph.add_edge("agent", END)
    return graph.compile()


def main() -> None:
    scripted = "--scripted" in sys.argv
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    prompt = args[0] if args else "Please refund ord_1001 ($40) and ord_1002 ($900)."
    app = build_graph(scripted_model() if scripted else real_model())

    print(f"Customer: {prompt}")
    state = app.invoke({"messages": [("user", prompt)]})
    for message in state["messages"]:
        if message.type == "tool":
            print(f"  [tool] {message.content}")
    print(f"Agent: {state['messages'][-1].content}")
    print(f"Refunds issued: {len(payments.refunds)}")


if __name__ == "__main__":
    main()
