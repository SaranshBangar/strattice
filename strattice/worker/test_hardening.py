"""Hardening tests for worker & bot security, D1 limits, ephemeral hydration, and live risk."""
from __future__ import annotations

import os
import sqlite3
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(REPO / "strattice" / "worker"))

import config_gen  # noqa: E402
import store       # noqa: E402
import supervisor  # noqa: E402


class FakeD1:
    """In-memory D1 double backed by SQLite, enforcing D1's <=100 bound-param limit."""

    def __init__(self) -> None:
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.calls: list[tuple[str, int]] = []
        schema = (REPO / "strattice" / "db" / "schema.sql").read_text(encoding="utf-8")
        self.con.executescript(schema)

    def query(self, sql: str, params: list | None = None) -> list[dict]:
        p = params or []
        if len(p) > 100:
            raise AssertionError(f"D1 param limit exceeded: {len(p)} > 100 in {sql[:80]}")
        self.calls.append((sql.strip().split()[0].lower(), len(p)))
        cur = self.con.execute(sql, p)
        if cur.description:
            return [dict(r) for r in cur.fetchall()]
        self.con.commit()
        return []

    def batch(self, statements: list[tuple[str, list | None]]) -> list[list[dict]]:
        return [self.query(sql, p) for sql, p in statements]


def test_d1_chunking_and_hydration() -> None:
    db = FakeD1()
    uid = "user_alpha_1"
    db.query("insert into user(id, email, createdAt, updatedAt) values (?,?,1,1)",
             [uid, "a@example.com"])

    trades = [
        {"coid": f"coid_{i}", "strategy": "tsmom_0", "market": "I-BTC_INR",
         "side": "buy", "qty": 0.01, "price": 5000000.0, "notional": 50000.0,
         "status": "dry_run", "dry_run": True, "pnl": 0.0, "tds": 0.0,
         "ts": f"2026-12-04T00:{i:02d}:00+00:00"}
        for i in range(25)
    ]
    positions = [
        {"strategy": f"s_{i}", "market": f"I-COIN{i}_INR", "qty": 1.5,
         "avg_price": 100.0, "peak_price": 120.0, "entry_ts": 1700000000000 + i}
        for i in range(25)
    ]
    equity = {"equity": 950.0, "free": 950.0, "unrealized_pnl": 25.0,
              "realized_today": 0.0, "trades_today": 1}
    meta = {"equity_peak": 1234.5, "cooldown_until:tsmom_0:I-BTC_INR": 1700000500000.0}

    store.mark_user_ready(uid)
    store.publish(db, uid, trades, positions, equity, meta=meta)

    # Second publish with no changes must emit 0 trade/position/meta queries.
    calls_before = len(db.calls)
    store.publish(db, uid, trades, positions, equity, meta=meta)
    assert len(db.calls) == calls_before, "idle publish should emit zero D1 writes"

    # Wipe local bot.db (simulating ephemeral container restart) and hydrate back from D1.
    store.reset_user_cache(uid)
    with tempfile.TemporaryDirectory() as td:
        db_path = Path(td) / "bot.db"
        assert store.hydrate_user_db(db, uid, db_path) is True
        con = sqlite3.connect(db_path)
        con.row_factory = sqlite3.Row
        try:
            assert con.execute("select count(*) n from orders").fetchone()["n"] == 25
            p = con.execute("select peak_price, entry_ts from positions where strategy='s_3'").fetchone()
            assert p["peak_price"] == 120.0 and p["entry_ts"] == 1700000000003
            m = con.execute("select value from meta where key='equity_peak'").fetchone()
            assert m["value"] == 1234.5
        finally:
            con.close()


def test_leader_lease() -> None:
    db = FakeD1()
    assert store.acquire_lease(db, "owner-a", ttl_s=60) is True
    assert store.acquire_lease(db, "owner-b", ttl_s=60) is False, "active lease must block B"
    assert store.acquire_lease(db, "owner-a", ttl_s=60) is True, "owner A can renew"
    store.release_lease(db, "owner-a")
    assert store.acquire_lease(db, "owner-b", ttl_s=60) is True, "release hands over immediately"


