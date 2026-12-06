"""Local 1,500-active-user worker scale load test.

Starts in-process mock D1 Gateway (/query + /batch over isolated temp SQLite)
and mock Exchange HTTP server (CoinDCX + Binance endpoints), seeds 1,500
active users (~3,000 strategy sleeves), runs cold + warm supervisor ticks,
and asserts wall-clock latency, RSS memory, SQLite FD cap, and API/D1 budgets.
"""
from __future__ import annotations

import base64
import ctypes
import http.server
import json
import os
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.parse
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
WORKER_DIR = REPO / "strattice" / "worker"
SCHEMA_PATH = REPO / "strattice" / "db" / "schema.sql"
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(WORKER_DIR))

os.environ["ENCRYPTION_MASTER_KEY"] = base64.b64encode(b"loadtest_key_32bytes_padding_000").decode()
os.environ["SUPERVISOR_MODE"] = "inproc"
os.environ["MAX_WORKERS"] = "16"
os.environ["SQLITE_POOL_SIZE"] = "64"

from bot import audit, binance_client, client  # noqa: E402
import crypto  # noqa: E402
import store  # noqa: E402
import supervisor  # noqa: E402


COINDCX_PAIRS = [
    ("I-BTC_INR", "BTC", "INR", 5_500_000.0),
    ("I-ETH_INR", "ETH", "INR", 260_000.0),
    ("I-SOL_INR", "SOL", "INR", 14_500.0),
    ("I-XRP_INR", "XRP", "INR", 190.0),
    ("I-BNB_INR", "BNB", "INR", 54_000.0),
    ("I-DOGE_INR", "DOGE", "INR", 24.0),
]
BINANCE_PAIRS = [
    ("B-BTC_USDT", "BTCUSDT", "BTC", "USDT", 65_000.0),
    ("B-ETH_USDT", "ETHUSDT", "ETH", "USDT", 3_100.0),
    ("B-SOL_USDT", "SOLUSDT", "SOL", "USDT", 170.0),
    ("B-XRP_USDT", "XRPUSDT", "XRP", "USDT", 2.2),
    ("B-BNB_USDT", "BNBUSDT", "BNB", "USDT", 630.0),
    ("B-DOGE_USDT", "DOGEUSDT", "DOGE", "USDT", 0.28),
]
TEMPLATES = ["bb_breakout", "donchian_trend", "tsmom", "momentum", "squeeze_breakout", "supertrend_breakout"]


def _rss_mb() -> float:
    if os.name == "nt":
        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", ctypes.c_ulong),
                ("PageFaultCount", ctypes.c_ulong),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        pmc = PROCESS_MEMORY_COUNTERS()
        pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.GetCurrentProcess.restype = ctypes.c_void_p
        k32.K32GetProcessMemoryInfo.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong]
        k32.K32GetProcessMemoryInfo.restype = ctypes.c_int
        h = k32.GetCurrentProcess()
        if k32.K32GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb):
            return pmc.PeakWorkingSetSize / (1024 * 1024)
        return 0.0
    import resource
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return rss / (1024 * 1024) if sys.platform == "darwin" else rss / 1024.0


