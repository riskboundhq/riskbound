"""A stand-in Riskbound API on a real local HTTP server.

It speaks the decision and trace routes of the wire contract, so tests exercise the
real urllib transport, real JSON and real status codes.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional

Reply = tuple[int, Any]


def decision(outcome: str = "allow", status: Optional[str] = None, **extra: Any) -> dict[str, Any]:
    statuses = {
        "allow": "allowed",
        "ask_human": "pending_approval",
        "dry_run": "dry_run",
        "block": "blocked",
    }
    return {
        "id": "dec_1",
        "outcome": outcome,
        "status": status or statuses[outcome],
        "reasons": extra.pop("reasons", ["refund-small"]),
        "agent": "support-bot",
        "tool": "refund",
        "policyVersion": 1,
        "approval": None,
        "createdAt": "2026-12-01T10:00:00.000Z",
        **extra,
    }


def steps_accepted(body: Any) -> Reply:
    """What POST /v1/runs/steps answers: 202, and a digest once the run ends."""
    ended = bool(body.get("end"))
    return 202, {
        "accepted": len(body["steps"]),
        "duplicates": 0,
        "rejected": [],
        "droppedAttributes": 0,
        "run": {
            "id": body["run"]["id"],
            "status": body["end"]["status"] if ended else "open",
            "digest": "d" * 64 if ended else None,
        },
    }


@dataclass
class Request:
    method: str
    path: str
    headers: dict[str, str]
    body: Any


@dataclass
class FakeRiskbound:
    # What POST /v1/decisions answers.
    decide: Callable[[Any], Reply] = lambda body: (200, decision("allow"))
    # Answers for GET /v1/decisions/:id, one per poll, the last one repeated.
    polls: list[Reply] = field(default_factory=list)
    # What POST /v1/decisions/:id/result answers.
    result: Callable[[Any], Reply] = lambda body: (200, decision("allow", "executed"))
    # What POST /v1/runs/steps answers.
    steps: Callable[[Any], Reply] = steps_accepted
    # What POST /v1/results/check answers.
    check: Callable[[Any], Reply] = lambda body: (
        200,
        {"outcome": "deliver", "reasons": [], "findings": [], "recorded": False},
    )
    # Seconds to wait before answering, to test timeouts.
    delay: float = 0.0
    requests: list[Request] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)

    def answer(self, method: str, path: str, body: Any) -> Reply:
        if method == "POST" and path == "/v1/decisions":
            return self.decide(body)
        if method == "POST" and path == "/v1/runs/steps":
            return self.steps(body)
        if method == "POST" and path == "/v1/tools/seen":
            return 200, {
                "approvedOnly": True,
                "tools": [{"name": t["name"], "status": "new"} for t in body["tools"]],
            }
        if method == "POST" and path == "/v1/passports":
            return 200, {
                "passport": "rbp1.abc",
                "expiresAt": "2030-01-01T00:00:00.000Z",
                "statement": {"agent": {"name": body["agent"]}, "audience": body["audience"]},
            }
        if method == "POST" and path == "/v1/passports/check":
            return 200, {"admitted": False, "reason": "org_not_listed", "passport": None}
        if method == "POST" and path == "/v1/results/check":
            return self.check(body)
        if method == "POST" and path.endswith("/result"):
            return self.result(body)
        if method == "GET" and path.startswith("/v1/decisions/"):
            if not self.polls:
                return 404, {"message": "decision not found"}
            return self.polls.pop(0) if len(self.polls) > 1 else self.polls[0]
        return 404, {"message": "no such route"}

    def of(self, method: str, suffix: str = "") -> list[Request]:
        with self.lock:
            return [r for r in self.requests if r.method == method and r.path.endswith(suffix)]


class Server:
    def __init__(self, fake: FakeRiskbound) -> None:
        self.fake = fake
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def _handle(self) -> None:
                length = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(length) if length else b""
                body = json.loads(raw) if raw else None
                with outer.fake.lock:
                    outer.fake.requests.append(
                        Request(self.command, self.path, dict(self.headers.items()), body)
                    )
                if outer.fake.delay:
                    time.sleep(outer.fake.delay)
                status, payload = outer.fake.answer(self.command, self.path, body)
                data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = _handle
            do_POST = _handle

            def log_message(self, format: str, *args: Any) -> None:
                pass

        class Quiet(ThreadingHTTPServer):
            # A client that gave up (the timeout test) is not an error here.
            def handle_error(self, request: Any, client_address: Any) -> None:
                pass

        self.httpd = Quiet(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(
            target=self.httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True
        )

    @property
    def url(self) -> str:
        host, port = self.httpd.server_address[:2]
        return f"http://{host!s}:{port}"

    def start(self) -> Server:
        self.thread.start()
        return self

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
