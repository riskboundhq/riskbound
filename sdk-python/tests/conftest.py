from __future__ import annotations

from collections.abc import Iterator

import pytest

from .fake_server import FakeRiskbound, Server


@pytest.fixture
def fake() -> FakeRiskbound:
    return FakeRiskbound()


@pytest.fixture
def server(fake: FakeRiskbound) -> Iterator[Server]:
    s = Server(fake).start()
    yield s
    s.stop()
