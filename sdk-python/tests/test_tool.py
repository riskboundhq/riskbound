from __future__ import annotations

import asyncio
import inspect
from typing import Any

import pytest

from riskbound import (
    AsyncRiskbound,
    Riskbound,
    RiskboundBlockedError,
    RiskboundError,
    RiskboundRequestError,
    refusal_message,
)

from .fake_server import FakeRiskbound, Server, decision

# `client.tool(...)`: a decorator that makes the function of an agent
# framework's tool ask Riskbound first.


def client(server: Server, **options: Any) -> Riskbound:
    return Riskbound(api_key="rb_agent_test", base_url=server.url, sleep=lambda s: None, **options)


def async_client(server: Server) -> AsyncRiskbound:
    async def no_sleep(seconds: float) -> None:
        await asyncio.sleep(0)

    return AsyncRiskbound(api_key="rb_agent_test", base_url=server.url, sleep=no_sleep)


def test_asks_with_the_arguments_by_name_and_returns_the_answer(
    server: Server, fake: FakeRiskbound
) -> None:
    ran: list[tuple[str, int, str]] = []

    @client(server).tool("refund", agent="support-bot")
    def refund_order(order_id: str, amount_minor: int, currency: str = "USD") -> str:
        ran.append((order_id, amount_minor, currency))
        return f"refunded {order_id}"

    # Positional and keyword arguments, and a default, all arrive by name.
    assert refund_order("ord_1", amount_minor=4000) == "refunded ord_1"
    assert ran == [("ord_1", 4000, "USD")]
    body = fake.of("POST", "/v1/decisions")[0].body
    assert body["agent"] == "support-bot"
    assert body["tool"] == "refund"
    assert body["params"] == {"order_id": "ord_1", "amount_minor": 4000, "currency": "USD"}


def test_keeps_what_a_framework_reads_to_describe_the_tool(server: Server) -> None:
    @client(server).tool("refund", agent="support-bot")
    def refund_order(order_id: str, amount_minor: int) -> str:
        """Refund a customer's order.

        Args:
            order_id: The order to refund.
            amount_minor: The amount in cents.
        """
        return "ok"

    assert refund_order.__name__ == "refund_order"
    assert "Refund a customer's order." in (refund_order.__doc__ or "")
    assert list(inspect.signature(refund_order).parameters) == ["order_id", "amount_minor"]
    assert refund_order.__annotations__["amount_minor"] in (int, "int")


def test_params_names_what_the_policy_reads(server: Server, fake: FakeRiskbound) -> None:
    @client(server).tool(
        "refund",
        agent="support-bot",
        params=lambda order, cents: {"order_id": order, "amount_minor": cents, "currency": "USD"},
    )
    def refund(order: str, cents: int) -> int:
        return cents

    assert refund("ord_2", 900) == 900
    assert fake.of("POST", "/v1/decisions")[0].body["params"] == {
        "order_id": "ord_2",
        "amount_minor": 900,
        "currency": "USD",
    }


def test_a_blocked_action_does_not_run_and_the_tool_answers_in_words(
    server: Server, fake: FakeRiskbound
) -> None:
    fake.decide = lambda body: (200, decision("block", reasons=["refund-hard-cap"]))
    ran = []

    @client(server).tool("refund", agent="support-bot")
    def refund(order_id: str, amount_minor: int) -> str:
        ran.append(order_id)
        return "done"

    assert refund("ord_3", 90000) == (
        "Riskbound did not let this action run (refund-hard-cap). Nothing was done."
    )
    assert ran == []


def test_on_refused_gets_the_error_and_the_arguments(server: Server, fake: FakeRiskbound) -> None:
    fake.decide = lambda body: (200, decision("block", reasons=["kill_switch"]))

    def refused(error: RiskboundError, args: Any) -> dict[str, Any]:
        assert isinstance(error, RiskboundBlockedError)
        return {"ok": False, "order": args["order_id"], "why": error.reasons}

    @client(server).tool("refund", agent="support-bot", on_refused=refused)
    def refund(order_id: str) -> dict[str, Any]:
        return {"ok": True}

    assert refund("ord_4") == {"ok": False, "order": "ord_4", "why": ["kill_switch"]}


def test_unreachable_does_not_run_and_says_so(server: Server, fake: FakeRiskbound) -> None:
    fake.decide = lambda body: (503, {"message": "down"})
    ran = []

    @client(server).tool("refund", agent="support-bot")
    def refund(order_id: str) -> str:
        ran.append(order_id)
        return "done"

    assert refund("ord_5") == (
        "Riskbound could not be reached, so this action was not run. Nothing was done."
    )
    assert ran == []


def test_a_rejected_request_is_raised_and_the_tools_own_error_passes(
    server: Server, fake: FakeRiskbound
) -> None:
    rb = client(server)

    @rb.tool("refund", agent="support-bot")
    def broken(order_id: str) -> str:
        raise ValueError("payments API is down")

    with pytest.raises(ValueError, match="payments API is down"):
        broken("ord_6")

    fake.decide = lambda body: (401, {"message": "bad key"})

    @rb.tool("refund", agent="support-bot")
    def refund(order_id: str) -> str:
        return "done"

    with pytest.raises(RiskboundRequestError):
        refund("ord_7")


def test_the_sync_client_refuses_an_async_tool(server: Server) -> None:
    with pytest.raises(TypeError, match="AsyncRiskbound.tool"):

        @client(server).tool("refund", agent="support-bot")
        async def refund(order_id: str) -> str:
            return "done"


def test_async_wraps_an_async_tool_and_a_plain_one(server: Server, fake: FakeRiskbound) -> None:
    rb = async_client(server)

    @rb.tool("refund", agent="support-bot")
    async def refund_order(order_id: str, amount_minor: int) -> str:
        await asyncio.sleep(0)
        return f"refunded {order_id}"

    @rb.tool("lookup", agent="support-bot")
    def lookup(order_id: str) -> str:
        return f"found {order_id}"

    assert inspect.iscoroutinefunction(refund_order)
    assert list(inspect.signature(refund_order).parameters) == ["order_id", "amount_minor"]
    assert asyncio.run(refund_order("ord_8", 4000)) == "refunded ord_8"
    assert asyncio.run(lookup(order_id="ord_9")) == "found ord_9"
    asked = fake.of("POST", "/v1/decisions")
    assert [a.body["tool"] for a in asked] == ["refund", "lookup"]
    assert asked[0].body["params"] == {"order_id": "ord_8", "amount_minor": 4000}


def test_async_blocked_answers_in_words_and_awaits_on_refused(
    server: Server, fake: FakeRiskbound
) -> None:
    fake.decide = lambda body: (200, decision("block", reasons=["refund-hard-cap"]))
    rb = async_client(server)
    ran = []

    @rb.tool("refund", agent="support-bot")
    async def refund(order_id: str) -> str:
        ran.append(order_id)
        return "done"

    async def refused(error: RiskboundError, args: Any) -> str:
        return f"no: {args['order_id']}"

    @rb.tool("refund", agent="support-bot", on_refused=refused)
    async def refund_custom(order_id: str) -> str:
        return "done"

    assert asyncio.run(refund("ord_10")).startswith("Riskbound did not let this action run")
    assert asyncio.run(refund_custom("ord_11")) == "no: ord_11"
    assert ran == []


def test_one_sentence_for_each_way_an_action_does_not_run() -> None:
    assert "(a, b)" in refusal_message(RiskboundBlockedError(["a", "b"], "dec_1"))
