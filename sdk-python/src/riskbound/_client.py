from __future__ import annotations

import asyncio
import contextlib
import inspect
import json
import threading
import time
from collections.abc import Awaitable, Callable, Coroutine, Mapping, Sequence
from types import TracebackType
from typing import Any, Optional, TypeVar, Union, cast, overload

from ._errors import (
    RiskboundApprovalTimeoutError,
    RiskboundBlockedError,
    RiskboundRequestError,
    RiskboundUnavailableError,
)
from ._run import RunContent, RunEnd, RunStatus, Step, StepKind, Trace
from ._tool import OnRefused, ParamsOf, async_tool, sync_tool
from ._transport import Transport, TransportError, urllib_transport
from ._types import (
    Decision,
    Exposure,
    FailMode,
    GuardResult,
    IssuedPassport,
    PassportCheck,
    PassportRef,
    ReportResultMode,
    ResultCheck,
    ToolReport,
    ToolsStanding,
    TraceLink,
)

# The SDK never decides anything. It asks the backend, then carries out the
# answer: run, wait for a person, dry run, or stop. It mirrors the
# TypeScript SDK in ../sdk, and both speak the same wire contract.

T = TypeVar("T")
D = TypeVar("D")
Params = Mapping[str, Any]
OnError = Callable[[BaseException], None]

DEFAULT_TIMEOUT = 3.0
DEFAULT_POLL_INTERVAL = 2.0
DEFAULT_APPROVAL_TIMEOUT = 15 * 60.0


class _Core:
    """Settings and the parts that do not care about sync or async."""

    def __init__(
        self,
        api_key: str,
        base_url: str,
        *,
        timeout: float,
        fail_mode: FailMode,
        approval_poll_interval: float,
        approval_timeout: float,
        report_result: ReportResultMode,
        on_error: Optional[OnError],
        transport: Optional[Transport],
        clock: Optional[Callable[[], float]],
    ) -> None:
        if not api_key:
            raise ValueError("Riskbound: api_key is required")
        if not base_url:
            raise ValueError("Riskbound: base_url is required")
        if fail_mode not in ("closed", "open"):
            raise ValueError("Riskbound: fail_mode must be 'closed' or 'open'")
        if report_result not in ("await", "background"):
            raise ValueError("Riskbound: report_result must be 'await' or 'background'")
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.fail_mode: FailMode = fail_mode
        self.poll_interval = approval_poll_interval
        self.approval_timeout = approval_timeout
        self.report_result: ReportResultMode = report_result
        self.transport: Transport = transport or urllib_transport
        self.clock = clock or time.monotonic
        self._on_error = on_error

    def on_error(self, err: BaseException) -> None:
        # A throwing on_error must not change what the caller sees.
        if self._on_error is None:
            return
        with contextlib.suppress(Exception):
            self._on_error(err)

    # One request to the backend. Network failures, timeouts and 5xx answers
    # mean "unavailable". A 4xx means the request is wrong.
    def send(self, method: str, path: str, body: Optional[Any] = None) -> Any:
        headers = {"authorization": f"Bearer {self.api_key}", "accept": "application/json"}
        data: Optional[bytes] = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        try:
            status, raw = self.transport(
                method, f"{self.base_url}{path}", headers, data, self.timeout
            )
        except TransportError as err:
            raise RiskboundUnavailableError(f"the request did not complete: {err}") from err
        if status >= 500:
            raise RiskboundUnavailableError(f"the backend answered {status}")
        try:
            parsed: Any = json.loads(raw.decode("utf-8")) if raw else None
        except (ValueError, UnicodeDecodeError):
            parsed = None
        if status < 200 or status >= 300:
            raise RiskboundRequestError(status, parsed)
        return parsed

    def decision_body(
        self,
        agent: str,
        tool: str,
        params: Params,
        dry_run_supported: bool,
        idempotency_key: Optional[str],
        screen: Optional[Mapping[str, str]] = None,
        link: Optional[tuple[str, str]] = None,
        passport: Optional[PassportRef] = None,
        exposes: Optional[Sequence[Exposure]] = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "agent": agent,
            "tool": tool,
            "params": dict(params),
            "dry_run_supported": dry_run_supported,
            "via": "sdk",
        }
        if idempotency_key is not None:
            body["idempotency_key"] = idempotency_key
        # Extra text for Riskbound to screen with the action. Never stored.
        if screen is not None:
            body["screen"] = dict(screen)
        # The run and step this call belongs to, when the caller keeps a trace.
        if link is not None:
            body["run_id"], body["step_id"] = link
        # The passport an outside agent's action came on. Riskbound checks it
        # again before the policy reads it.
        if passport is not None:
            body["passport"] = dict(passport)
        # What the tool exposes, when the caller says. An empty list is sent:
        # it says the tool exposes nothing.
        if exposes is not None:
            body["exposure"] = list(exposes)
        return body

    def result_body(self, status: str, detail: Optional[str]) -> dict[str, Any]:
        body: dict[str, Any] = {"status": status}
        if detail is not None:
            body["detail"] = detail
        return body