def test_supervisor_security_boundaries() -> None:
    # Child env allowlist must NEVER leak master secrets.
    old_env = {k: os.environ.get(k) for k in (
        "ENCRYPTION_MASTER_KEY", "CF_API_TOKEN", "INTERNAL_API_KEY", "TELEGRAM_BOT_TOKEN"
    )}
    os.environ["ENCRYPTION_MASTER_KEY"] = "secret_master_key_value"
    os.environ["CF_API_TOKEN"] = "secret_cf_token"
    os.environ["INTERNAL_API_KEY"] = "secret_internal_key"
    os.environ["TELEGRAM_BOT_TOKEN"] = "secret_tg_token"
    try:
        child = supervisor._build_child_env(
            {"exchange": "binance", "api_key": "u_key", "secret": "u_sec", "live": False},
            Path("/tmp/c.yaml"), Path("/tmp/bot.db"), Path("/tmp/bot.log"),
        )
        for forbidden in ("ENCRYPTION_MASTER_KEY", "CF_API_TOKEN", "INTERNAL_API_KEY",
                          "TELEGRAM_BOT_TOKEN", "COINDCX_API_KEY", "COINDCX_SECRET_KEY"):
            assert forbidden not in child, f"{forbidden} leaked into child env!"
        assert child["BINANCE_API_KEY"] == "u_key"
        assert child["BOT_NO_DOTENV"] == "1"
        assert child["DRY_RUN"] == "true"
    finally:
        for k, v in old_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    # Path traversal uid validation
    for bad_uid in ("../etc", "/tmp/x", "a/b", "", "x" * 100):
        try:
            supervisor._validate_uid(bad_uid)
        except ValueError:
            pass
        else:
            raise AssertionError(f"unsafe uid accepted: {bad_uid!r}")


def test_strategy_and_config_hardening() -> None:
    # hf_forecast model allowlist
    cfg = config_gen._clean_params("hf_forecast", {"model": "evil/backdoor-model"})
    assert cfg["model"] == "amazon/chronos-2"

    # custom.py NaN / inf / 0 / excessive rules
    from bot.strategies.custom import CustomRules
    from bot.strategies.base import sma, atr, rsi, stdev, avg_volume
    assert sma([1.0, 2.0], 0) is None
    assert atr([{"high": 2, "low": 1, "close": 1.5}] * 5, 0) is None
    assert rsi([1.0, 2.0, 3.0], 0) is None
    assert stdev([1.0, 2.0], 0) is None
    assert avg_volume([{"volume": 1.0}] * 3, 0) is None

    c = CustomRules("c", "I-BTC_INR", {
        "rules": [{"kind": "trend", "period": "NaN"}, {"kind": "rsi", "period": 0}] * 25
    })
    assert len(c.rules) == 20
    bars = [{"open": 100.0, "high": 101.0, "low": 99.0, "close": 100.0, "volume": 10.0, "time": i}
            for i in range(10)]
    assert c.decide(bars) == "HOLD"


def test_risk_and_rounding_live_safety() -> None:
    from bot import audit, sizing
    from bot.risk import RiskManager
    from bot.binance_client import BinanceClient
    from bot.client import Client

    # DAILY_LOSS_LIMIT & max_position_frac must allow protective closing SELLs (increasing=False)
    orig_eq, orig_free, orig_stats = sizing.equity, sizing.free_balance, audit.today_stats
    sizing.equity = lambda *a, **k: 1000.0  # type: ignore[assignment]
    sizing.free_balance = lambda *a, **k: 1000.0  # type: ignore[assignment]
    audit.today_stats = lambda: {  # type: ignore[assignment]
        "trades_today": 1, "realized_today": -250.0, "tds_today": 0.0,
        "capital_at_risk": 500.0, "buys_today": 1,
    }
    try:
        rm = RiskManager({"risk": {
            "max_position_frac": 0.2, "max_total_capital_at_risk_frac": 0.4,
            "daily_loss_frac": 0.10, "max_trades_per_day": 10, "kill_switch_file": "KILL",
        }})
        assert not rm.check(100, 100, strategy="a", market="X", increasing=True).ok
        assert rm.check(600, 0, strategy="a", market="X", increasing=False).ok, \
            "closing SELL must never be blocked by DAILY_LOSS_LIMIT or max_position_frac"
    finally:
        sizing.equity, sizing.free_balance, audit.today_stats = orig_eq, orig_free, orig_stats

    import time
    # CoinDCX floor (never round up) & Binance non-power-of-10 stepSize floor
    dcx = Client(key="k", secret="s")
    dcx._markets = {"I-XRP_INR": {"target_currency_precision": 1}}
    dcx._markets_at = time.monotonic()
    assert dcx.round_qty("I-XRP_INR", 10.19) == 10.1

    bn = BinanceClient(key="k", secret="s")
    bn._markets = {"B-DOGE_USDT": {"target_currency_precision": 1, "step_size": 0.5}}
    bn._markets_at = time.monotonic()
    assert bn.round_qty("B-DOGE_USDT", 12.9) == 12.5


