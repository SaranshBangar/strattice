"""Unit and concurrency tests for multi-tenant worker scaling primitives."""
from __future__ import annotations

import base64
import os
import sqlite3
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
WORKER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(WORKER_DIR))

# Provide ephemeral key for crypto encryption/decryption in unit tests.
os.environ.setdefault("ENCRYPTION_MASTER_KEY", base64.b64encode(b"a" * 32).decode())

import config_gen  # noqa: E402
import crypto  # noqa: E402
import store  # noqa: E402
from bot import audit, config, engine, tenant  # noqa: E402


class _FakeD1:
    """In-memory mock D1 recording batch sizes and serving basic schema queries."""

    def __init__(self, rows_by_hint: dict | None = None):
        self.calls: list[tuple[str, list]] = []
        self.batches: list[list[tuple[str, list | None]]] = []
        self.rows_by_hint = rows_by_hint or {}

    def query(self, sql: str, params: list | None = None) -> list[dict]:
        p = params or []
        assert len(p) <= 100, f"D1 param limit exceeded: {len(p)}"
        self.calls.append((sql, p))
        if "from bot_state" in sql:
            return list(self.rows_by_hint.get("bot_state", []))
        return []

    def batch(self, statements: list[tuple[str, list | None]]) -> list[list[dict]]:
        if not statements:
            return []
        for _, p in statements:
            assert len(p or []) <= 100, f"D1 batch param limit exceeded: {len(p or [])}"
        self.batches.append(list(statements))
        out: list[list[dict]] = []
        for sql, p in statements:
            if "from user_strategies" in sql:
                want = set(p or [])
                all_strats = self.rows_by_hint.get("strategies", [])
                out.append([s for s in all_strats if s["user_id"] in want])
            else:
                out.append([])
        return out


def test_tenant_ctx_isolation(tmp: Path) -> None:
    """Concurrent threads see only their bound TenantCtx (db_path, live flag, cfg)."""
    errors: list[str] = []

    def run_one(i: int) -> None:
        is_live = i % 2 == 0
        ex = "binance" if is_live else "coindcx"
        dbp = tmp / f"u{i}" / ("bot_live.db" if is_live else "bot_dry.db")
        cfg = {
            "exchange": ex,
            "quote_currency": "USDT" if ex == "binance" else "INR",
            "risk": {"dry_run": not is_live},
            "strategies": [],
        }
        ctx = tenant.TenantCtx(
            user_id=f"user_{i}",
            cfg=cfg,
            db_path=dbp,
            live=is_live,
            exchange=ex,
            api_key=f"k{i}",
            secret=f"s{i}",
        )
        with tenant.use_tenant(ctx):
            time.sleep(0.002)
            cur = tenant.current()
            if cur is None or cur.user_id != f"user_{i}":
                errors.append(f"user_id mismatch for {i}: {cur}")
            if config.is_live() != is_live:
                errors.append(f"is_live mismatch for {i}: {config.is_live()} vs {is_live}")
            if config.db_path() != dbp:
                errors.append(f"db_path mismatch for {i}: {config.db_path()} vs {dbp}")
            if config.current_cfg()["exchange"] != ex:
                errors.append(f"cfg mismatch for {i}")
        if tenant.current() is not None:
            errors.append(f"context leaked after exit for {i}")

    with ThreadPoolExecutor(max_workers=12) as pool:
        futs = [pool.submit(run_one, i) for i in range(60)]
        for f in futs:
            f.result()
    assert not errors, f"tenant isolation errors: {errors}"


def test_tenant_pool_lru_eviction(tmp: Path) -> None:
    """LRU pool strictly caps open SQLite handles and preserves durability after eviction."""
    pool = audit._TenantPool(max_open=8)
    paths = [tmp / f"pool_u{i}.db" for i in range(25)]
    try:
        for idx, p in enumerate(paths):
            with tenant.use_tenant(tenant.TenantCtx(user_id=f"p{idx}", cfg={}, db_path=p, live=False, exchange="coindcx")):
                with pool.tx(p) as con:
                    con.execute("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v INTEGER)")
                    con.execute("INSERT OR REPLACE INTO kv VALUES ('n', ?)", (idx,))
            assert pool.open_count() <= 8, f"open_count {pool.open_count()} > 8"

        # Verify evicted DBs re-open and preserve committed state.
        for idx in (0, 5, 12, 24):
            with pool.tx(paths[idx]) as con:
                row = con.execute("SELECT v FROM kv WHERE k = 'n'").fetchone()
                assert row is not None and row[0] == idx
            assert pool.open_count() <= 8
    finally:
        pool.close_all()
        assert pool.open_count() == 0