def _result_body(
    agent: str,
    tool: str,
    text: Mapping[str, str],
    decision_id: Optional[str],
    truncated: bool,
) -> dict[str, Any]:
    body: dict[str, Any] = {"agent": agent, "tool": tool, "text": dict(text)}
    if decision_id:
        body["decision_id"] = decision_id
    if truncated:
        body["truncated"] = True
    return body


def _check_guard(agent: str, fail_mode: Optional[FailMode], core: _Core) -> FailMode:
    if not agent:
        raise ValueError("guard: agent is required")
    mode = fail_mode or core.fail_mode
    if mode not in ("closed", "open"):
        raise ValueError("guard: fail_mode must be 'closed' or 'open'")
    return mode


def _describe(err: BaseException) -> str:
    return str(err) or type(err).__name__


class Riskbound:
    """The synchronous client.

    rb = Riskbound(api_key=..., base_url="https://...")
    refund = rb.guard("refund", agent="support-bot")
    result = refund({"amount_minor": 4800, "currency": "USD"}, lambda: pay(...))
    """

    def __init__(
        self,
        api_key: str,
        base_url: str,
        *,
        timeout: float = DEFAULT_TIMEOUT,
        fail_mode: FailMode = "closed",
        approval_poll_interval: float = DEFAULT_POLL_INTERVAL,
        approval_timeout: float = DEFAULT_APPROVAL_TIMEOUT,
        report_result: ReportResultMode = "await",
        on_error: Optional[OnError] = None,
        transport: Optional[Transport] = None,
        sleep: Optional[Callable[[float], None]] = None,
        clock: Optional[Callable[[], float]] = None,
    ) -> None:
        self._core = _Core(
            api_key,
            base_url,
            timeout=timeout,
            fail_mode=fail_mode,
            approval_poll_interval=approval_poll_interval,
            approval_timeout=approval_timeout,
            report_result=report_result,
            on_error=on_error,
            transport=transport,
            clock=clock,
        )
        self._sleep = sleep or time.sleep

    def guard(
        self,
        tool: str,
        *,
        agent: str,
        fail_mode: Optional[FailMode] = None,
        passport: Optional[PassportRef] = None,
        exposes: Optional[Sequence[Exposure]] = None,
    ) -> Guard:
        """Returns a function that asks Riskbound before running an action.

        passport: for the side that admits an outside agent, the passport
        the action came on and where it was shown. Riskbound checks it again
        and blocks the action if it does not check out.
        exposes: what this tool reaches outside the organisation, when you
        know: ["customer"] for a reply a customer reads, ["public"] for a
        post. A policy reads it as `context.exposure`. Left out, Riskbound
        reads it from the tool's name, which is a guess. An empty list says
        the tool exposes nothing.
        """
        return Guard(
            self,
            tool,
            agent,
            _check_guard(agent, fail_mode, self._core),
            passport=passport,
            exposes=exposes,
        )

    def tool(
        self,
        tool: str,
        *,
        agent: str,
        fail_mode: Optional[FailMode] = None,
        passport: Optional[PassportRef] = None,
        exposes: Optional[Sequence[Exposure]] = None,
        params: Optional[ParamsOf] = None,
        on_refused: Optional[OnRefused] = None,
    ) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
        """A decorator that makes a tool function ask Riskbound before it runs.

        Put it under your framework's own decorator, such as `@function_tool`
        or `@tool`. The function keeps its name, docstring and signature.

        params: what Riskbound is told about the call, as a function of the
        tool's arguments by name. The policy reads these. Left out, the
        arguments are sent as they are.
        on_refused: what the tool answers when the action did not run, given
        the error and the arguments. Left out, a sentence for the model that
        says why. A request Riskbound rejects, such as a bad key, is raised.
        """
        return sync_tool(
            self.guard(tool, agent=agent, fail_mode=fail_mode, passport=passport, exposes=exposes),
            params,
            on_refused,
        )

    def run(
        self,
        *,
        agent: str,
        name: Optional[str] = None,
        id: Optional[str] = None,
        content: RunContent = "none",
    ) -> Run:
        """Starts a trace of one agent run: its steps, tied to its decisions.

        A trace is a record. It never changes what a guard decides.
        name: a short label, such as a ticket number. It is stored as
        written, so do not put customer data in it.
        id: a UUID to use for the run. Made up when left out.
        content: what happens to the texts given to a step's `io`.
        "none" (the default): each text is hashed here and never leaves.
        "screen": the text is sent, read for secrets, personal data and
        injected wording, and dropped.
        "store": also kept by Riskbound for a reviewer to read, if your
        organisation has turned storing on. Otherwise it is screened and
        dropped. A text with a secret in it is never kept.
        A text longer than 16,000 characters is cut short. Its length and
        hash are always those of the whole text.
        """
        return Run(self, agent, name, id, content)

    def check_result(
        self,
        *,
        agent: str,
        tool: str,
        text: Mapping[str, str],
        decision_id: Optional[str] = None,
        truncated: bool = False,
    ) -> ResultCheck:
        """Asks whether what a tool sent back may reach the agent.

        Riskbound reads the text for secrets, personal data and injected
        instructions, and your rules for Action::"receive" decide. The SDK
        only carries the answer: on "withhold", do not hand the result to
        the model.
        text: what the tool sent back, by name. Up to 8 texts of 50,000
        characters, read and hashed by Riskbound and never stored.
        decision_id: the decision that allowed the call, when there was one.
        truncated: set when the result was longer than what is sent here.
        Raises when Riskbound cannot be reached, and then the result was
        not checked.
        """
        return cast(
            ResultCheck,
            self._core.send(
                "POST",
                "/v1/results/check",
                _result_body(agent, tool, text, decision_id, truncated),
            ),
        )

    def report_tools(
        self, *, agent: str, server: str, tools: Sequence[ToolReport]
    ) -> ToolsStanding:
        """Tells Riskbound which tools an agent is offered.

        Each tool is named with a SHA-256 hash of its definition. Returns
        each tool's standing and whether the organisation accepts approved
        tools only. The SDK only carries the answer: where approved tools
        only is on, do not offer or call a tool that is not approved. The
        gateway does this for you.
        """
        return cast(
            ToolsStanding,
            self._core.send(
                "POST",
                "/v1/tools/seen",
                {"agent": agent, "server": server, "tools": [dict(t) for t in tools]},
            ),
        )

    def passport(
        self, *, agent: str, audience: str, minutes: Optional[int] = None
    ) -> IssuedPassport:
        """Asks Riskbound for a passport for an agent.

        A passport is a short signed statement of who runs the agent and
        what stands behind it, to show at one place. audience: where it will
        be shown, such as the address of the other side's gateway. minutes:
        how long it lasts, 15 by default and 60 at most. An agent's own key
        gets its own agent's passport.
        """
        body: dict[str, Any] = {"agent": agent, "audience": audience}
        if minutes is not None:
            body["minutes"] = minutes
        return cast(IssuedPassport, self._core.send("POST", "/v1/passports", body))

    def check_passport(self, *, passport: str, audience: str) -> PassportCheck:
        """Asks Riskbound whether a passport shown to you is admitted.

        It checks that the passport is genuine, in date, made for this
        place, and from an organisation yours admits. The SDK only carries
        the answer: do not serve a passport that is not admitted. The
        gateway does this for you.
        """
        return cast(
            PassportCheck,
            self._core.send(
                "POST", "/v1/passports/check", {"passport": passport, "audience": audience}
            ),
        )

    def _wait_for_approval(self, decision: Decision) -> Decision:
        core = self._core
        deadline = core.clock() + core.approval_timeout
        current = decision
        while current["status"] == "pending_approval":
            if core.clock() >= deadline:
                raise RiskboundApprovalTimeoutError(decision["id"])
            self._sleep(core.poll_interval)
            current = cast(Decision, core.send("GET", f"/v1/decisions/{decision['id']}"))
        return current

    # The action already ran or failed, so a reporting problem must not
    # change what the caller sees. It goes to on_error instead.
    def _report(self, decision_id: str, status: str, detail: Optional[str] = None) -> None:
        core = self._core
        body = core.result_body(status, detail)

        def send() -> None:
            try:
                core.send("POST", f"/v1/decisions/{decision_id}/result", body)
            except Exception as err:
                core.on_error(err)

        if core.report_result == "await":
            send()
        else:
            threading.Thread(target=send, name="riskbound-report", daemon=True).start()

    def _run(self, decision_id: str, action: Callable[[], T]) -> T:
        try:
            value = action()
        except BaseException as err:
            self._report(decision_id, "failed", _describe(err))
            raise
        self._report(decision_id, "executed")
        return value


