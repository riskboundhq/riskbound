"""A support agent that refunds orders, with Riskbound guard() around the refund.

The refund policy decides: up to $100 runs, up to $500 waits for a person,
more is blocked (policies/refunds).

    RISKBOUND_API_KEY=rb_agent_... .venv/bin/python agent.py
    ASK_FOR_APPROVAL=1 RISKBOUND_API_KEY=rb_agent_... .venv/bin/python agent.py
"""

from __future__ import annotations

import os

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


def refund_order(order_id: str, amount_minor: int) -> None:
    """What the agent calls. It never reaches the payments API without a yes."""
    label = f"{money(amount_minor)} on {order_id}"
    try:
        result = guarded_refund(
            {"order_id": order_id, "amount_minor": amount_minor, "currency": "USD"},
            lambda: payments.refund(order_id, amount_minor, "USD"),
        )
        print(f"{label}: {result.outcome}, refund {result.value.id}")
    except RiskboundBlockedError as err:
        print(f"{label}: blocked ({', '.join(err.reasons)})")


refund_order("ord_1001", 4_000)  # $40: allow
refund_order("ord_1002", 90_000)  # $900: block

if os.environ.get("ASK_FOR_APPROVAL") == "1":
    print("$480 on ord_1003 waits for a person. Approve it in the dashboard,")
    print("or with the admin key: see examples/README.md.")
    refund_order("ord_1003", 48_000)  # $480: ask_human

print(f"Refunds issued: {len(payments.refunds)}")
