"""Rebalance Basket mean-deviation strategy for sideways markets.

Accumulates when price pulls below its rolling anchor SMA by `rebalance_band`
and trims back when price extends above the anchor by `rebalance_band`. Sets
`bypass_btc_filter = True` so mean-reverting basket rebalances remain active
even when BTC sits below its 100-day SMA.
"""
from __future__ import annotations

from .base import Strategy, sma


class RebalanceBasket(Strategy):
    bypass_btc_filter = True

    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        self.anchor_period = max(2, int(self.params.get("anchor_period", 30)))
        self.rebalance_band = float(self.params.get("rebalance_band", 0.06))
        self.expected_move = float(self.params.get("expected_move_pct", 0.06))
        self.min_candles = self.anchor_period + 1

    def decide(self, candles: list[dict]) -> str:
        if len(candles) < self.min_candles:
            return "HOLD"
        closes = [float(c["close"]) for c in candles]
        price = closes[-1]
        anchor = sma(closes, self.anchor_period)
        if anchor is None or anchor <= 0:
            return "HOLD"
        if price >= anchor * (1.0 + self.rebalance_band):
            return "SELL"
        if price <= anchor * (1.0 - self.rebalance_band) and self._clears(self.expected_move):
            return "BUY"
        return "HOLD"


def demo() -> None:
    def candles(closes: list[float]) -> list[dict]:
        return [
            {
                "open": c,
                "high": c,
                "low": c,
                "close": c,
                "volume": 1.0,
                "time": i * 86_400_000,
            }
            for i, c in enumerate(closes)
        ]

    s = RebalanceBasket(
        "reb",
        "I-ETH_INR",
        {"anchor_period": 10, "rebalance_band": 0.06, "expected_move_pct": 0.06},
    )
    assert s.bypass_btc_filter is True
    assert s.decide(candles([100.0] * 10 + [90.0])) == "BUY"
    assert s.decide(candles([100.0] * 10 + [110.0])) == "SELL"
    assert s.decide(candles([100.0] * 11)) == "HOLD"
    print("rebalance_basket self-check OK")


if __name__ == "__main__":
    demo()