class Guard:
    """One guarded tool for one agent. Call it with the params and the action."""

    def __init__(
        self,
        client: Riskbound,
        tool: str,
        agent: str,
        fail_mode: FailMode,
        trace: Optional[Trace] = None,
        passport: Optional[PassportRef] = None,
        exposes: Optional[Sequence[Exposure]] = None,
    ) -> None:
        self._client = client
        self.tool = tool
        self.agent = agent
        self.fail_mode: FailMode = fail_mode
        self._passport = passport
        self._exposes = exposes
        # Set for a guard made by a run. Each call is then one tool step.
        self._trace = trace

    def __call__(
        self,
        params: Params,
        action: Callable[[], T],
        *,
        dry_run: Optional[Callable[[], D]] = None,
        idempotency_key: Optional[str] = None,
        screen: Optional[Mapping[str, str]] = None,
        trace: Optional[TraceLink] = None,
    ) -> GuardResult[Union[T, D]]:
        # A guard made by a run uses the run's own link. Otherwise `trace`
        # may name a step of a run that is recorded elsewhere.
        own = self._trace
        if own is None:
            link = (trace.run_id, trace.step_id) if trace is not None else None
            return self._decide(params, action, dry_run, idempotency_key, screen, link)
        with own.step(None, "tool", self.tool) as step:
            step.set(tool=self.tool)
            link = (own.id, step.id)
            return self._decide(params, action, dry_run, idempotency_key, screen, link)

    def _decide(
        self,
        params: Params,
        action: Callable[[], T],
        dry_run: Optional[Callable[[], D]],
        idempotency_key: Optional[str],
        screen: Optional[Mapping[str, str]],
        link: Optional[tuple[str, str]],
    ) -> GuardResult[Union[T, D]]:
        client = self._client
        core = client._core
        try:
            decision = cast(
                Decision,
                core.send(
                    "POST",
                    "/v1/decisions",
                    core.decision_body(
                        self.agent,
                        self.tool,
                        params,
                        dry_run is not None,
                        idempotency_key,
                        screen,
                        link,
                        self._passport,
                        self._exposes,
                    ),
                ),
            )
        except RiskboundUnavailableError as err:
            if self.fail_mode == "open":
                core.on_error(err)
                return GuardResult(True, "fail_open", None, action())
            raise

        outcome = decision["outcome"]
        if outcome == "allow":
            return GuardResult(True, "allow", decision["id"], client._run(decision["id"], action))
        if outcome == "ask_human":
            # Once a person has been asked, an unreachable backend never falls
            # back to running the action, whatever the fail mode.
            resolved = client._wait_for_approval(decision)
            if resolved["status"] != "approved":
                raise RiskboundBlockedError([f"approval_{resolved['status']}"], decision["id"])
            return GuardResult(
                True, "ask_human", decision["id"], client._run(decision["id"], action)
            )
        if outcome == "dry_run":
            if dry_run is None:
                raise RiskboundBlockedError(["dry_run_unsupported"], decision["id"])
            return GuardResult(False, "dry_run", decision["id"], dry_run())
        raise RiskboundBlockedError(list(decision.get("reasons") or []), decision["id"])