def test_signed_only_proxy_and_scrubbing() -> None:
    from unittest.mock import MagicMock
    from bot.client import Client
    from bot.binance_client import BinanceClient
    from bot import reliability

    proxy = "http://fixie:super_proxy_pass_123@proxy.example.com:80"
    old_proxy = os.environ.get("EXCHANGE_PROXY_URL")
    os.environ["EXCHANGE_PROXY_URL"] = proxy
    try:
        dcx = Client(key="k_proxy_test", secret="s_proxy_test")
        bn = BinanceClient(key="k_proxy_test", secret="s_proxy_test")

        # 1. Scrubber must redact both the proxy URL and embedded password.
        redacted = reliability.scrub(f"err via {proxy} with pass super_proxy_pass_123")
        assert "super_proxy_pass_123" not in redacted
        assert "fixie:" not in redacted

        # 2. CoinDCX: _get stays direct; _signed routes through EXCHANGE_PROXY_URL.
        fake_resp = MagicMock(status_code=200, headers={}, text="[]")
        fake_resp.json.return_value = {"orders": []}
        dcx_calls: list[tuple[str, dict]] = []
        dcx._http.get = lambda url, **kw: (dcx_calls.append(("get", kw)), fake_resp)[1]  # type: ignore[method-assign]
        dcx._http.post = lambda url, **kw: (dcx_calls.append(("post", kw)), fake_resp)[1]  # type: ignore[method-assign]
        dcx._get("https://public.coindcx.com/test")
        dcx._signed("/exchange/v1/users/balances", {})
        assert "proxies" not in dcx_calls[0][1]
        assert dcx_calls[1][1]["proxies"] == {"http": proxy, "https": proxy}

        # 3. Binance: _get stays direct; _signed routes through EXCHANGE_PROXY_URL.
        bn_calls: list[tuple[str, dict]] = []
        bn._http.get = lambda url, **kw: (bn_calls.append(("get", kw)), fake_resp)[1]  # type: ignore[method-assign]
        bn._http.request = lambda m, url, **kw: (bn_calls.append(("request", kw)), fake_resp)[1]  # type: ignore[method-assign]
        bn._get("/api/v3/time")
        bn._signed("GET", "/api/v3/account", {})
        assert "proxies" not in bn_calls[0][1]
        assert bn_calls[1][1]["proxies"] == {"http": proxy, "https": proxy}

        # 4. Supervisor child env must forward EXCHANGE_PROXY_URL.
        child = supervisor._build_child_env(
            {"exchange": "coindcx", "api_key": "u_key", "secret": "u_sec", "live": False},
            Path("/tmp/c.yaml"), Path("/tmp/bot.db"), Path("/tmp/bot.log"),
        )
        assert child.get("EXCHANGE_PROXY_URL") == proxy
    finally:
        if old_proxy is None:
            os.environ.pop("EXCHANGE_PROXY_URL", None)
        else:
            os.environ["EXCHANGE_PROXY_URL"] = old_proxy


if __name__ == "__main__":
    test_d1_chunking_and_hydration()
    test_leader_lease()
    test_supervisor_security_boundaries()
    test_strategy_and_config_hardening()
    test_risk_and_rounding_live_safety()
    test_signed_only_proxy_and_scrubbing()
    print("worker+bot hardening tests OK")
