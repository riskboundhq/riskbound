from __future__ import annotations

import functools
import inspect
from collections.abc import Awaitable, Callable, Coroutine, Mapping
from typing import Any, Optional

from ._errors import (
    RiskboundApprovalTimeoutError,
    RiskboundBlockedError,
    RiskboundError,
    RiskboundUnavailableError,
)

# A tool for an agent framework that asks Riskbound first.
#
# Agent frameworks all make a tool from a function: `@function_tool` in the
# OpenAI Agents SDK, `@tool` in LangChain, LangGraph and CrewAI, a plain
# function in others. `client.tool(...)` is a decorator for that function,
# to put under the framework's own. It keeps the function's name, docstring
# and signature, which is what a framework reads to describe the tool to a
# model.
#
# When the action may not run, a tool must not raise into the framework's
# loop: the model should be told, so it can tell the person. So a refusal
# comes back as the tool's answer, in words. The action did not run.
#
# It mirrors `tool()` in the TypeScript SDK (../sdk/src/tool.ts).

# The errors that mean "the action did not run, and that is an answer". A
# rejected request (a bad key, a missing agent) is a bug to fix, so it is
# raised.
_REFUSED = (RiskboundBlockedError, RiskboundApprovalTimeoutError, RiskboundUnavailableError)

ParamsOf = Callable[..., Mapping[str, Any]]
OnRefused = Callable[[RiskboundError, Mapping[str, Any]], Any]


def refusal_message(error: RiskboundError) -> str:
    """What the model is told when the action did not run."""
    if isinstance(error, RiskboundBlockedError):
        reasons = ", ".join(error.reasons)
        return f"Riskbound did not let this action run ({reasons}). Nothing was done."
    if isinstance(error, RiskboundApprovalTimeoutError):
        return (
            "Nobody answered the approval request in time, so this action was not run. "
            "Nothing was done."
        )
    return "Riskbound could not be reached, so this action was not run. Nothing was done."


def _arguments(
    fn: Callable[..., Any], args: tuple[Any, ...], kwargs: dict[str, Any]
) -> dict[str, Any]:
    """The call's arguments by name, with defaults filled in."""
    bound = inspect.signature(fn).bind(*args, **kwargs)
    bound.apply_defaults()
    return dict(bound.arguments)


def _told(params: Optional[ParamsOf], named: dict[str, Any]) -> Mapping[str, Any]:
    return params(**named) if params is not None else named


def sync_tool(
    guard: Callable[..., Any],
    params: Optional[ParamsOf],
    on_refused: Optional[OnRefused],
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    def decorate(fn: Callable[..., Any]) -> Callable[..., Any]:
        if inspect.iscoroutinefunction(fn):
            raise TypeError(f"{fn.__name__} is async. Use AsyncRiskbound.tool for an async tool")

        @functools.wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            named = _arguments(fn, args, kwargs)
            try:
                return guard(_told(params, named), lambda: fn(*args, **kwargs)).value
            except _REFUSED as error:
                return on_refused(error, named) if on_refused else refusal_message(error)

        return wrapper

    return decorate


def async_tool(
    guard: Callable[..., Awaitable[Any]],
    params: Optional[ParamsOf],
    on_refused: Optional[OnRefused],
) -> Callable[[Callable[..., Any]], Callable[..., Coroutine[Any, Any, Any]]]:
    # The wrapped tool is an `async def`, so it is typed as one: a caller can
    # hand what it returns to asyncio.run as well as await it.
    def decorate(fn: Callable[..., Any]) -> Callable[..., Coroutine[Any, Any, Any]]:
        @functools.wraps(fn)
        async def wrapper(*args: Any, **kwargs: Any) -> Any:
            named = _arguments(fn, args, kwargs)
            try:
                # The guard awaits an async action and takes a plain one too.
                result = await guard(_told(params, named), lambda: fn(*args, **kwargs))
                return result.value
            except _REFUSED as error:
                answer = on_refused(error, named) if on_refused else refusal_message(error)
                return await answer if inspect.isawaitable(answer) else answer

        return wrapper

    return decorate