class Run:
    """A trace of one agent run, for the synchronous client.

    with rb.run(agent="support-bot", name="ticket-8812") as run:
        with run.step("retrieval", "kb_search") as s:
            s.set(doc_count=3)
        run.guard("refund")({"amount_minor": 4000}, do_refund)

    Leaving the block ends the run: "ok", or "error" if the block raised.
    Steps are sent on a daemon thread while the run goes on. `end` and
    `flush` wait until what is left has been sent.
    """

    def __init__(
        self,
        client: Riskbound,
        agent: str,
        name: Optional[str],
        run_id: Optional[str],
        content: RunContent = "none",
    ) -> None:
        self._client = client
        self._trace = Trace(agent, name, run_id, self._flush_soon, content)
        # One request at a time, so steps arrive in the order they were made.
        self._sending = threading.Lock()
        self._ending = threading.Lock()
        self._end: Optional[RunEnd] = None

    @property
    def id(self) -> str:
        return self._trace.id

    @property
    def agent(self) -> str:
        return self._trace.agent

    def step(self, kind: StepKind, name: str) -> Step:
        """Records one step: times the block and notes whether it raised."""
        return self._trace.step(None, kind, name)

    def guard(
        self,
        tool: str,
        *,
        fail_mode: Optional[FailMode] = None,
        exposes: Optional[Sequence[Exposure]] = None,
    ) -> Guard:
        """A guard whose decisions carry this run.

        Each call is recorded as a tool step. It decides exactly as an
        ordinary guard does.
        """
        core = self._client._core
        mode = _check_guard(self.agent, fail_mode, core)
        return Guard(self._client, tool, self.agent, mode, self._trace, exposes=exposes)

    def flush(self) -> None:
        """Sends the steps that are waiting. Never raises."""
        self._post(None)

    def end(self, status: RunStatus = "ok") -> RunEnd:
        """Sends what is left and closes the run. Never raises.

        Calling it again gives the same answer.
        """
        with self._ending:
            if self._end is None:
                self._trace.close()
                self._end = RunEnd(self._post(status))
            return self._end

    def _post(self, end: Optional[RunStatus]) -> Optional[str]:
        core = self._client._core
        with self._sending:
            try:
                return self._trace.post(core.send, end)
            except Exception as err:
                core.on_error(err)
                return None

    def _flush_soon(self) -> None:
        threading.Thread(target=self.flush, name="riskbound-trace", daemon=True).start()

    def __enter__(self) -> Run:
        return self

    def __exit__(
        self,
        exc_type: Optional[type[BaseException]],
        exc: Optional[BaseException],
        tb: Optional[TracebackType],
    ) -> None:
        self.end("ok" if exc_type is None else "error")


