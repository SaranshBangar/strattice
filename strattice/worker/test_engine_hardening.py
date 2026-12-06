"""Regression tests for PR B: engine & worker reliability hardening.

Run from repo root: python strattice/worker/test_engine_hardening.py
"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path
from unittest.mock import MagicMock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "strattice" / "worker"))


def test_coindcx_order_normalization_and_reconcile() -> None:
    from bot.client import Client
    from bot.reconcile import _fill_from

    # Open order with total_quantity=1.0, remaining_quantity=1.0 -> filled_quantity=0.0
    norm_open = Client._normalize_order({
        "orders": [{
            "id": "o1",
            "status": "open",
            "total_quantity": 1.0,
            "remaining_quantity": 1.0,
            "price_per_unit": 50000.0,
        }]
    })
    assert norm_open["orders"][0]["filled_quantity"] == 0.0, norm_open
    qty, price, status = _fill_from(norm_open)
    assert qty == 0.0 and price == 0.0 and status == "open", (qty, price, status)

    # Cancelled order with bare total_quantity -> never phantom filled
    qty_c, price_c, status_c = _fill_from({
        "orders": [{"status": "cancelled", "total_quantity": 2.0, "price_per_unit": 100.0}]
    })
    assert qty_c == 0.0 and price_c == 0.0 and status_c == "cancelled", (qty_c, price_c, status_c)

    # Partial fill total_quantity=1.0, remaining_quantity=0.4 -> 0.6 filled
    norm_partial = Client._normalize_order({
        "id": "o2",
        "status": "partially_filled",
        "total_quantity": 1.0,
        "remaining_quantity": 0.4,
        "avg_price": 42000.0,
    })
    assert abs(norm_partial["filled_quantity"] - 0.6) < 1e-9, norm_partial
    qty_p, price_p, status_p = _fill_from(norm_partial)
    assert abs(qty_p - 0.6) < 1e-9 and price_p == 42000.0, (qty_p, price_p, status_p)


def test_binance_dust_writeoff_and_mytrades_order_status() -> None:
    from bot import audit, config
    from bot.binance_client import BinanceClient
    from bot.executor import Executor
    from bot.risk import RiskManager

    # Verify BinanceClient.order_status calls myTrades when BUY order lacks fills
    bc = BinanceClient(key="k", secret="s")
    bc._markets = {"B-ETH_USDT": {"target_currency_short_name": "ETH", "min_quantity": 0.0001, "min_notional": 5.0}}
    bc._signed = MagicMock(side_effect=[
        {"orderId": 42, "clientOrderId": "c1", "side": "BUY", "status": "FILLED",
         "executedQty": "0.10000000", "cummulativeQuoteQty": "300.0"},
        [{"commission": "0.0001", "commissionAsset": "ETH"}],
    ])
    st = bc.order_status(client_order_id="c1", market="B-ETH_USDT")
    assert st is not None
    assert abs(st["orders"][0]["filled_quantity"] - 0.0999) < 1e-9, st

    # Verify unsellable dust after SELL is written off to 0.0
    with tempfile.TemporaryDirectory() as tmp:
        prev_db_path = config.DB_PATH
        try:
            config.DB_PATH = Path(tmp) / "test_dust.db"
            if audit._conn_obj is not None:
                audit._conn_obj.close()
                audit._conn_obj = None
            audit.init()
            config.LIVE = True
            audit.set_position("tsmom_1", "B-ETH_USDT", 0.014985, 3000.0, 3100.0, 1000)

            client = MagicMock()
            client.round_qty.side_effect = lambda m, q: int(q * 100000) / 100000.0
            client.min_quantity.return_value = 0.00001
            client.min_notional.return_value = 5.0
            client.free_balance.return_value = 1000.0
            client.create_order.return_value = {
                "orders": [{
                    "id": "s1",
                    "status": "filled",
                    "filled_quantity": 0.01498,
                    "avg_price": 3100.0,
                }]
            }
            risk = RiskManager({
                "quote_currency": "USDT",
                "risk": {
                    "max_position_frac": 1.0,
                    "max_total_capital_at_risk_frac": 1.0,
                    "daily_loss_frac": 0.5,
                    "max_trades_per_day": 50,
                    "kill_switch_file": str(Path(tmp) / "KILL"),
                },
            }, client=client)
            ex = Executor({"costs": {"fee_rate": 0.001, "gst_on_fee": 0.0, "tds_rate": 0.0}}, client, risk)
            res = ex.place(strategy="tsmom_1", market="B-ETH_USDT", side="sell",
                           qty=0.01498, price=3100.0, candle_ts=1_700_000_000_000)
            assert res["status"] == "placed", res
            rem_qty, _ = audit.get_position("tsmom_1", "B-ETH_USDT")
            assert rem_qty == 0.0, f"expected dust cleared to 0.0, got {rem_qty}"
        finally:
            config.LIVE = False
            if audit._conn_obj is not None:
                audit._conn_obj.close()
                audit._conn_obj = None
            config.DB_PATH = prev_db_path


def test_config_gen_uuid_weights_and_candle_limit() -> None:
    import config_gen

    cfg = config_gen.build_config(
        "pro",
        [
            {"id": "a1b2c3d4-e5f6-7890-1234-567890abcdef", "template": "tsmom",
             "market": "I-ETH_INR", "enabled": True, "weight": 70},
            {"id": "f0e1d2c3-b4a5-6789-0123-456789abcdef", "template": "hf_forecast",
             "market": "I-BTC_INR", "enabled": True, "weight": 30,
             "params": {"context": 512}},
        ],
        kill_switch_file="data/users/u1/KILL",
        exchange="coindcx",
    )
    s0, s1 = cfg["strategies"]
    assert s0["name"] == "tsmom_a1b2c3d4e5f6", s0["name"]
    assert s0["weight"] == 70.0, s0["weight"]
    assert s1["name"] == "hf_forecast_f0e1d2c3b4a5", s1["name"]
    assert s1["weight"] == 30.0, s1["weight"]
    assert cfg["engine"]["candle_limit"] >= 562, cfg["engine"]["candle_limit"]


def test_candle_gap_lookback_and_audit_mode_isolation() -> None:
    from bot import audit, candles as candlemod, config

    day_ms = 86_400_000
    base = 1_700_000_000_000
    bars = []
    for i in range(150):
        # Create a 3-day outage gap way back at bar index 5 (outside last 120 bars).
        offset = (i + 3) if i >= 5 else i
        bars.append({
            "time": base + offset * day_ms,
            "open": 100.0, "high": 105.0, "low": 95.0, "close": 102.0, "volume": 10.0,
        })
    rep_old = candlemod.validate(bars, day_ms, now_ms=bars[-1]["time"] + 1000, gap_lookback_bars=120)
    assert rep_old.ok, rep_old.problems
    assert any("historical gap" in n for n in rep_old.notes), rep_old.notes

    # Recent gap inside trailing 120 bars must still fail validation.
    bars_recent_gap = list(bars)
    bars_recent_gap[-1] = {**bars_recent_gap[-1], "time": bars_recent_gap[-2]["time"] + 4 * day_ms}
    rep_new = candlemod.validate(bars_recent_gap, day_ms, now_ms=bars_recent_gap[-1]["time"] + 1000, gap_lookback_bars=120)
    assert not rep_new.ok, "expected recent gap to fail validation"

    with tempfile.TemporaryDirectory() as tmp:
        prev_db_path = config.DB_PATH
        try:
            config.DB_PATH = Path(tmp) / "test_iso.db"
            if audit._conn_obj is not None:
                audit._conn_obj.close()
                audit._conn_obj = None
            audit.init()
            config.LIVE = False
            audit.log_order({
                "client_order_id": "dry_1", "strategy": "bb", "market": "I-BTC_INR",
                "side": "sell", "qty": 1.0, "price": 100.0, "notional": 100.0,
                "status": "dry_run", "dry_run": True, "realized_pnl": -50.0, "tds": 1.0,
            })
            config.LIVE = True
            stats_live = audit.today_stats()
            assert stats_live["trades_today"] == 0 and stats_live["realized_today"] == 0.0, stats_live
            config.LIVE = False
            stats_dry = audit.today_stats()
            assert stats_dry["trades_today"] == 1 and stats_dry["realized_today"] == -50.0, stats_dry
        finally:
            config.LIVE = False
            if audit._conn_obj is not None:
                audit._conn_obj.close()
                audit._conn_obj = None
            config.DB_PATH = prev_db_path


if __name__ == "__main__":
    test_coindcx_order_normalization_and_reconcile()
    test_binance_dust_writeoff_and_mytrades_order_status()
    test_config_gen_uuid_weights_and_candle_limit()
    test_candle_gap_lookback_and_audit_mode_isolation()
    print("engine hardening tests OK")
