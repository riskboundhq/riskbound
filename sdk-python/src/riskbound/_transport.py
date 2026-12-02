from __future__ import annotations

import http.client
import urllib.error
import urllib.request
from collections.abc import Mapping
from typing import Optional, Protocol


class TransportError(Exception):
    """The request did not complete: no connection, a timeout, a reset."""


class Transport(Protocol):
    """Sends one HTTP request and returns the status and body.

    Raises TransportError when the request did not complete. Any HTTP status,
    4xx and 5xx included, is a completed request and is returned.
    """

    def __call__(
        self,
        method: str,
        url: str,
        headers: Mapping[str, str],
        body: Optional[bytes],
        timeout: float,
    ) -> tuple[int, bytes]: ...


def urllib_transport(
    method: str,
    url: str,
    headers: Mapping[str, str],
    body: Optional[bytes],
    timeout: float,
) -> tuple[int, bytes]:
    """The default transport, from the standard library."""
    request = urllib.request.Request(url, data=body, method=method, headers=dict(headers))
    try:
        with urllib.request.urlopen(request, timeout=timeout) as res:
            return int(res.status), bytes(res.read())
    except urllib.error.HTTPError as err:
        return int(err.code), bytes(err.read() or b"")
    except (
        urllib.error.URLError,
        http.client.HTTPException,
        TimeoutError,
        OSError,
        ValueError,
    ) as err:
        raise TransportError(str(err)) from err