# ---- The async client. Same behaviour; HTTP runs in a worker thread so the
# event loop is never blocked, and actions may be sync or async.

AsyncAction = Callable[[], Union[Awaitable[T], T]]


async def _call(fn: Callable[[], Union[Awaitable[T], T]]) -> T:
    result = fn()
    if inspect.isawaitable(result):
        return cast(T, await result)
    return result


class AsyncRiskbound:
    """The asyncio client.

    rb = AsyncRiskbound(api_key=..., base_url="https://...")
    refund = rb.guard("refund", agent="support-bot")
    result = await refund({"amount_minor": 4800}, lambda: pay_async(...))
    """

    def __init__(
        self,
        api_key: str,
        base_url: str,
        *,
        timeout: float = DEFAULT_TIMEOUT,
        fail_mode: FailMode = "closed",
        approval_poll_interval: float = DEFAULT_POLL_INTERVAL,
        approval_timeout: float = DEFAULT_APPROVAL_TIMEOUT,
        report_result: ReportResultMode = "await",
        on_error: Optional[OnError] = None,
        transport: Optional[Transport] = None,
        sleep: Optional[Callable[[float], Awaitable[None]]] = None,
        clock: Optional[Callable[[], float]] = None,
    ) -> None:
        self._core = _Core(
            api_key,
            base_url,
            timeout=timeout,
            fail_mode=fail_mode,
            approval_poll_interval=approval_poll_interval,
            approval_timeout=approval_timeout,
            report_result=report_result,
            on_error=on_error,
            transport=transport,
            clock=clock,
        )
        self._sleep = sleep or asyncio.sleep
        # Background reports and trace sends, kept so they are not collected
        # before they finish.
        self._pending: set[asyncio.Task[None]] = set()

    def guard(
        self,
        tool: str,
        *,
        agent: str,
        fail_mode: Optional[FailMode] = None,
        passport: Optional[PassportRef] = None,
        exposes: Optional[Sequence[Exposure]] = None,
    ) -> AsyncGuard:
        """See Riskbound.guard."""
        return AsyncGuard(
            self,
            tool,
            agent,
            _check_guard(agent, fail_mode, self._core),
            passport=passport,
            exposes=exposes,
        )

    def tool(
        self,
        tool: str,
        *,
        agent: str,
        fail_mode: Optional[FailMode] = None,
        passport: Optional[PassportRef] = None,
        exposes: Optional[Sequence[Exposure]] = None,
        params: Optional[ParamsOf] = None,
        on_refused: Optional[OnRefused] = None,
    ) -> Callable[[Callable[..., Any]], Callable[..., Coroutine[Any, Any, Any]]]:
        """A decorator that makes a tool function ask Riskbound before it runs.

        The tool may be async or plain. The wrapped tool is async.

        Put it under your framework's own decorator, such as `@function_tool`
        or `@tool`. The function keeps its name, docstring and signature.

        params: what Riskbound is told about the call, as a function of the
        tool's arguments by name. The policy reads these. Left out, the
        arguments are sent as they are.
        on_refused: what the tool answers when the action did not run, given
        the error and the arguments. Left out, a sentence for the model that
        says why. A request Riskbound rejects, such as a bad key, is raised.
        """
        return async_tool(
            self.guard(tool, agent=agent, fail_mode=fail_mode, passport=passport, exposes=exposes),
            params,
            on_refused,
        )

    def run(
        self,
        *,
        agent: str,
        name: Optional[str] = None,
        id: Optional[str] = None,
        content: RunContent = "none",
    ) -> AsyncRun:
        """Starts a trace of one agent run. See Riskbound.run."""
        return AsyncRun(self, agent, name, id, content)

    async def check_result(
        self,
        *,
        agent: str,
        tool: str,
        text: Mapping[str, str],
        decision_id: Optional[str] = None,
        truncated: bool = False,
    ) -> ResultCheck:
        """Asks whether what a tool sent back may reach the agent.

        See Riskbound.check_result.
        """
        return cast(
            ResultCheck,
            await self._send(
                "POST",
                "/v1/results/check",
                _result_body(agent, tool, text, decision_id, truncated),
            ),
        )

    async def report_tools(
        self, *, agent: str, server: str, tools: Sequence[ToolReport]
    ) -> ToolsStanding:
        """Tells Riskbound which tools an agent is offered.

        See Riskbound.report_tools.
        """
        return cast(
            ToolsStanding,
            await self._send(
                "POST",
                "/v1/tools/seen",
                {"agent": agent, "server": server, "tools": [dict(t) for t in tools]},
            ),
        )

    async def passport(
        self, *, agent: str, audience: str, minutes: Optional[int] = None
    ) -> IssuedPassport:
        """Asks Riskbound for a passport for an agent. See Riskbound.passport."""
        body: dict[str, Any] = {"agent": agent, "audience": audience}
        if minutes is not None:
            body["minutes"] = minutes
        return cast(IssuedPassport, await self._send("POST", "/v1/passports", body))

    async def check_passport(self, *, passport: str, audience: str) -> PassportCheck:
        """Asks Riskbound whether a passport is admitted. See Riskbound.check_passport."""
        return cast(
            PassportCheck,
            await self._send(
                "POST", "/v1/passports/check", {"passport": passport, "audience": audience}
            ),
        )

    async def _send(self, method: str, path: str, body: Optional[Any] = None) -> Any:
        return await asyncio.to_thread(self._core.send, method, path, body)

    async def _wait_for_approval(self, decision: Decision) -> Decision:
        core = self._core
        deadline = core.clock() + core.approval_timeout
        current = decision
        while current["status"] == "pending_approval":
            if core.clock() >= deadline:
                raise RiskboundApprovalTimeoutError(decision["id"])
            await self._sleep(core.poll_interval)
            current = cast(Decision, await self._send("GET", f"/v1/decisions/{decision['id']}"))
        return current

    async def _report(self, decision_id: str, status: str, detail: Optional[str] = None) -> None:
        core = self._core
        body = core.result_body(status, detail)

        async def send() -> None:
            try:
                await self._send("POST", f"/v1/decisions/{decision_id}/result", body)
            except Exception as err:
                core.on_error(err)

        if core.report_result == "await":
            await send()
        else:
            task = asyncio.ensure_future(send())
            self._pending.add(task)
            task.add_done_callback(self._pending.discard)

    async def drain(self) -> None:
        """Waits for background result reports and trace sends.

        Call before the program exits.
        """
        while self._pending:
            await asyncio.gather(*self._pending, return_exceptions=True)

    async def _run(self, decision_id: str, action: AsyncAction[T]) -> T:
        try:
            value = await _call(action)
        except BaseException as err:
            await self._report(decision_id, "failed", _describe(err))
            raise
        await self._report(decision_id, "executed")
        return value


