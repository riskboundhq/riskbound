from __future__ import annotations

from typing import Any


class RiskboundError(Exception):
    """Base class for every error the SDK raises."""


class RiskboundBlockedError(RiskboundError):
    """Policy, a limit, a stop control or a person said no. The action did not run."""

    def __init__(self, reasons: list[str], decision_id: str | None) -> None:
        super().__init__(f"Action blocked by Riskbound: {', '.join(reasons)}")
        self.reasons = reasons
        self.decision_id = decision_id


class RiskboundUnavailableError(RiskboundError):
    """Riskbound could not be reached and the guard fails closed. The action did not run."""

    def __init__(self, message: str) -> None:
        super().__init__(f"Riskbound is unavailable, so the action was not run: {message}")


class RiskboundApprovalTimeoutError(RiskboundError):
    """Nobody answered the approval in time. The action did not run."""

    def __init__(self, decision_id: str) -> None:
        super().__init__("No one answered the approval request in time, so the action was not run")
        self.decision_id = decision_id


class RiskboundRequestError(RiskboundError):
    """The request itself is wrong: a bad key, a missing agent name, bad params.

    Never treated as "unavailable", so fail-open does not apply.
    """

    def __init__(self, status: int, body: Any) -> None:
        super().__init__(f"Riskbound rejected the request ({status}): {_describe(body)}")
        self.status = status
        self.body = body


def _describe(body: Any) -> str:
    if isinstance(body, dict) and "message" in body:
        return str(body["message"])
    return body if isinstance(body, str) else "no details"
