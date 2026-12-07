from __future__ import annotations

import asyncio
import hashlib
import json
import re
import threading
from datetime import datetime
from typing import Any

import pytest

from riskbound import (
    AsyncRiskbound,
    GuardResult,
    Riskbound,
    RiskboundBlockedError,
    RunEnd,
    TraceLink,
)

from .fake_server import FakeRiskbound, Reply, Server, decision, steps_accepted

# Traces in the SDK: steps are recorded and sent in the background, texts
# are hashed here and sent only when the run asks, and a trace never
# changes what a guard does. The same cases as ../sdk/test/run.spec.ts.

DIGEST = "d" * 64


def client(server: Server, **options: Any) -> Riskbound:
    return Riskbound(api_key="rb_agent_test", base_url=server.url, **options)


def async_client(server: Server, **options: Any) -> AsyncRiskbound:
    return AsyncRiskbound(api_key="rb_agent_test", base_url=server.url, **options)


def step_calls(fake: FakeRiskbound) -> list[Any]:
    return [r.body for r in fake.of("POST", "/v1/runs/steps")]


def steps_sent(fake: FakeRiskbound) -> list[Any]:
    return [step for body in step_calls(fake) for step in body["steps"]]


def when(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


def test_records_steps_with_timing_order_and_nesting_and_closes_with_a_digest(
    server: Server, fake: FakeRiskbound
) -> None:
    run = client(server).run(agent="support-bot", name="ticket-8812")
    with run.step("retrieval", "kb_search") as s:
        s.set(doc_count=2)
        with s.step("model", "rerank") as inner:
            inner.set(model="small")
    assert run.end() == RunEnd(DIGEST)

    [call] = step_calls(fake)
    assert re.fullmatch(
        r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", run.id
    )
    assert call["run"]["id"] == run.id
    assert call["run"]["agent"] == "support-bot"
    assert call["run"]["name"] == "ticket-8812"
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", call["run"]["started_at"])
    assert call["end"] == {"status": "ok"}

    by_name = {step["name"]: step for step in call["steps"]}
    outer, inner_sent = by_name["kb_search"], by_name["rerank"]
    assert outer["kind"] == "retrieval"
    assert outer["status"] == "ok"
    assert outer["parent_id"] is None
    assert outer["attrs"] == {"doc_count": 2}
    assert outer["io"] == []
    assert inner_sent["kind"] == "model"
    assert inner_sent["parent_id"] == outer["id"]
    assert inner_sent["attrs"] == {"model": "small"}
    assert re.fullmatch(r"[0-9a-f]{16}", outer["id"])
    assert outer["seq"] < inner_sent["seq"]
    assert when(outer["ended_at"]) >= when(outer["started_at"])


def test_a_run_without_a_name_sends_null(server: Server, fake: FakeRiskbound) -> None:
    run_id = "7f1c1f0e-5a53-4c0b-9d0a-3d3a1c9b2e11"
    with client(server).run(agent="support-bot", id=run_id) as run:
        pass
    assert run.id == run_id
    [call] = step_calls(fake)
    assert call["run"]["id"] == run_id
    assert call["run"]["name"] is None
    assert call["steps"] == []


def test_hashes_texts_here_and_never_sends_them(server: Server, fake: FakeRiskbound) -> None:
    secret = "the customer wrote: my card is 4242 4242 4242 4242, gr\u00fc\u00dfe"
    with client(server).run(agent="support-bot") as run, run.step("model", "draft_reply") as s:
        s.io(input=secret)

    assert steps_sent(fake)[0]["io"] == [
        {
            "name": "input",
            "chars": len(secret),
            "sha256": hashlib.sha256(secret.encode("utf-8")).hexdigest(),
        }
    ]
    with fake.lock:
        everything = json.dumps([r.body for r in fake.requests])
    assert "4242" not in everything


def test_records_a_step_that_raises_as_an_error_and_still_raises(
    server: Server, fake: FakeRiskbound
) -> None:
    run = client(server).run(agent="support-bot")
    with pytest.raises(TypeError, match="no such order"), run.step("tool", "lookup"):
        raise TypeError("no such order")
    run.end("error")

    [step] = steps_sent(fake)
    assert step["status"] == "error"
    assert step["attrs"] == {"error_type": "TypeError"}
    assert step_calls(fake)[-1]["end"] == {"status": "error"}


def test_a_block_that_raises_ends_the_run_as_an_error(server: Server, fake: FakeRiskbound) -> None:
    with pytest.raises(RuntimeError, match="boom"), client(server).run(agent="support-bot"):
        raise RuntimeError("boom")
    assert step_calls(fake)[-1]["end"] == {"status": "error"}


def test_ties_a_guarded_action_to_the_run_and_records_it_as_a_tool_step(
    server: Server, fake: FakeRiskbound
) -> None:
    with client(server).run(agent="support-bot") as run:
        refund = run.guard("refund")
        result = refund({"amount_minor": 4000}, lambda: "refunded")
    assert result == GuardResult(True, "allow", "dec_1", "refunded")

    [ask] = fake.of("POST", "/v1/decisions")
    [step] = steps_sent(fake)
    assert ask.body["agent"] == "support-bot"
    assert ask.body["run_id"] == run.id
    assert ask.body["step_id"] == step["id"]
    assert step["kind"] == "tool"
    assert step["name"] == "refund"
    assert step["status"] == "ok"
    assert step["attrs"] == {"tool": "refund"}
    assert step["parent_id"] is None
    # The result report is unchanged.
    assert fake.of("POST", "/result")[0].body == {"status": "executed"}


def test_records_a_blocked_action_as_a_failed_step_and_the_action_does_not_run(
    server: Server, fake: FakeRiskbound
) -> None:
    fake.decide = lambda body: (200, decision("block", reasons=["refund-hard-cap"]))
    ran: list[int] = []
    run = client(server).run(agent="support-bot")
    with pytest.raises(RiskboundBlockedError) as blocked:
        run.guard("refund")({"amount_minor": 90000}, lambda: ran.append(1))
    assert blocked.value.reasons == ["refund-hard-cap"]
    assert ran == []
    run.end()

    [step] = steps_sent(fake)
    assert step["status"] == "error"
    assert step["attrs"] == {"tool": "refund", "error_type": "RiskboundBlockedError"}


def test_an_ordinary_guard_sends_no_run(server: Server, fake: FakeRiskbound) -> None:
    client(server).guard("refund", agent="support-bot")({}, lambda: 1)
    [ask] = fake.of("POST", "/v1/decisions")
    assert "run_id" not in ask.body
    assert "step_id" not in ask.body
    assert step_calls(fake) == []


def test_ties_a_decision_to_a_step_recorded_by_another_client(
    server: Server, fake: FakeRiskbound
) -> None:
    run = client(server).run(agent="support-bot")
    with run.step("tool", "refund") as s:
        # A second client, as the gateway makes for each call.
        refund = client(server).guard("refund", agent="support-bot")
        result = refund({}, lambda: 1, trace=TraceLink(run_id=run.id, step_id=s.id))
    run.end()
    assert result == GuardResult(True, "allow", "dec_1", 1)

    [ask] = fake.of("POST", "/v1/decisions")
    [step] = steps_sent(fake)
    assert ask.body["run_id"] == run.id
    assert ask.body["step_id"] == step["id"] == s.id


def test_a_run_guard_keeps_its_own_link_when_given_a_trace(
    server: Server, fake: FakeRiskbound
) -> None:
    with client(server).run(agent="support-bot") as run:
        run.guard("refund")({}, lambda: 1, trace=TraceLink("other-run", "other-step"))

    [ask] = fake.of("POST", "/v1/decisions")
    [step] = steps_sent(fake)
    assert ask.body["run_id"] == run.id
    assert ask.body["step_id"] == step["id"]


def test_a_send_failure_goes_to_on_error_and_changes_nothing_else(
    server: Server, fake: FakeRiskbound
) -> None:
    fake.steps = lambda body: (503, {"message": "down"})
    errors: list[BaseException] = []
    run = client(server, on_error=errors.append).run(agent="support-bot")

    with run.step("model", "draft"):
        value = 42
    result = run.guard("refund")({"amount_minor": 4000}, lambda: "refunded")
    assert value == 42
    assert result == GuardResult(True, "allow", "dec_1", "refunded")

    run.flush()
    assert run.end() == RunEnd(None)
    assert len(errors) == 2


def test_a_rejected_send_and_a_raising_on_error_do_not_raise(
    server: Server, fake: FakeRiskbound
) -> None:
    fake.steps = lambda body: (400, {"message": "bad run"})

    def on_error(err: BaseException) -> None:
        raise RuntimeError("the handler broke")

    with client(server, on_error=on_error).run(agent="support-bot") as run:
        pass
    assert run.end().digest is None


def test_sends_in_batches_of_at_most_100_in_order_and_ends_once(
    server: Server, fake: FakeRiskbound
) -> None:
    # Riskbound is slow to take the first batch. The steps go on regardless.
    release = threading.Event()

    def slow(body: Any) -> Reply:
        release.wait(5)
        return steps_accepted(body)

    fake.steps = slow
    run = client(server).run(agent="support-bot")
    for i in range(230):
        with run.step("other", f"s{i}"):
            pass
    release.set()
    first = run.end()
    assert run.end() is first
    assert first == RunEnd(DIGEST)

    calls = step_calls(fake)
    assert max(len(c["steps"]) for c in calls) == 100
    assert [s["name"] for s in steps_sent(fake)] == [f"s{i}" for i in range(230)]
    assert [s["seq"] for s in steps_sent(fake)] == list(range(1, 231))
    assert [c["end"] for c in calls if "end" in c] == [{"status": "ok"}]
    assert "end" in calls[-1]

    # Steps made after the end are not sent.
    with run.step("other", "late"):
        pass
    run.flush()
    assert len(steps_sent(fake)) == 230
    assert len(step_calls(fake)) == len(calls)


def test_keeps_at_most_1000_steps_waiting(server: Server, fake: FakeRiskbound) -> None:
    release = threading.Event()

    def slow(body: Any) -> Reply:
        release.wait(5)
        return steps_accepted(body)

    fake.steps = slow
    run = client(server).run(agent="support-bot")
    for i in range(1300):
        with run.step("other", f"s{i}"):
            pass
    release.set()
    run.end()

    names = [s["name"] for s in steps_sent(fake)]
    first_batch = len(step_calls(fake)[0]["steps"])
    assert len(names) <= first_batch + 1000
    assert len(names) < 1300
    assert names[-1] == "s1299"


# ---- Sending text.


def test_sends_the_text_only_when_the_run_asks_and_says_what_to_do_with_it(
    server: Server, fake: FakeRiskbound
) -> None:
    reply = "your refund is on its way"
    with (
        client(server).run(agent="support-bot", content="store") as run,
        run.step("model", "draft") as s,
    ):
        s.io(output=reply)
    [call] = step_calls(fake)
    assert call["content"] == "store"
    assert call["steps"][0]["io"] == [
        {
            "name": "output",
            "chars": 25,
            "sha256": hashlib.sha256(reply.encode("utf-8")).hexdigest(),
            "text": reply,
        }
    ]

    with client(server).run(agent="support-bot") as quiet, quiet.step("model", "draft") as s:
        s.io(output=reply)
    plain = step_calls(fake)[-1]
    assert "content" not in plain
    assert "text" not in plain["steps"][0]["io"][0]


def test_cuts_a_long_text_short_with_the_length_and_hash_of_the_whole(
    server: Server, fake: FakeRiskbound
) -> None:
    long = "\U0001f44d" * 20_000
    with (
        client(server).run(agent="support-bot", content="screen") as run,
        run.step("retrieval", "doc") as s,
    ):
        s.io(document=long)
    [call] = step_calls(fake)
    assert call["content"] == "screen"
    [sent] = call["steps"][0]["io"]
    assert sent["chars"] == 20_000
    assert sent["sha256"] == hashlib.sha256(long.encode("utf-8")).hexdigest()
    assert sent["text"] == "\U0001f44d" * 16_000


def text_in(call: Any) -> int:
    return sum(len(item["text"]) for step in call["steps"] for item in step["io"])


def test_keeps_each_request_to_a_bounded_amount_of_text(
    server: Server, fake: FakeRiskbound
) -> None:
    with client(server).run(agent="support-bot", content="store") as run:
        for i in range(40):
            with run.step("retrieval", f"doc{i}") as s:
                s.io(document="x" * 16_000)

    calls = step_calls(fake)
    assert len(calls) > 1
    assert max(text_in(c) for c in calls) <= 200_000
    assert sum(text_in(c) for c in calls) == 40 * 16_000
    assert all(c["content"] == "store" for c in calls)
    assert [s["name"] for s in steps_sent(fake)] == [f"doc{i}" for i in range(40)]
    assert [c["end"] for c in calls if "end" in c] == [{"status": "ok"}]
    assert "end" in calls[-1]


def test_refuses_a_content_mode_it_does_not_know(server: Server) -> None:
    unknown: Any = "everything"
    with pytest.raises(ValueError, match="content"):
        client(server).run(agent="support-bot", content=unknown)
    with pytest.raises(ValueError, match="content"):
        async_client(server).run(agent="support-bot", content=unknown)


def test_a_run_needs_an_agent(server: Server) -> None:
    with pytest.raises(ValueError, match="agent"):
        client(server).run(agent="")
    with pytest.raises(ValueError, match="agent"):
        async_client(server).run(agent="")


# ---- The async client.


def test_async_records_steps_and_closes_with_a_digest(server: Server, fake: FakeRiskbound) -> None:
    async def main() -> RunEnd:
        async with async_client(server).run(agent="support-bot", name="ticket-8812") as run:
            async with run.step("retrieval", "kb_search") as s:
                s.set(doc_count=2)
                s.io(query="where is my order")
                async with s.step("model", "rerank") as inner:
                    inner.set(model="small")
            # A plain `with` works in asyncio code too.
            with run.step("other", "plain"):
                pass
        return await run.end()

    assert asyncio.run(main()) == RunEnd(DIGEST)
    [call] = step_calls(fake)
    assert call["end"] == {"status": "ok"}
    by_name = {step["name"]: step for step in call["steps"]}
    assert by_name["rerank"]["parent_id"] == by_name["kb_search"]["id"]
    assert by_name["kb_search"]["attrs"] == {"doc_count": 2}
    assert by_name["kb_search"]["io"][0]["chars"] == len("where is my order")
    assert [s["seq"] for s in call["steps"]] == [2, 1, 3]
    assert "where is my order" not in json.dumps(call)


def test_async_ties_a_guarded_action_to_the_run(server: Server, fake: FakeRiskbound) -> None:
    async def refund() -> str:
        await asyncio.sleep(0)
        return "refunded"

    async def main() -> tuple[str, GuardResult[str]]:
        async with async_client(server).run(agent="support-bot") as run:
            return run.id, await run.guard("refund")({"amount_minor": 4000}, refund)

    run_id, result = asyncio.run(main())
    assert result == GuardResult(True, "allow", "dec_1", "refunded")
    [ask] = fake.of("POST", "/v1/decisions")
    [step] = steps_sent(fake)
    assert ask.body["run_id"] == run_id
    assert ask.body["step_id"] == step["id"]
    assert (step["kind"], step["name"], step["status"]) == ("tool", "refund", "ok")
    assert step["attrs"] == {"tool": "refund"}


def test_async_blocked_action_and_raising_block(server: Server, fake: FakeRiskbound) -> None:
    fake.decide = lambda body: (200, decision("block", reasons=["refund-hard-cap"]))
    ran: list[int] = []

    async def main() -> None:
        async with async_client(server).run(agent="support-bot") as run:
            await run.guard("refund")({"amount_minor": 90000}, lambda: ran.append(1))

    with pytest.raises(RiskboundBlockedError):
        asyncio.run(main())
    assert ran == []
    [step] = steps_sent(fake)
    assert step["status"] == "error"
    assert step["attrs"]["error_type"] == "RiskboundBlockedError"
    assert step_calls(fake)[-1]["end"] == {"status": "error"}


def test_async_ordinary_guard_sends_no_run(server: Server, fake: FakeRiskbound) -> None:
    asyncio.run(async_client(server).guard("refund", agent="support-bot")({}, lambda: 1))
    [ask] = fake.of("POST", "/v1/decisions")
    assert "run_id" not in ask.body
    assert "step_id" not in ask.body


def test_async_ties_a_decision_to_a_step_recorded_by_another_client(
    server: Server, fake: FakeRiskbound
) -> None:
    async def main() -> tuple[str, str]:
        run = async_client(server).run(agent="support-bot")
        async with run.step("tool", "refund") as s:
            refund = async_client(server).guard("refund", agent="support-bot")
            await refund({}, lambda: 1, trace=TraceLink(run.id, s.id))
        await run.end()
        return run.id, s.id

    run_id, step_id = asyncio.run(main())
    [ask] = fake.of("POST", "/v1/decisions")
    [step] = steps_sent(fake)
    assert ask.body["run_id"] == run_id
    assert ask.body["step_id"] == step["id"] == step_id


def test_async_send_failure_goes_to_on_error(server: Server, fake: FakeRiskbound) -> None:
    fake.steps = lambda body: (503, {"message": "down"})
    errors: list[BaseException] = []

    async def main() -> tuple[GuardResult[str], RunEnd]:
        run = async_client(server, on_error=errors.append).run(agent="support-bot")
        result = await run.guard("refund")({"amount_minor": 4000}, lambda: "refunded")
        return result, await run.end()

    result, end = asyncio.run(main())
    assert result == GuardResult(True, "allow", "dec_1", "refunded")
    assert end == RunEnd(None)
    assert len(errors) == 1


def test_async_batches_and_ends_once(server: Server, fake: FakeRiskbound) -> None:
    async def main() -> None:
        run = async_client(server).run(agent="support-bot")
        # No await between steps, so nothing is sent before the end is asked for.
        for i in range(230):
            with run.step("other", f"s{i}"):
                pass
        first, second = await asyncio.gather(run.end(), run.end())
        assert first is second
        assert first == RunEnd(DIGEST)
        async with run.step("other", "late"):
            pass
        await run.flush()

    asyncio.run(main())
    calls = step_calls(fake)
    assert [len(c["steps"]) for c in calls][:3] == [100, 100, 30]
    assert [s["name"] for s in steps_sent(fake)] == [f"s{i}" for i in range(230)]
    assert [c["end"] for c in calls if "end" in c] == [{"status": "ok"}]
    assert "end" in calls[-1]


def test_async_sends_the_text_only_when_the_run_asks(server: Server, fake: FakeRiskbound) -> None:
    long = "\U0001f44d" * 20_000

    async def main() -> None:
        rb = async_client(server)
        async with (
            rb.run(agent="support-bot", content="screen") as run,
            run.step("retrieval", "doc") as s,
        ):
            s.io(document=long)
        async with rb.run(agent="support-bot") as quiet, quiet.step("model", "draft") as s:
            s.io(output="your refund is on its way")

    asyncio.run(main())
    asked, plain = step_calls(fake)
    assert asked["content"] == "screen"
    [sent] = asked["steps"][0]["io"]
    assert sent["chars"] == 20_000
    assert sent["sha256"] == hashlib.sha256(long.encode("utf-8")).hexdigest()
    assert sent["text"] == "\U0001f44d" * 16_000
    assert "content" not in plain
    assert "text" not in plain["steps"][0]["io"][0]


def test_async_keeps_each_request_to_a_bounded_amount_of_text(
    server: Server, fake: FakeRiskbound
) -> None:
    async def main() -> None:
        async with async_client(server).run(agent="support-bot", content="store") as run:
            for i in range(40):
                with run.step("retrieval", f"doc{i}") as s:
                    s.io(document="x" * 16_000)

    asyncio.run(main())
    calls = step_calls(fake)
    assert [len(c["steps"]) for c in calls] == [12, 12, 12, 4]
    assert max(text_in(c) for c in calls) <= 200_000
    assert [s["name"] for s in steps_sent(fake)] == [f"doc{i}" for i in range(40)]
    assert [c["end"] for c in calls if "end" in c] == [{"status": "ok"}]
    assert "end" in calls[-1]


def test_async_background_sends_finish_on_drain(server: Server, fake: FakeRiskbound) -> None:
    async def main() -> None:
        rb = async_client(server)
        run = rb.run(agent="support-bot")
        for i in range(60):
            async with run.step("other", f"s{i}"):
                pass
        assert step_calls(fake) == []
        await rb.drain()

    asyncio.run(main())
    [call] = step_calls(fake)
    assert len(call["steps"]) == 60
    assert "end" not in call