class _DummyPublicClient:
    exchange = "coindcx"

    def __init__(self, bars: list[dict]):
        self._bars = bars

    def markets(self) -> dict:
        return {"I-BTC_INR": {"min_notional": 100.0, "step": 0.0001, "base_currency": "BTC", "quote_currency": "INR"}}

    def candles(self, pair: str, interval: str, limit: int = 200) -> list[dict]:
        return list(self._bars)

    def free_balance(self, asset: str) -> float:
        return 100_000.0


def test_hold_signal_deduplication(tmp: Path) -> None:
    """Repeated HOLD on unchanged closed bar logs only once; advancing bar logs once more."""
    now_ms = int(time.time() * 1000)
    bar_ms = 86_400_000
    base_ts = ((now_ms // bar_ms) - 60) * bar_ms
    bars = [
        {"time": base_ts + i * bar_ms, "open": 5000000.0, "high": 5010000.0,
         "low": 4990000.0, "close": 5000000.0, "volume": 10.0}
        for i in range(60)
    ]
    dbp = tmp / "hold_dedup.db"
    cfg = config_gen.build_config(
        "pro",
        [{"id": "bb_test", "template": "bb_breakout", "market": "I-BTC_INR", "enabled": True, "weight": 1.0}],
        kill_switch_file=str(tmp / "hold_kill"),
        exchange="coindcx",
    )
    cfg["engine"]["candle_limit"] = 60
    cfg["engine"]["feeds"] = {"binance_fallback": False, "crosscheck": False}
    cfg["portfolio"]["btc_regime_filter"] = {"enabled": False}
    client = _DummyPublicClient(bars)
    shared = {("coindcx", "I-BTC_INR", "1d"): list(bars)}
    memo = ({}, threading.Lock())
    with tenant.use_tenant(tenant.TenantCtx(user_id="hold_u", cfg=cfg, db_path=dbp, live=False, exchange="coindcx")):
        try:
            audit.init()
            eng = engine.Engine(cfg, client=client)
            eng.run_once(shared_candles=shared, signal_memo=memo)
            eng.run_once(shared_candles=shared, signal_memo=memo)
            eng.run_once(shared_candles=shared, signal_memo=memo)
            with audit._tx() as con:
                n1 = con.execute("SELECT count(*) FROM signals WHERE action='HOLD'").fetchone()[0]
            assert n1 == 1, f"expected 1 HOLD row on unchanged closed bar, got {n1}"

            # Advance closed bar by 1 day -> new HOLD should be recorded once.
            next_bars = bars + [{
                "time": base_ts + 60 * bar_ms,
                "open": 5000000.0, "high": 5010000.0, "low": 4990000.0,
                "close": 5000000.0, "volume": 10.0,
            }]
            shared_next = {("coindcx", "I-BTC_INR", "1d"): next_bars}
            eng.run_once(shared_candles=shared_next, signal_memo=memo)
            eng.run_once(shared_candles=shared_next, signal_memo=memo)
            with audit._tx() as con:
                n2 = con.execute("SELECT count(*) FROM signals WHERE action='HOLD'").fetchone()[0]
            assert n2 == 2, f"expected 2 HOLD rows after bar advance, got {n2}"
        finally:
            audit.close_tenant_db(dbp)


def test_batch_param_caps() -> None:
    """heartbeats_batch & equity_snapshots_batch keep params <= 100/statement for 150 items."""
    fake = _FakeD1()
    hb_items = [(f"u_{i:04d}", None if i % 5 else "err") for i in range(150)]
    store.heartbeats_batch(fake, hb_items)
    assert len(fake.batches) == 1
    assert len(fake.batches[0]) == 5  # 150 / 30 = 5 statements
    for _, p in fake.batches[0]:
        assert len(p) <= 100

    eq_rows = [[f"u_{i:04d}", 100000.0, 95000.0, 250.0, 120.0, 1] for i in range(150)]
    store.equity_snapshots_batch(fake, eq_rows)
    assert len(fake.batches) == 2
    assert len(fake.batches[1]) == 10  # ceil(150 / 16) = 10 statements
    for _, p in fake.batches[1]:
        assert len(p) <= 100


def test_active_users_sharding() -> None:
    """active_users partitions 100 users disjointly and completely across 4 shards."""
    ak = crypto.encrypt("api_key_example")
    sk = crypto.encrypt("secret_example")
    bot_rows = [
        {
            "user_id": f"user_{i:04d}",
            "live": 0,
            "tier": "pro",
            "status": "active",
            "period_end": int(time.time()) + 86400,
            "api_key_enc": ak,
            "secret_enc": sk,
            "exchange": "coindcx",
            "allow_shorting": 0,
        }
        for i in range(100)
    ]
    strat_rows = [
        {
            "id": f"s_{i}",
            "user_id": f"user_{i:04d}",
            "template": "bb_breakout",
            "market": "I-BTC_INR",
            "params": None,
            "enabled": 1,
            "weight": 1.0,
        }
        for i in range(100)
    ]
    fake = _FakeD1({"bot_state": bot_rows, "strategies": strat_rows})
    seen: list[str] = []
    per_shard: list[set[str]] = []
    for sid in range(4):
        res = store.active_users(fake, shard_id=sid, shard_total=4)
        uids = {u["user_id"] for u in res}
        assert len(uids) > 0, f"shard {sid} unexpectedly empty"
        per_shard.append(uids)
        seen.extend(uids)

    assert len(seen) == 100, f"expected 100 total users across shards, got {len(seen)}"
    assert len(set(seen)) == 100, "shards overlapped"


def test_gateway_sql_error_raises_runtime_error_without_retry() -> None:
    """Deterministic D1 Gateway HTTP 500 SQL errors raise RuntimeError on attempt 1."""
    from unittest.mock import MagicMock

    old_url = os.environ.get("D1_GATEWAY_URL")
    old_tok = os.environ.get("D1_GATEWAY_TOKEN")
    os.environ["D1_GATEWAY_URL"] = "https://gateway.example.workers.dev"
    os.environ["D1_GATEWAY_TOKEN"] = "tok_test"
    try:
        db = store.D1()
        resp = MagicMock()
        resp.status_code = 500
        resp.headers = {}
        resp.json.return_value = {"success": False, "error": "D1_ERROR: no such column: p.dry_run"}
        calls = []

        def fake_post(url, **kw):
            calls.append(url)
            return resp

        db._s.post = fake_post  # type: ignore[method-assign]
        try:
            db.query("select p.dry_run from positions p")
        except RuntimeError as e:
            assert "no such column: p.dry_run" in str(e), str(e)
        else:
            raise AssertionError("expected RuntimeError for deterministic D1 SQL error")
        assert len(calls) == 1, f"expected 1 attempt without retry, got {len(calls)}"
    finally:
        if old_url is None:
            os.environ.pop("D1_GATEWAY_URL", None)
        else:
            os.environ["D1_GATEWAY_URL"] = old_url
        if old_tok is None:
            os.environ.pop("D1_GATEWAY_TOKEN", None)
        else:
            os.environ["D1_GATEWAY_TOKEN"] = old_tok


def test_active_users_unreadable_creds_dry_vs_live() -> None:
    """Unreadable creds keep live=0 users running in Practice Mode while blocking live=1 users."""
    bad_blob = base64.b64encode(b"\x00" * 40).decode()
    bot_rows = [
        {
            "user_id": "dry_bad_creds",
            "live": 0,
            "tier": "pro",
            "status": "active",
            "period_end": int(time.time()) + 86400,
            "api_key_enc": bad_blob,
            "secret_enc": bad_blob,
            "exchange": "coindcx",
            "allow_shorting": 0,
        },
        {
            "user_id": "live_bad_creds",
            "live": 1,
            "tier": "pro",
            "status": "active",
            "period_end": int(time.time()) + 86400,
            "api_key_enc": bad_blob,
            "secret_enc": bad_blob,
            "exchange": "coindcx",
            "allow_shorting": 0,
        },
    ]
    strat_rows = [
        {
            "id": "s_dry",
            "user_id": "dry_bad_creds",
            "template": "bb_breakout",
            "market": "I-BTC_INR",
            "params": None,
            "enabled": 1,
            "weight": 1.0,
        },
        {
            "id": "s_live",
            "user_id": "live_bad_creds",
            "template": "bb_breakout",
            "market": "I-BTC_INR",
            "params": None,
            "enabled": 1,
            "weight": 1.0,
        },
    ]
    fake = _FakeD1({"bot_state": bot_rows, "strategies": strat_rows})
    with store._state_lock:
        store._unreadable_logged.pop("dry_bad_creds", None)
        store._unreadable_logged.pop("live_bad_creds", None)
    res = store.active_users(fake)
    assert len(res) == 1, f"expected only dry_bad_creds returned, got {[u['user_id'] for u in res]}"
    u = res[0]
    assert u["user_id"] == "dry_bad_creds"
    assert u["api_key"] == "" and u["secret"] == ""
    assert u.get("cred_error"), f"expected non-empty cred_error, got {u.get('cred_error')!r}"
    hb_calls = [c for c in fake.calls if "insert into bot_state" in c[0] and c[1][0] == "live_bad_creds"]
    assert len(hb_calls) == 1, f"expected heartbeat error recorded for live_bad_creds, got {fake.calls}"


def test_zero_key_practice_mode_and_btc_filter_toggle() -> None:
    """live=0 users run without exchange credentials; live=1 users without keys stay skipped."""
    bot_rows = [
        {
            "user_id": "dry_no_keys",
            "live": 0,
            "tier": "free",
            "status": "active",
            "period_end": None,
            "api_key_enc": None,
            "secret_enc": None,
            "exchange": "coindcx",
            "allow_shorting": 0,
            "btc_filter_enabled": 0,
        },
        {
            "user_id": "live_no_keys",
            "live": 1,
            "tier": "pro",
            "status": "active",
            "period_end": int(time.time()) + 86400,
            "api_key_enc": None,
            "secret_enc": None,
            "exchange": "coindcx",
            "allow_shorting": 0,
            "btc_filter_enabled": 1,
        },
    ]
    strat_rows = [
        {
            "id": "s_z1",
            "user_id": "dry_no_keys",
            "template": "smart_dca",
            "market": "I-BTC_INR",
            "params": None,
            "enabled": 1,
            "weight": 1.0,
        },
    ]
    fake = _FakeD1({"bot_state": bot_rows, "strategies": strat_rows})
    res = store.active_users(fake)
    assert len(res) == 1, f"expected only dry_no_keys, got {[u['user_id'] for u in res]}"
    u = res[0]
    assert u["user_id"] == "dry_no_keys"
    assert u["cred_error"] is None
    assert u["btc_filter_enabled"] is False
    cfg = config_gen.build_config(
        u["tier"], u["strategies"], kill_switch_file="k",
        exchange=u["exchange"], btc_filter_enabled=u["btc_filter_enabled"],
    )
    assert cfg["portfolio"]["btc_regime_filter"]["enabled"] is False
    assert cfg["strategies"][0]["module"] == "smart_dca"


def test_webhook_signal_execution(tmp: Path) -> None:
    """Pending TradingView webhook signals execute buy/sell through Engine.executor."""
    from unittest.mock import MagicMock, patch
    import supervisor

    now_ms = int(time.time() * 1000)
    bar_ms = 86_400_000
    base_ts = ((now_ms // bar_ms) - 40) * bar_ms
    bars = [
        {"time": base_ts + i * bar_ms, "open": 5000.0, "high": 5050.0,
         "low": 4950.0, "close": 5000.0, "volume": 10.0}
        for i in range(40)
    ]

    class _WebhookClient(_DummyPublicClient):
        def round_qty(self, pair: str, qty: float) -> float:
            return int(qty * 10000) / 10000.0

        def min_notional(self, pair: str) -> float:
            return 100.0

        def min_quantity(self, pair: str) -> float:
            return 0.0001

    client = _WebhookClient(bars)
    cfg = config_gen.build_config(
        "pro",
        [{"id": "s1", "template": "smart_dca", "market": "I-BTC_INR", "enabled": True, "weight": 1.0}],
        kill_switch_file=str(tmp / "wh_kill"),
        exchange="coindcx",
    )
    dbp = tmp / "wh_user.db"
    shared = {("coindcx", "I-BTC_INR", "1d"): list(bars)}
    marked: list[tuple[str, str, str | None]] = []

    with patch.object(supervisor, "_thread_db", return_value=MagicMock()), \
         patch.object(store, "mark_webhook_signal", side_effect=lambda db, sid, st, err=None: marked.append((sid, st, err))):
        with tenant.use_tenant(tenant.TenantCtx(user_id="wh_u", cfg=cfg, db_path=dbp, live=False, exchange="coindcx")):
            try:
                audit.init()
                eng = engine.Engine(cfg, client=client)
                supervisor._process_webhook_signals(
                    eng, "coindcx",
                    [{"id": "sig_buy", "market": "I-BTC_INR", "action": "buy", "created_at": int(time.time())}],
                    shared,
                )
                qty_after_buy, _ = audit.get_position("webhook_tv", "I-BTC_INR")
                assert qty_after_buy > 0, f"expected open position after webhook buy, got {qty_after_buy}"
                supervisor._process_webhook_signals(
                    eng, "coindcx",
                    [{"id": "sig_sell", "market": "I-BTC_INR", "action": "sell", "created_at": int(time.time())}],
                    shared,
                )
                qty_after_sell, _ = audit.get_position("webhook_tv", "I-BTC_INR")
                assert qty_after_sell == 0.0, f"expected flat after webhook sell, got {qty_after_sell}"
            finally:
                audit.close_tenant_db(dbp)
    assert marked == [("sig_buy", "executed", None), ("sig_sell", "executed", None)], marked


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="strattice_scale_test_") as td:
        tmp = Path(td)
        test_tenant_ctx_isolation(tmp)
        test_tenant_pool_lru_eviction(tmp)
        test_hold_signal_deduplication(tmp)
        test_batch_param_caps()
        test_active_users_sharding()
        test_gateway_sql_error_raises_runtime_error_without_retry()
        test_active_users_unreadable_creds_dry_vs_live()
        test_zero_key_practice_mode_and_btc_filter_toggle()
        test_webhook_signal_execution(tmp)
    print("scale unit tests OK")


if __name__ == "__main__":
    main()