def _make_bars(base_price: float, count: int = 260, newest_first: bool = False) -> list:
    bar_ms = 86_400_000
    now_ms = int(time.time() * 1000)
    cur_bar = (now_ms // bar_ms) * bar_ms
    start = cur_bar - (count - 1) * bar_ms
    bars = []
    for i in range(count):
        # Gentle deterministic sine-like fluctuation keeping closed bars within normal ATR bands.
        wiggle = 1.0 + 0.008 * ((i % 9) - 4) / 4.0
        px = round(base_price * wiggle, 6)
        bars.append({
            "time": start + i * bar_ms,
            "open": px,
            "high": round(px * 1.01, 6),
            "low": round(px * 0.99, 6),
            "close": px,
            "volume": 1000.0 + i,
        })
    return list(reversed(bars)) if newest_first else bars


class _PhaseCounter:
    def __init__(self):
        self.lock = threading.Lock()
        self.phase = "init"
        self.d1_http: dict[str, int] = {}
        self.d1_sql: dict[str, int] = {}
        self.ex_http: dict[str, int] = {}

    def set_phase(self, p: str) -> None:
        with self.lock:
            self.phase = p

    def inc_d1(self, n_sql: int = 1) -> None:
        with self.lock:
            self.d1_http[self.phase] = self.d1_http.get(self.phase, 0) + 1
            self.d1_sql[self.phase] = self.d1_sql.get(self.phase, 0) + n_sql

    def inc_ex(self) -> None:
        with self.lock:
            self.ex_http[self.phase] = self.ex_http.get(self.phase, 0) + 1


def _seed_d1(db_path: Path, n_users: int = 1500) -> None:
    con = sqlite3.connect(db_path)
    con.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
    now_s = int(time.time())
    future = now_s + 30 * 86400
    ak_enc = crypto.encrypt("loadtest_api_key")
    sk_enc = crypto.encrypt("loadtest_secret_key")

    user_rows = []
    sub_rows = []
    cred_rows = []
    bot_rows = []
    pref_rows = []
    strat_rows = []

    for i in range(n_users):
        uid = f"lt_user_{i:05d}"
        is_binance = (i % 3 == 0)
        ex = "binance" if is_binance else "coindcx"
        tier = "max" if i % 5 == 0 else ("pro" if i % 2 == 0 else "free")
        user_rows.append((uid, f"Load User {i}", f"user{i}@loadtest.local", 1, now_s, now_s))
        sub_rows.append((uid, tier, "active", future))
        cred_rows.append((uid, ak_enc, sk_enc, ex))
        bot_rows.append((uid, 1, 0))
        pref_rows.append((uid, 1 if is_binance else 0))

        pairs = BINANCE_PAIRS if is_binance else COINDCX_PAIRS
        n_strats = 3 if tier == "max" else 2
        for j in range(n_strats):
            tpl = TEMPLATES[(i + j) % len(TEMPLATES)]
            pair = pairs[(i + j) % len(pairs)][0]
            strat_rows.append((
                f"s_{i}_{j}", uid, tpl, pair, None, 1, round(1.0 / n_strats, 4), j,
            ))

    con.executemany(
        "INSERT INTO user(id, name, email, emailVerified, createdAt, updatedAt) VALUES (?,?,?,?,?,?)",
        user_rows,
    )
    con.executemany(
        "INSERT INTO subscriptions(user_id, tier, status, period_end) VALUES (?,?,?,?)",
        sub_rows,
    )
    con.executemany(
        "INSERT INTO exchange_credentials(user_id, api_key_enc, secret_enc, exchange) VALUES (?,?,?,?)",
        cred_rows,
    )
    con.executemany(
        "INSERT INTO bot_state(user_id, active, live) VALUES (?,?,?)",
        bot_rows,
    )
    con.executemany(
        "INSERT INTO notification_prefs(user_id, allow_shorting) VALUES (?,?)",
        pref_rows,
    )
    con.executemany(
        "INSERT INTO user_strategies(id, user_id, template, market, params, enabled, weight, position) VALUES (?,?,?,?,?,?,?,?)",
        strat_rows,
    )
    con.commit()
    con.close()


def _start_servers(d1_db: Path, counter: _PhaseCounter):
    d1_con = sqlite3.connect(d1_db, check_same_thread=False)
    d1_con.row_factory = sqlite3.Row
    d1_lock = threading.Lock()
    token = "lt-gateway-token"

    def exec_sql(sql: str, params: list) -> list[dict]:
        with d1_lock:
            cur = d1_con.execute(sql, params)
            rows = [dict(r) for r in cur.fetchall()] if cur.description else []
            d1_con.commit()
            return rows

    class D1Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            if self.headers.get("Authorization") != f"Bearer {token}":
                self.send_response(401)
                self.end_headers()
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length) or b"{}")
            if self.path == "/query":
                counter.inc_d1(1)
                rows = exec_sql(body["sql"], body.get("params") or [])
                out = json.dumps({"success": True, "results": rows}).encode()
            elif self.path == "/batch":
                stmts = body.get("statements") or []
                counter.inc_d1(len(stmts))
                res = [exec_sql(s["sql"], s.get("params") or []) for s in stmts]
                out = json.dumps({"success": True, "results": res}).encode()
            else:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)

        def log_message(self, format, *args):  # noqa: A002
            return

    cdx_markets = [
        {
            "pair": p,
            "target_currency_short_name": base,
            "base_currency_short_name": quote,
            "target_currency_precision": 6,
            "min_quantity": 0.0001,
            "min_notional": 100.0,
        }
        for p, base, quote, _ in COINDCX_PAIRS
    ]
    cdx_bars = {p: _make_bars(px, 260, newest_first=True) for p, _, _, px in COINDCX_PAIRS}
    bin_info = {
        "symbols": [
            {
                "symbol": sym,
                "status": "TRADING",
                "baseAsset": base,
                "quoteAsset": quote,
                "filters": [
                    {"filterType": "LOT_SIZE", "stepSize": "0.0001", "minQty": "0.0001"},
                    {"filterType": "NOTIONAL", "minNotional": "5.0"},
                ],
            }
            for _, sym, base, quote, _ in BINANCE_PAIRS
        ]
    }
    bin_bars = {
        sym: [
            [b["time"], str(b["open"]), str(b["high"]), str(b["low"]), str(b["close"]), str(b["volume"])]
            for b in _make_bars(px, 260, newest_first=False)
        ]
        for _, sym, _, _, px in BINANCE_PAIRS
    }

    class ExHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            counter.inc_ex()
            parsed = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            if parsed.path == "/exchange/v1/markets_details":
                payload = cdx_markets
            elif parsed.path == "/market_data/candles":
                pair = qs.get("pair", ["I-BTC_INR"])[0]
                limit = int(qs.get("limit", ["260"])[0])
                payload = cdx_bars.get(pair, [])[:limit]
            elif parsed.path == "/api/v3/exchangeInfo":
                payload = bin_info
            elif parsed.path == "/api/v3/klines":
                sym = qs.get("symbol", ["BTCUSDT"])[0]
                limit = int(qs.get("limit", ["260"])[0])
                payload = bin_bars.get(sym, [])[-limit:]
            else:
                self.send_response(404)
                self.end_headers()
                return
            out = json.dumps(payload).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)

        def log_message(self, format, *args):  # noqa: A002
            return

    d1_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), D1Handler)
    ex_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), ExHandler)
    threading.Thread(target=d1_srv.serve_forever, daemon=True).start()
    threading.Thread(target=ex_srv.serve_forever, daemon=True).start()
    return d1_srv, ex_srv, token, d1_con


