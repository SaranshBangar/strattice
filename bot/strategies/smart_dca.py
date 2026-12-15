"""Smart DCA accumulation strategy for bear and sideways markets.

Buys dips below the medium-term average or oversold RSI levels while ignoring
the BTC 100-day trend filter (`bypass_btc_filter = True`) so accumulation keeps
operating during market drawdowns. Exits when RSI becomes overbought or via
the engine's protective stop-loss / take-profit exits.
"""
from __future__ import annotations

from .base import Strategy, rsi, sma


class SmartDCA(Strategy):
    bypass_btc_filter = True

    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        self.ma_period = max(2, int(self.params.get("ma_period", 20)))
        self.dip_pct = float(self.params.get("dip_pct", 0.05))
        self.rsi_period = max(2, int(self.params.get("rsi_period", 14)))
        self.rsi_buy = float(self.params.get("rsi_buy", 38.0))
        self.rsi_sell = float(self.params.get("rsi_sell", 72.0))
        self.expected_move = float(self.params.get("expected_move_pct", 0.06))
        self.min_candles = max(self.ma_period + 1, self.rsi_period + 2)

    def decide(self, candles: list[dict]) -> str:
        if len(candles) < self.min_candles:
            return "HOLD"
        closes = [float(c["close"]) for c in candles]
        price = closes[-1]
        r = rsi(closes, self.rsi_period)
        if r is not None and r >= self.rsi_sell:
            return "SELL"
        ma = sma(closes, self.ma_period)
        dip_hit = ma is not None and ma > 0 and price <= ma * (1.0 - self.dip_pct)
        rsi_hit = r is not None and r <= self.rsi_buy
        if (dip_hit or rsi_hit) and self._clears(self.expected_move):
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

    s = SmartDCA(
        "sdca",
        "I-BTC_INR",
        {
            "ma_period": 10,
            "dip_pct": 0.05,
            "rsi_period": 5,
            "rsi_buy": 35.0,
            "rsi_sell": 75.0,
            "expected_move_pct": 0.06,
        },
    )
    assert s.bypass_btc_filter is True
    dip_bars = [100.0] * 12 + [92.0]
    assert s.decide(candles(dip_bars)) == "BUY"
    rally_bars = [100.0] * 10 + [102.0, 105.0, 110.0, 116.0, 124.0, 134.0]
    assert s.decide(candles(rally_bars)) == "SELL"
    flat_bars = [100.0, 100.5] * 8
    assert s.decide(candles(flat_bars)) == "HOLD"
    print("smart_dca self-check OK")


if __name__ == "__main__":
    demo()
