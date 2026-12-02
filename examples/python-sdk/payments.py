"""A stand-in for a real payments API, so the example needs no account.

It keeps refunds in memory and prints each one.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Refund:
    id: str
    order_id: str
    amount_minor: int
    currency: str


def money(amount_minor: int, currency: str = "USD") -> str:
    return f"{amount_minor / 100:.2f} {currency}"


class FakePayments:
    def __init__(self) -> None:
        self.refunds: list[Refund] = []

    def refund(self, order_id: str, amount_minor: int, currency: str) -> Refund:
        refund = Refund(f"re_{len(self.refunds) + 1:04d}", order_id, amount_minor, currency)
        self.refunds.append(refund)
        print(f"  [payments] refunded {money(amount_minor, currency)} on {order_id}")
        return refund