class AsyncGuard:
    """One guarded tool for one agent, for asyncio code."""

    def __init__(
        self,
        client: AsyncRiskbound,
        tool: str,
        agent: str,
        fail_mode: FailMode,
        trace: Optional[Trace] = None,
        passport: Optional[PassportRef] = None,
        exposes: Optional[Sequence[Exposure]] = None,
    ) -> None:
        self._client = client
        self.tool = tool
        self.agent = agent
        self.fail_mode: FailMode = fail_mode
        self._passport = passport
        self._exposes = exposes
        # Set for a guard made by a run. Each call is then one tool step.
        self._trace = trace

    # An action may be async or plain. The overloads let a type checker see
    # what an awaited action returns.
    @overload
    async def __call__(
        self,
        params: Params,
        action: Callable[[], Awaitable[T]],
        *,
        dry_run: None = None,
        idempotency_key: Optional[str] = None,
        screen: Optional[Mapping[str, str]] = None,
        trace: Optional[TraceLink] = None,
    ) -> GuardResult[T]: ...

    @overload
    async def __call__(
        self,
        params: Params,
        action: Callable[[], T],
        *,
        dry_run: None = None,
        idempotency_key: Optional[str] = None,
        screen: Optional[Mapping[str, str]] = None,
        trace: Optional[TraceLink] = None,
    ) -> GuardResult[T]: ...

    @overload
    async def __call__(
        self,
        params: Params,
        action: AsyncAction[Any],
        *,
        dry_run: AsyncAction[Any],
        idempotency_key: Optional[str] = None,
        screen: Optional[Mapping[str, str]] = None,
        trace: Optional[TraceLink] = None,
    ) -> GuardResult[Any]: ...

    async def __call__(
        self,
        params: Params,
        action: AsyncAction[Any],
        *,
        dry_run: Optional[AsyncAction[Any]] = None,
        idempotency_key: Optional[str] = None,
        screen: Optional[Mapping[str, str]] = None,
        trace: Optional[TraceLink] = None,
    ) -> GuardResult[Any]:
        # A guard made by a run uses the run's own link. Otherwise `trace`
        # may name a step of a run that is recorded elsewhere.
        own = self._trace
        if own is None:
            link = (trace.run_id, trace.step_id) if trace is not None else None
            return await self._decide(params, action, dry_run, idempotency_key, screen, link)
        with own.step(None, "tool", self.tool) as step:
            step.set(tool=self.tool)
            link = (own.id, step.id)
            return await self._decide(params, action, dry_run, idempotency_key, screen, link)

    async def _decide(
        self,
        params: Params,
        action: AsyncAction[Any],
        dry_run: Optional[AsyncAction[Any]],
        idempotency_key: Optional[str],
        screen: Optional[Mapping[str, str]],
        link: Optional[tuple[str, str]],
    ) -> GuardResult[Any]:
        client = self._client
        core = client._core
        try:
            decision = cast(
                Decision,
                await client._send(
                    "POST",
                    "/v1/decisions",
                    core.decision_body(
                        self.agent,
                        self.tool,
                        params,
                        dry_run is not None,
                        idempotency_key,
                        screen,
                        link,
                        self._passport,
                        self._exposes,
                    ),
                ),
            )
        except RiskboundUnavailableError as err:
            if self.fail_mode == "open":
                core.on_error(err)
                return GuardResult(True, "fail_open", None, await _call(action))
            raise

        outcome = decision["outcome"]
        if outcome == "allow":
            value = await client._run(decision["id"], action)
            return GuardResult(True, "allow", decision["id"], value)
        if outcome == "ask_human":
            resolved = await client._wait_for_approval(decision)
            if resolved["status"] != "approved":
                raise RiskboundBlockedError([f"approval_{resolved['status']}"], decision["id"])
            value = await client._run(decision["id"], action)
            return GuardResult(True, "ask_human", decision["id"], value)
        if outcome == "dry_run":
            if dry_run is None:
                raise RiskboundBlockedError(["dry_run_unsupported"], decision["id"])
            return GuardResult(False, "dry_run", decision["id"], await _call(dry_run))
        raise RiskboundBlockedError(list(decision.get("reasons") or []), decision["id"])


