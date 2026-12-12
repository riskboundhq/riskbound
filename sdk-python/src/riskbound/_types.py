from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Generic, Literal, NamedTuple, Optional, TypedDict, TypeVar

# The wire contract is the backend's /v1/decisions routes, in
# ../src/modules/decisions, and matches the TypeScript SDK (../sdk/src/types.ts).

Outcome = Literal["allow", "ask_human", "dry_run", "block"]

DecisionStatus = Literal[
    "allowed",
    "pending_approval",
    "approved",
    "rejected",
    "expired",
    "dry_run",
    "blocked",
    "executed",
    "failed",
]

# closed: if Riskbound cannot be reached, the action does not run. The default.
# open: if Riskbound cannot be reached, the action runs unchecked.
FailMode = Literal["closed", "open"]

# await: the guard returns once the result report is sent. The default.
# background: the guard returns as soon as the action does; the report is
# sent after, on a daemon thread (or a task, for the async client).
ReportResultMode = Literal["await", "background"]


class Approval(TypedDict):
    id: str
    status: str
    expiresAt: str


class Decision(TypedDict):
    """What the backend returns for a decision."""

    id: str
    outcome: Outcome
    status: DecisionStatus
    reasons: list[str]
    agent: str
    tool: str
    policyVersion: Optional[int]
    approval: Optional[Approval]
    createdAt: str


class ResultFinding(TypedDict):
    code: str
    where: str
    count: int


class ResultCheck(TypedDict):
    """What Riskbound answers about something a tool sent back.

    outcome: "deliver" means the result may go to the agent, "withhold"
    means it must not. reasons: the rules that withheld it, or why it could
    not be judged. findings: what was found, as codes and places, never the
    text. recorded: whether the check is in the evidence log.
    """

    outcome: Literal["deliver", "withhold"]
    reasons: list[str]
    findings: list[ResultFinding]
    recorded: bool


class ToolReport(TypedDict, total=False):
    """One tool an agent is offered. name and hash are required.

    hash: SHA-256 of the tool's definition, as 64 hex characters.
    description: read by Riskbound for wording that tries to steer a model,
    and never stored.
    """

    name: str
    hash: str
    description: str


class ToolStanding(TypedDict):
    name: str
    status: Literal["approved", "new", "changed"]


class ToolsStanding(TypedDict):
    """What Riskbound answers to a report of an agent's tools.

    approvedOnly: True when the organisation accepts approved tools only.
    """

    approvedOnly: bool
    tools: list[ToolStanding]


class TraceLink(NamedTuple):
    """A step of a run, for a guard call's `trace`.

    It ties the decision to a step of a run that is recorded elsewhere, such
    as by another client. `run.guard` does this for you.

    refund(params, action, trace=TraceLink(run.id, step.id))
    """

    run_id: str
    step_id: str


T = TypeVar("T")


@dataclass(frozen=True)
class GuardResult(Generic[T]):
    """What happened.

    ran: True if the real action ran.
    outcome: "allow" or "ask_human" when it ran after a check, "dry_run" when
    only the dry-run handler ran, "fail_open" when Riskbound was unreachable and
    the guard is set to fail open.
    decision_id: None only for fail_open.
    value: what the action (or the dry-run handler) returned.
    """

    ran: bool
    outcome: Literal["allow", "ask_human", "dry_run", "fail_open"]
    decision_id: Optional[str]
    value: T


# What an action reaches outside the organisation if it runs: a customer
# reads it, anyone can see it, it moves or commits money, or it sends data
# out.
Exposure = Literal["customer", "public", "money", "data"]


class PassportRef(TypedDict, total=False):
    """A passport an action came on, for the side that admits an outside agent.

    token: the passport as it was handed over. It starts with "rbp1.".
    audience: where it was shown. A passport made for another place is
    refused.
    """

    token: str
    audience: str


class IssuedPassport(TypedDict):
    """A passport for an agent: a short signed statement, to show at one place.

    passport: hand this to the other side, as a Bearer token to its gateway.
    statement: what it says. Facts Riskbound held when it signed, none of
    them a promise about what the agent will do.
    """

    passport: str
    expiresAt: str
    statement: dict[str, Any]


class _PassportCheckRules(TypedDict, total=False):
    # Only with the reason "requirements_not_met".
    unmet: list[str]


class PassportCheck(_PassportCheckRules):
    """What Riskbound answers about a passport shown to your organisation.

    reason: why it was not admitted, as a code, such as "expired",
    "wrong_audience", "bad_signature", "holder_stopped", "not_admitting" or
    "org_not_listed" or "requirements_not_met". passport: what it says, or
    None when it could not be read. When the signature failed, do not believe
    it. unmet: with "requirements_not_met", the names of the rules of your
    organisation the passport did not meet.
    """

    admitted: bool
    reason: Optional[str]
    passport: Optional[dict[str, Any]]
