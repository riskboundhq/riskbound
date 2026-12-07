from __future__ import annotations

import hashlib
import secrets
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from types import TracebackType
from typing import Any, Literal, Optional

# A trace of one agent run. See ../docs/adr/0029-traces.md. It mirrors
# ../sdk/src/run.ts.
#
# A trace is a record, never an input. Steps are sent in the background and
# a failure to send them is reported through on_error and otherwise ignored:
# it never delays, changes or blocks a guarded action.
#
# This module holds the parts that do not care about sync or async. The two
# run classes, which do the sending, are in _client.py.

StepKind = Literal["model", "retrieval", "tool", "guardrail", "agent", "other"]
RunStatus = Literal["ok", "error"]
# What happens to the texts given to a step's `io`.
RunContent = Literal["none", "screen", "store"]

# Steps are sent when this many are waiting, and when the run ends.
FLUSH_AT = 50
# Steps kept while Riskbound cannot be reached. Older ones are dropped.
MAX_WAITING = 1000
# Riskbound takes this many steps a call.
MAX_PER_CALL = 100
# The most of one text that is sent, in characters. A longer text is cut
# short. Its length and hash are always those of the whole text.
MAX_TEXT_CHARS = 16_000
# The most text in one request, so a request stays well under the API's
# size limit.
MAX_TEXT_PER_REQUEST = 200_000

STEPS_PATH = "/v1/runs/steps"

Send = Callable[[str, str, Any], Any]


@dataclass(frozen=True)
class RunEnd:
    """How a run closed.

    digest: the SHA-256 Riskbound sealed the run with, or None if the run
    could not be closed, for example because Riskbound was unreachable.
    """

    digest: Optional[str]


def _now() -> str:
    # The same shape the TypeScript SDK sends: UTC, milliseconds, "Z".
    stamp = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
    return stamp.replace("+00:00", "Z")


def _new_step_id() -> str:
    return secrets.token_hex(8)