def main() -> None:
    n_users = int(os.getenv("LOADTEST_USERS", "1500"))
    with tempfile.TemporaryDirectory(prefix="strattice_worker_lt_", ignore_cleanup_errors=True) as td:
        tmp = Path(td)
        d1_db = tmp / "mock_d1.db"
        _seed_d1(d1_db, n_users=n_users)
        counter = _PhaseCounter()
        d1_srv, ex_srv, gw_token, d1_con = _start_servers(d1_db, counter)
        d1_url = f"http://127.0.0.1:{d1_srv.server_port}"
        ex_url = f"http://127.0.0.1:{ex_srv.server_port}"

        os.environ["D1_GATEWAY_URL"] = d1_url
        os.environ["D1_GATEWAY_TOKEN"] = gw_token
        supervisor.USERS_DIR = tmp / "users"
        supervisor._engines.clear()
        supervisor._public_clients.clear()
        supervisor._live_clients.clear()
        client.API = ex_url
        client.PUBLIC = ex_url
        binance_client.API = ex_url
        binance_client.PUBLIC_HOSTS = (ex_url,)

        conn = store.connect()
        try:
            # Cold cycle (hydrates missing files/tables + initializes engines + publishes).
            counter.set_phase("cold")
            t0 = time.perf_counter()
            supervisor._tick(conn)
            cold_s = time.perf_counter() - t0
            cold_rss = _rss_mb()

            # Two warm cycles (steady-state polling cadence).
            counter.set_phase("warm_1")
            t1 = time.perf_counter()
            supervisor._tick(conn)
            warm1_s = time.perf_counter() - t1

            counter.set_phase("warm_2")
            t2 = time.perf_counter()
            supervisor._tick(conn)
            warm2_s = time.perf_counter() - t2
            peak_rss = _rss_mb()

            open_fds = audit._tenant_pool.open_count()
            err_rows = d1_con.execute(
                "SELECT count(*) FROM bot_state WHERE last_error IS NOT NULL AND last_error != ''"
            ).fetchone()[0]
            hb_rows = d1_con.execute("SELECT count(*) FROM bot_state WHERE last_heartbeat IS NOT NULL").fetchone()[0]

            metrics = {
                "users": n_users,
                "engines_active": supervisor._engine_count(),
                "heartbeats_recorded": hb_rows,
                "user_errors": err_rows,
                "cold_tick_s": round(cold_s, 3),
                "warm1_tick_s": round(warm1_s, 3),
                "warm2_tick_s": round(warm2_s, 3),
                "cold_rss_mb": round(cold_rss, 1),
                "peak_rss_mb": round(peak_rss, 1),
                "sqlite_open_fds": open_fds,
                "d1_http_calls": counter.d1_http,
                "d1_sql_stmts": counter.d1_sql,
                "exchange_http_calls": counter.ex_http,
            }
            print("WORKER_LOADTEST_METRICS=" + json.dumps(metrics))

            assert metrics["engines_active"] == n_users, f"expected {n_users} engines"
            assert hb_rows == n_users, f"expected {n_users} heartbeats, got {hb_rows}"
            assert err_rows == 0, f"expected 0 user errors, got {err_rows}"
            assert warm1_s < 15.0 and warm2_s < 15.0, f"warm tick too slow: {warm1_s:.2f}s / {warm2_s:.2f}s"
            assert 0 < peak_rss < 512.0, f"RSS invalid or exceeded 512 MB: {peak_rss:.1f} MB"
            assert open_fds <= 64, f"SQLite pool open_count exceeded 64: {open_fds}"
            assert counter.ex_http.get("warm_1", 0) <= 30, f"warm_1 exchange calls too high: {counter.ex_http}"
            assert counter.ex_http.get("warm_2", 0) <= 30, f"warm_2 exchange calls too high: {counter.ex_http}"
            assert counter.d1_http.get("warm_1", 0) <= 20, f"warm_1 D1 calls too high: {counter.d1_http}"
            assert counter.d1_http.get("warm_2", 0) <= 20, f"warm_2 D1 calls too high: {counter.d1_http}"
            print("worker loadtest PASSED")
        finally:
            supervisor._stop_all()
            audit._tenant_pool.close_all()
            if supervisor._pool is not None:
                supervisor._pool.shutdown(wait=True)
                supervisor._pool = None
            conn.close()
            d1_srv.shutdown()
            ex_srv.shutdown()
            d1_con.close()


if __name__ == "__main__":
    main()