class AsyncRun:
    """A trace of one agent run, for asyncio code.

    async with rb.run(agent="support-bot", name="ticket-8812") as run:
        async with run.step("retrieval", "kb_search") as s:
            s.set(doc_count=3)
        await run.guard("refund")({"amount_minor": 4000}, do_refund)

    Leaving the block ends the run: "ok", or "error" if the block raised.
    Steps are sent by tasks while the run goes on. `end` and `flush` wait
    until what is left has been sent.
    """

    def __init__(
        self,
        client: AsyncRiskbound,
        agent: str,
        name: Optional[str],
        run_id: Optional[str],
        content: RunContent = "none",
    ) -> None:
        self._client = client
        self._trace = Trace(agent, name, run_id, self._flush_soon, content)
        # Made on first use, inside the event loop. One request at a time,
        # so steps arrive in the order they were made.
        self._sending: Optional[asyncio.Lock] = None
        self._end: Optional[RunEnd] = None

    @property
    def id(self) -> str:
        return self._trace.id

    @property
    def agent(self) -> str:
        return self._trace.agent

    def step(self, kind: StepKind, name: str) -> Step:
        """Records one step: times the block and notes whether it raised."""
        return self._trace.step(None, kind, name)

    def guard(
        self,
        tool: str,
        *,
        fail_mode: Optional[FailMode] = None,
        exposes: Optional[Sequence[Exposure]] = None,
    ) -> AsyncGuard:
        """A guard whose decisions carry this run.

        Each call is recorded as a tool step. It decides exactly as an
        ordinary guard does.
        """
        core = self._client._core
        mode = _check_guard(self.agent, fail_mode, core)
        return AsyncGuard(self._client, tool, self.agent, mode, self._trace, exposes=exposes)

    async def flush(self) -> None:
        """Sends the steps that are waiting. Never raises."""
        async with self._lock():
            await self._post(None)

    async def end(self, status: RunStatus = "ok") -> RunEnd:
        """Sends what is left and closes the run. Never raises.

        Calling it again gives the same answer.
        """
        # Closed before the first wait, so no later step slips in.
        self._trace.close()
        async with self._lock():
            if self._end is None:
                self._end = RunEnd(await self._post(status))
            return self._end

    def _lock(self) -> asyncio.Lock:
        if self._sending is None:
            self._sending = asyncio.Lock()
        return self._sending

    async def _post(self, end: Optional[RunStatus]) -> Optional[str]:
        core = self._client._core
        try:
            return await asyncio.to_thread(self._trace.post, core.send, end)
        except Exception as err:
            core.on_error(err)
            return None

    def _flush_soon(self) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            # A step that finished outside the event loop. Its steps go
            # with the next flush or the end.
            return
        task = loop.create_task(self.flush())
        pending = self._client._pending
        pending.add(task)
        task.add_done_callback(pending.discard)

    async def __aenter__(self) -> AsyncRun:
        return self

    async def __aexit__(
        self,
        exc_type: Optional[type[BaseException]],
        exc: Optional[BaseException],
        tb: Optional[TracebackType],
    ) -> None:
        await self.end("ok" if exc_type is None else "error")