def _split(steps: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Splits steps into requests, keeping their order.

    A request holds at most 100 steps and a bounded amount of text.
    """
    requests: list[list[dict[str, Any]]] = []
    current: list[dict[str, Any]] = []
    text = 0
    for step in steps:
        size = sum(len(item.get("text", "")) for item in step["io"])
        if current and (len(current) >= MAX_PER_CALL or text + size > MAX_TEXT_PER_REQUEST):
            requests.append(current)
            current = []
            text = 0
        current.append(step)
        text += size
    if current:
        requests.append(current)
    return requests


class Trace:
    """The steps of one run that are waiting to be sent. Safe across threads."""

    def __init__(
        self,
        agent: str,
        name: Optional[str],
        run_id: Optional[str],
        flush_soon: Callable[[], None],
        content: RunContent = "none",
    ) -> None:
        if not agent:
            raise ValueError("run: agent is required")
        if content not in ("none", "screen", "store"):
            raise ValueError("run: content must be 'none', 'screen' or 'store'")
        self.content: RunContent = content
        self.id = run_id or str(uuid.uuid4())
        self.agent = agent
        self._header: dict[str, Any] = {
            "id": self.id,
            "agent": agent,
            "name": name,
            "started_at": _now(),
        }
        # Asks the owner to send what is waiting, without waiting for it.
        self._flush_soon = flush_soon
        self._lock = threading.Lock()
        self._seq = 0
        self._waiting: list[dict[str, Any]] = []
        self._ended = False
        # True from asking for a flush until a post takes the steps, so a
        # slow Riskbound does not pile up flushes.
        self._flush_asked = False

    def next_seq(self) -> int:
        with self._lock:
            self._seq += 1
            return self._seq

    def record(self, step: dict[str, Any]) -> None:
        with self._lock:
            if self._ended:
                return
            self._waiting.append(step)
            if len(self._waiting) > MAX_WAITING:
                del self._waiting[0]
            due = len(self._waiting) >= FLUSH_AT and not self._flush_asked
            if due:
                self._flush_asked = True
        if due:
            self._flush_soon()

    def close(self) -> None:
        """Steps made after this are not kept."""
        with self._lock:
            self._ended = True

    def post(self, send: Send, end: Optional[RunStatus]) -> Optional[str]:
        """Sends what is waiting, and the end of the run if `end` is given.

        Returns the digest from the last answer. Raises what `send` raises;
        the steps taken are then lost, as a trace is never worth a retry
        storm. The caller makes sure only one post runs at a time, so steps
        arrive in the order they were made.
        """
        with self._lock:
            batch = self._waiting
            self._waiting = []
            self._flush_asked = False
        digest: Optional[str] = None
        requests = _split(batch)
        if not requests and end is not None:
            requests.append([])
        for i, steps in enumerate(requests):
            body: dict[str, Any] = {"run": self._header, "steps": steps}
            if end is not None and i == len(requests) - 1:
                body["end"] = {"status": end}
            if self.content != "none":
                body["content"] = self.content
            answer = send("POST", STEPS_PATH, body)
            run = answer.get("run") if isinstance(answer, dict) else None
            found = run.get("digest") if isinstance(run, dict) else None
            digest = found if isinstance(found, str) else None
        return digest

    def step(
        self,
        parent_id: Optional[str],
        kind: StepKind,
        name: str,
    ) -> Step:
        return Step(self, parent_id, kind, name)


class Step:
    """One step of a run. Use it as a context manager.

    with run.step("retrieval", "kb_search") as s:
        s.set(doc_count=3)
        s.io(query=question)

    The block is timed. If it raises, the step is recorded as an error and
    the exception is raised again unchanged. `async with` works too.
    """

    def __init__(
        self,
        trace: Trace,
        parent_id: Optional[str],
        kind: StepKind,
        name: str,
    ) -> None:
        self._trace = trace
        self._parent_id = parent_id
        self._kind: StepKind = kind
        self._name = name
        self._seq = 0
        self._started_at = ""
        self._attrs: dict[str, Any] = {}
        self._io: list[dict[str, Any]] = []
        # The step's id, 16 hex characters.
        self.id = _new_step_id()

    def set(
        self,
        *,
        model: Optional[str] = None,
        provider: Optional[str] = None,
        input_tokens: Optional[int] = None,
        output_tokens: Optional[int] = None,
        doc_count: Optional[int] = None,
        tool: Optional[str] = None,
        error_type: Optional[str] = None,
    ) -> None:
        """What the step may say about itself. Riskbound takes nothing else."""
        given = {
            "model": model,
            "provider": provider,
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "doc_count": doc_count,
            "tool": tool,
            "error_type": error_type,
        }
        self._attrs.update({k: v for k, v in given.items() if v is not None})

    def io(self, **texts: str) -> None:
        """Texts the step read or wrote, by name.

        Each is hashed here, in your process. Unless the run's `content`
        says otherwise, only its name, length and SHA-256 are sent, and
        the text never leaves.
        """
        for text_name, text in texts.items():
            item: dict[str, Any] = {
                "name": text_name,
                "chars": len(text),
                "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            }
            if self._trace.content != "none":
                item["text"] = text[:MAX_TEXT_CHARS]
            self._io.append(item)

    def step(self, kind: StepKind, name: str) -> Step:
        """A step inside this one."""
        return Step(self._trace, self.id, kind, name)

    def __enter__(self) -> Step:
        self._seq = self._trace.next_seq()
        self._started_at = _now()
        return self

    def __exit__(
        self,
        exc_type: Optional[type[BaseException]],
        exc: Optional[BaseException],
        tb: Optional[TracebackType],
    ) -> None:
        if exc_type is not None and "error_type" not in self._attrs:
            self._attrs["error_type"] = exc_type.__name__
        self._trace.record(
            {
                "id": self.id,
                "parent_id": self._parent_id,
                "seq": self._seq,
                "kind": self._kind,
                "name": self._name,
                "status": "ok" if exc_type is None else "error",
                "started_at": self._started_at,
                "ended_at": _now(),
                "attrs": dict(self._attrs),
                "io": list(self._io),
            }
        )

    async def __aenter__(self) -> Step:
        return self.__enter__()

    async def __aexit__(
        self,
        exc_type: Optional[type[BaseException]],
        exc: Optional[BaseException],
        tb: Optional[TracebackType],
    ) -> None:
        self.__exit__(exc_type, exc, tb)
