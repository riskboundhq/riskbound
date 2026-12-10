from __future__ import annotations

import asyncio
from typing import Any

import pytest

from riskbound import (
    AsyncRiskbound,
    GuardResult,
    PassportRef,
    RiskboundApprovalTimeoutError,
    RiskboundBlockedError,
    RiskboundUnavailableError,
)

from .fake_server import FakeRiskbound, Server, decision

PARAMS = {"amount_minor": 4800, "currency": "USD"}


def client(server: Server, **options: Any) -> AsyncRiskbound:
    async def no_sleep(seconds: float) -> None:
        await asyncio.sleep(0)

    return AsyncRiskbound(api_key="rb_agent_test", base_url=server.url, sleep=no_sleep, **options)


def test_async_allow_runs_an_async_action(server: Server, fake: FakeRiskbound) -> None:
    async def refund() -> str:
        await asyncio.sleep(0)
        return "refunded"

    result = asyncio.run(client(server).guard("refund", agent="support-bot")(PARAMS, refund))
    assert result == GuardResult(True, "allow", "dec_1", "refunded")
    assert fake.of("POST", "/result")[0].body == {"status": "executed"}
    assert fake.of("POST", "/v1/decisions")[0].body["via"] == "sdk"


def test_async_accepts_a_plain_function(server: Server) -> None:
    result = asyncio.run(
        client(server).guard("refund", agent="support-bot")(PARAMS, lambda: "sync value")
    )
    assert result.value == "sync value"


def test_async_waits_for_approval_and_times_out(server: Server, fake: FakeRiskbound) -> None:
    fake.decide = lambda body: (200, decision("ask_human"))
    fake.polls = [(200, decision("ask_human"))]
    now = [0.0]

    async def tick(seconds: float) -> None:
        now[0] += seconds

    rb = AsyncRiskbound(
        api_key="k",
        base_url=server.url,
        sleep=tick,
        clock=lambda: now[0],
        approval_timeout=3.0,
        approval_poll_interval=1.0,
    )
    with pytest.raises(RiskboundApprovalTimeoutError):
        asyncio.run(rb.guard("refund", agent="support-bot")(PARAMS, lambda: "x"))


def test_async_block_and_dry_run(server: Server, fake: FakeRiskbound) -> None:
    fake.decide = lambda body: (200, decision("block", reasons=["refund-hard-cap"]))
    with pytest.raises(RiskboundBlockedError):
        asyncio.run(client(server).guard("refund", agent="support-bot")(PARAMS, lambda: "x"))

    fake.decide = lambda body: (200, decision("dry_run"))

    async def preview() -> str:
        return "would refund"

    result = asyncio.run(
        client(server).guard("refund", agent="support-bot")(PARAMS, lambda: "x", dry_run=preview)
    )
    assert result == GuardResult(False, "dry_run", "dec_1", "would refund")


def test_async_fails_closed_and_reports_failures(server: Server, fake: FakeRiskbound) -> None:
    fake.decide = lambda body: (502, {})
    with pytest.raises(RiskboundUnavailableError):
        asyncio.run(client(server).guard("refund", agent="support-bot")(PARAMS, lambda: "x"))

    fake.decide = lambda body: (200, decision("allow"))

    async def broken() -> str:
        raise RuntimeError("ledger down")

    with pytest.raises(RuntimeError, match="ledger down"):
        asyncio.run(client(server).guard("refund", agent="support-bot")(PARAMS, broken))
    assert fake.of("POST", "/result")[-1].body == {"status": "failed", "detail": "ledger down"}


def test_async_background_reports_finish_on_drain(server: Server, fake: FakeRiskbound) -> None:
    async def main() -> None:
        rb = client(server, report_result="background")
        await rb.guard("refund", agent="support-bot")(PARAMS, lambda: "x")
        await rb.drain()

    asyncio.run(main())
    assert fake.of("POST", "/result")[0].body == {"status": "executed"}


def test_async_check_result(server: Server, fake: FakeRiskbound) -> None:
    answer = asyncio.run(
        client(server).check_result(agent="support-bot", tool="search", text={"page": "x"})
    )
    assert answer["outcome"] == "deliver"
    [ask] = fake.of("POST", "/v1/results/check")
    assert ask.body == {"agent": "support-bot", "tool": "search", "text": {"page": "x"}}


def test_async_report_tools(server: Server, fake: FakeRiskbound) -> None:
    answer = asyncio.run(
        client(server).report_tools(
            agent="support-bot", server="payments", tools=[{"name": "refund", "hash": "a" * 64}]
        )
    )
    assert answer["approvedOnly"] is True


def test_async_passport_and_check_passport(server: Server, fake: FakeRiskbound) -> None:
    async def both() -> tuple[str, bool]:
        rb = client(server)
        issued = await rb.passport(agent="support-bot", audience="https://tools.example/mcp")
        answer = await rb.check_passport(
            passport=issued["passport"], audience="https://tools.example/mcp"
        )
        return issued["passport"], answer["admitted"]

    assert asyncio.run(both()) == ("rbp1.abc", False)
    [ask] = fake.of("POST", "/v1/passports")
    assert ask.body == {"agent": "support-bot", "audience": "https://tools.example/mcp"}


def test_an_async_guard_sends_the_passport_an_action_came_on(
    server: Server, fake: FakeRiskbound
) -> None:
    ref: PassportRef = {"token": "rbp1.abc", "audience": "https://tools.example/mcp"}

    async def act() -> None:
        guarded = client(server).guard("refund", agent="visitors", passport=ref)
        await guarded({"amount_minor": 100}, lambda: "done")

    asyncio.run(act())
    [ask] = fake.of("POST", "/v1/decisions")
    assert ask.body["passport"] == ref
