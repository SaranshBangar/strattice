"""Multi-tenant supervisor: one `python -m bot.engine` subprocess per active user.

Reads desired state from Cloudflare D1 (via store.py), generates per-user config.yaml
(via config_gen.py), hydrates/projects per-user SQLite state back to D1 (so ephemeral
containers such as Vercel Daemons survive restarts/redeploys with zero position loss),
and coordinates single-leader ownership via a D1 lease.

Run:  CF_ACCOUNT_ID=... CF_D1_DATABASE_ID=... CF_API_TOKEN=... ENCRYPTION_MASTER_KEY=... python -u strattice/worker/supervisor.py
"""
from __future__ import annotations

import hashlib
import http.server
import json
import os
import re
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

import requests
import yaml
from dotenv import load_dotenv

import config_gen
import entitlements
import store

REPO = Path(__file__).resolve().parents[2]   # strattice/worker -> strattice -> repo root
sys.path.insert(0, str(REPO))  # so `bot.*` (repo-root package) is importable below
from bot.client import ExchangeError, make_client, signed_proxies_from_env  # noqa: E402
from bot.reliability import register_secrets, scrub  # noqa: E402

USERS_DIR = REPO / "data" / "users"
load_dotenv(REPO / "strattice" / ".env")
load_dotenv(REPO / ".env")  # fall back to repo .env if present
POLL = max(10, int(os.getenv("SUPERVISOR_POLL", "60")))
HEALTHZ_PORT = int(os.getenv("HEALTHZ_PORT", "8080"))
_EXCHANGE_NAME = {"coindcx": "CoinDCX", "binance": "Binance"}
_UID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_OWNER_ID = f"{socket.gethostname()}-{os.getpid()}-{uuid.uuid4().hex[:8]}"

_SAFE_CHILD_ENV_KEYS = (
    "PATH", "HOME", "USER", "LANG", "LC_ALL", "TZ",
    "PYTHONUTF8", "PYTHONIOENCODING", "PYTHONUNBUFFERED", "PYTHONPATH",
    "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
    "EXCHANGE_PROXY_URL",
    "SYSTEMROOT", "COMSPEC", "TEMP", "TMP", "WINDIR",
)

_shutdown = threading.Event()
_last_loop_ok = time.monotonic()
_holding_lease = False
_seq_initialized = False


def _validate_uid(uid: str) -> Path:
    if not isinstance(uid, str) or not _UID_RE.match(uid):
        raise ValueError(f"invalid user_id format: {uid!r}")
    base = USERS_DIR.resolve()
    target = (USERS_DIR / uid).resolve()
    if not target.is_relative_to(base) or target == base:
        raise ValueError(f"user_id escapes USERS_DIR: {uid!r}")
    return target


def cred_error_msg(exchange: str) -> str:
    return (f"{_EXCHANGE_NAME.get(exchange, exchange)} API keys look invalid, expired, or "
            "disabled - update them in Account to resume live trading.")


def _starting_equity(exchange: str | None) -> float:
    """DRY_RUN paper-wallet baseline, in the exchange's quote currency (config_gen)."""
    return config_gen.EXCHANGE_PROFILE[config_gen.normalize_exchange(exchange)][
        "starting_equity"]


_procs: dict[str, dict] = {}  # uid -> {"proc": Popen, "hash": str, "live": bool, "held": bool}
_live_clients: dict[tuple[str, str, str], object] = {}  # (uid, exchange, cred_fp) -> client

_CRASH_WINDOW = 600.0
_CRASH_LIMIT = 5
_CRASH_BACKOFF0 = 120.0
_CRASH_BACKOFF_MAX = 1800.0
_crash: dict[str, dict] = {}


def _crash_note_exit(uid: str) -> None:
    now = time.monotonic()
    st = _crash.setdefault(uid, {"exits": [], "until": 0.0, "backoff": _CRASH_BACKOFF0})
    st["exits"] = [t for t in st["exits"] if now - t < _CRASH_WINDOW] + [now]
    if len(st["exits"]) >= _CRASH_LIMIT:
        st["until"] = now + st["backoff"]
        print(f"[supervisor] engine for {uid} crash-looping "
              f"({len(st['exits'])} exits in {_CRASH_WINDOW:.0f}s) - holding respawn "
              f"{st['backoff']:.0f}s", file=sys.stderr)
        st["backoff"] = min(st["backoff"] * 2, _CRASH_BACKOFF_MAX)
        st["exits"] = []


def _crash_holding(uid: str) -> float:
    st = _crash.get(uid)
    if not st:
        return 0.0
    return max(0.0, st["until"] - time.monotonic())


def _crash_reset(uid: str) -> None:
    _crash.pop(uid, None)


def _harden_perms(user_dir: Path) -> None:
    if os.name != "posix":
        return
    try:
        os.chmod(user_dir, 0o700)
        for f in user_dir.iterdir():
            if f.is_file():
                os.chmod(f, 0o600)
    except OSError as e:
        print(f"[supervisor] perms hardening failed for {user_dir}: {e}", file=sys.stderr)


def _check_env_perms() -> None:
    if os.name != "posix":
        return
    for p in (REPO / ".env", REPO / "strattice" / ".env"):
        try:
            if p.exists() and (p.stat().st_mode & 0o077):
                print(f"[supervisor] WARNING: {p} is group/other-readable - run: "
                      f"chmod 600 {p}", file=sys.stderr)
        except OSError:
            pass


_thread_local = threading.local()


def _thread_db() -> store.D1:
    db = getattr(_thread_local, "db", None)
    if db is None:
        db = store.connect()
        _thread_local.db = db
    return db


def _kill_rel(uid: str) -> str:
    return f"data/users/{uid}/KILL"


def _effective_live(u: dict) -> bool:
    if not u.get("live"):
        return False
    if entitlements.is_pricing_enforced() and not entitlements.is_pro_tier(u.get("tier")):
        return False
    return True


def _build_child_env(u: dict, cfg_path: Path, db: Path, log: Path,
                     suppress_start_alert: bool = False) -> dict[str, str]:
    """Build a strict allowlisted child environment (never leaks supervisor secrets)."""
    env: dict[str, str] = {}
    for k in _SAFE_CHILD_ENV_KEYS:
        val = os.environ.get(k)
        if val is not None:
            env[k] = val
    env["BOT_NO_DOTENV"] = "1"
    env["PYTHONUNBUFFERED"] = "1"
    env["CONFIG_PATH"] = str(cfg_path)
    env["BOT_DB_PATH"] = str(db)
    env["BOT_LOG_PATH"] = str(log)
    prefix = "BINANCE" if u.get("exchange") == "binance" else "COINDCX"
    env[f"{prefix}_API_KEY"] = u["api_key"]
    env[f"{prefix}_SECRET_KEY"] = u["secret"]
    if suppress_start_alert:
        env["BOT_SUPPRESS_START_ALERT"] = "1"
    if _effective_live(u):
        env["DRY_RUN"] = "false"
        env["LIVE_TRADING_CONFIRM"] = "I_UNDERSTAND_LIVE_TRADING"
    else:
        env["DRY_RUN"] = "true"
    return env


def _spawn(u: dict, cfg_path: Path, db: Path, log: Path,
           suppress_start_alert: bool = False) -> subprocess.Popen:
    env = _build_child_env(u, cfg_path, db, log, suppress_start_alert=suppress_start_alert)
    return subprocess.Popen([sys.executable, "-m", "bot.engine"], cwd=str(REPO), env=env)


def _stop(proc: subprocess.Popen, deadline_s: float = 10.0) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=max(0.1, deadline_s))
    except subprocess.TimeoutExpired:
        proc.kill()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass


def _stop_all(grace_s: float = 15.0) -> None:
    """Stop every managed engine in parallel so graceful shutdown fits Vercel's SIGTERM window."""
    entries = [(_procs.pop(uid)["proc"]) for uid in list(_procs)]
    running = [p for p in entries if p.poll() is None]
    if not running:
        return
    for p in running:
        try:
            p.terminate()
        except OSError:
            pass
    deadline = time.monotonic() + grace_s
    for p in running:
        rem = max(0.05, deadline - time.monotonic())
        try:
            p.wait(timeout=rem)
        except subprocess.TimeoutExpired:
            p.kill()
    for p in running:
        if p.poll() is None:
            try:
                p.wait(timeout=2)
            except subprocess.TimeoutExpired:
                pass


_price_clients: dict[str, object] = {}
_PRICE_TTL = 20.0
_price_cache: dict[tuple[str, str], tuple[float | None, float]] = {}
_price_lock = threading.Lock()


def _mark_price(pair: str, exchange: str = "coindcx") -> float | None:
    key = (exchange, pair)
    now = time.monotonic()
    with _price_lock:
        hit = _price_cache.get(key)
        if hit is not None and now - hit[1] < _PRICE_TTL:
            return hit[0]
        client = _price_clients.get(exchange)
        if client is None:
            client = _price_clients[exchange] = make_client(exchange, key="", secret="")
    price = None
    for interval in ("1m", "15m", "1d"):
        try:
            bars = client.candles(pair, interval, limit=1)
            if bars:
                price = float(bars[-1]["close"])
                break
        except Exception as e:
            print(f"[supervisor] mark price fetch failed for {pair} @ {interval}: {scrub(str(e))}",
                  file=sys.stderr)
    with _price_lock:
        _price_cache[key] = (price, time.monotonic())
    return price


def _prefetch_mark_prices(items: list[tuple[str, Path, dict, str]]) -> None:
    """Warm mark-price cache once per unique (exchange, market) on the main thread
    before the publish pool runs, preventing concurrent Session races and request stampedes."""
    pairs: set[tuple[str, str]] = set()
    for _, db, u, _ in items:
        if not db.exists():
            continue
        ex = u.get("exchange") or "coindcx"
        try:
            con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=3)
            try:
                for (mkt,) in con.execute("select distinct market from positions where qty != 0"):
                    pairs.add((ex, mkt))
            finally:
                con.close()
        except Exception:
            pass
    for ex, mkt in pairs:
        _mark_price(mkt, ex)


def _unrealized_pnl(pos: list[dict], exchange: str = "coindcx") -> float:
    total = 0.0
    unpriced: list[str] = []
    for p in pos:
        mark = _mark_price(p["market"], exchange)
        if mark is None:
            unpriced.append(p["market"])
            continue
        total += p["qty"] * (mark - p["avg_price"])
    if unpriced:
        print(f"[supervisor] unrealized P&L: could not price {unpriced} - counted as 0 "
              f"this cycle", file=sys.stderr)
    return total


_live_clients_lock = threading.Lock()


def _live_client_for(u: dict, cred_fp: str):
    ex = u.get("exchange") or "coindcx"
    ckey = (u["user_id"], ex, cred_fp)
    with _live_clients_lock:
        c = _live_clients.get(ckey)
        if c is None:
            # Prune stale clients for same user if keys or exchange changed
            for old_k in [k for k in _live_clients if k[0] == u["user_id"]]:
                old = _live_clients.pop(old_k, None)
                http = getattr(old, "_http", None)
                if http is not None:
                    try:
                        http.close()
                    except Exception:
                        pass
            c = _live_clients[ckey] = make_client(ex, key=u["api_key"], secret=u["secret"])
        return c


def _live_book(u: dict, quote: str, car: float, cred_fp: str) -> tuple[float | None, str | None]:
    ex = u.get("exchange") or "coindcx"
    try:
        client = _live_client_for(u, cred_fp)
        return client.free_balance(quote) + car, None
    except Exception as e:
        print(f"[supervisor] live balance fetch failed for {u['user_id'][:8]}: {scrub(str(e))}",
              file=sys.stderr)
        msg = str(e)
        if isinstance(e, ExchangeError):
            if msg.startswith(("401", "403")):
                return None, cred_error_msg(ex)
            if msg.startswith("451"):
                return None, "Binance API geo-blocked from current server region — contact support."
        return None, None


def _project(db: Path, u: dict, quote: str,
             cred_fp: str) -> tuple[list[dict], list[dict], dict, dict[str, float] | None, str | None]:
    """Read a user's engine SQLite (read-only) into (trades, positions, equity, meta, cred_error)."""
    live = _effective_live(u)
    mode_dry = 0 if live else 1
    if not db.exists():
        book, cred_error = _live_book(u, quote, 0.0, cred_fp) if live else (None, None)
        eq = book if book is not None else _starting_equity(u.get("exchange"))
        return [], [], {"equity": eq, "free": eq, "unrealized_pnl": 0.0,
                        "realized_today": 0.0, "trades_today": 0}, None, cred_error
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=5)
    con.row_factory = sqlite3.Row
    try:
        orders = con.execute(
            """select client_order_id,strategy,market,side,qty,price,notional,status,
                      dry_run,realized_pnl,tds,ts from orders
               where dry_run=? order by ts desc limit 200""",
            (mode_dry,),
        ).fetchall()
        trades = [{
            "coid": o["client_order_id"], "strategy": o["strategy"], "market": o["market"],
            "side": o["side"], "qty": o["qty"], "price": o["price"], "notional": o["notional"],
            "status": o["status"], "dry_run": bool(o["dry_run"]),
            "pnl": o["realized_pnl"], "tds": o["tds"], "ts": o["ts"],
        } for o in orders]
        pos = [dict(p) for p in con.execute(
            "select strategy,market,qty,avg_price,peak_price,entry_ts from positions where qty != 0"
        ).fetchall()]
        meta = {r["key"]: float(r["value"]) for r in con.execute("select key, value from meta")}
        agg = con.execute(
            "select coalesce(sum(realized_pnl),0) pnl, coalesce(sum(tds),0) tds "
            "from orders where status in ('placed','dry_run') and dry_run=?",
            (mode_dry,),
        ).fetchone()
        total_realized = agg["pnl"]
        total_tds = agg["tds"]
        car = con.execute(
            "select coalesce(sum(abs(qty)*avg_price),0) v from positions").fetchone()["v"]
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        today = con.execute(
            """select count(*) n, coalesce(sum(realized_pnl),0) p from orders
               where status in ('placed','dry_run') and dry_run=? and substr(ts,1,10)=?""",
            (mode_dry, day),
        ).fetchone()
        book, cred_error = _live_book(u, quote, car, cred_fp) if live else (None, None)
        raw_equity = (
            book
            if book is not None
            else (_starting_equity(u.get("exchange")) + total_realized - total_tds)
        )
        book_equity = raw_equity - car
        equity = {"equity": book_equity, "free": book_equity,
                  "unrealized_pnl": _unrealized_pnl(pos, u.get("exchange") or "coindcx"),
                  "realized_today": today["p"], "trades_today": today["n"]}
        if pos:
            print(f"[supervisor] {u['user_id'][:8]} book_equity={book_equity:.2f} "
                  f"unrealized={equity['unrealized_pnl']:.2f} car={car:.2f} "
                  f"positions={[p['market'] for p in pos]}", file=sys.stderr)
        return trades, [{
            "strategy": p["strategy"], "market": p["market"],
            "qty": p["qty"], "avg_price": p["avg_price"],
            "peak_price": float(p.get("peak_price") or p["avg_price"]),
            "entry_ts": int(p.get("entry_ts") or 0),
        } for p in pos], equity, meta, cred_error
    finally:
        con.close()


def _publish_one(uid: str, db: Path, u: dict, quote: str, cred_fp: str) -> tuple[str, Exception | None]:
    try:
        live = _effective_live(u)
        db_client = _thread_db()
        trades, positions, equity, meta, cred_error = _project(db, u, quote, cred_fp)
        store.publish(db_client, uid, trades, positions, equity, meta=meta, live=live)
        entry = _procs.get(uid)
        rc = entry["proc"].poll() if entry else None
        if entry and rc is not None and entry.get("held"):
            hold = _crash_holding(uid)
            err = (f"engine crash-looping (rc={rc}); respawn held for ~{hold:.0f}s "
                   "- check the bot log")
        elif entry and rc is not None:
            err = f"engine exited rc={rc}"
        else:
            err = cred_error
        store.heartbeat(db_client, uid, err)
        return uid, None
    except Exception as e:
        return uid, e


_last_publish_args: list[tuple[str, Path, dict, str, str]] = []
_pool: ThreadPoolExecutor | None = None


def _get_pool() -> ThreadPoolExecutor:
    global _pool
    if _pool is None:
        _pool = ThreadPoolExecutor(max_workers=8)
    return _pool


def _flush_publish(conn, items: list[tuple[str, Path, dict, str, str]]) -> None:
    if not items:
        return
    _prefetch_mark_prices(items)
    pool = _get_pool()
    futures = [pool.submit(_publish_one, uid, db, u, quote, cred_fp)
               for uid, db, u, quote, cred_fp in items]
    for fut in as_completed(futures):
        uid, err = fut.result()
        if err is not None:
            print(f"[supervisor] publish error for {uid[:8]}: {scrub(str(err))}", file=sys.stderr)
            try:
                store.heartbeat(conn, uid, "Sync error — retrying on next poll.")
            except Exception:
                pass


def _reconcile(conn) -> None:
    global _last_publish_args
    users = store.active_users(conn)
    desired = set()
    to_publish: list[tuple[str, Path, dict, str, str]] = []
    for u in users:
        uid = u["user_id"]
        try:
            d = _validate_uid(uid)
        except ValueError as e:
            print(f"[supervisor] skipping unsafe user_id: {e}", file=sys.stderr)
            continue
        desired.add(uid)
        cfg = config_gen.build_config(
            u["tier"],
            u["strategies"],
            kill_switch_file=_kill_rel(uid),
            exchange=u.get("exchange"),
            allow_shorting=bool(u.get("allow_shorting", True)),
        )
        effective_live = _effective_live(u)
        db_name = "bot_live.db" if effective_live else "bot_dry.db"
        cfg_path, db, log = d / "config.yaml", d / db_name, d / "bot.log"
        dumped = yaml.safe_dump(cfg, sort_keys=False)
        config_gen.write_config(cfg_path, cfg, dumped)
        cred_fp = hashlib.sha256(f"{u['api_key']}:{u['secret']}".encode()).hexdigest()
        h = hashlib.sha256((dumped + str(effective_live) + cred_fp).encode()).hexdigest()

        # Ephemeral-disk durability: restore mode-specific bot DB from D1 BEFORE spawning engine.
        if not db.exists():
            try:
                store.hydrate_user_db(conn, uid, db, live=effective_live)
            except Exception as e:
                print(f"[supervisor] hydration failed for {uid[:8]}: {scrub(str(e))}", file=sys.stderr)
                continue
        else:
            store.mark_user_ready(uid, live=effective_live)

        cur = _procs.get(uid)
        alive = bool(cur) and cur["proc"].poll() is None
        changed = bool(cur) and cur["hash"] != h
        if changed:
            _crash_reset(uid)
        if not alive or changed:
            respawn = True
            if cur and not alive and not changed:
                if _crash_holding(uid) > 0:
                    respawn = False
                else:
                    _crash_note_exit(uid)
                    respawn = _crash_holding(uid) == 0
            if respawn:
                config_only = bool(cur) and alive and cur.get("live") == effective_live
                if cur:
                    _stop(cur["proc"])
                _procs[uid] = {
                    "proc": _spawn(u, cfg_path, db, log, suppress_start_alert=config_only),
                    "hash": h,
                    "live": effective_live,
                    "held": False,
                }
                print(f"[supervisor] (re)started engine for {uid} (exchange={cfg['exchange']} "
                      f"tier={u['tier']} live={effective_live} quiet_start={config_only})")
            else:
                cur["held"] = True

        _harden_perms(d)
        to_publish.append((uid, db, u, cfg["quote_currency"], cred_fp))

    _last_publish_args = to_publish
    _flush_publish(conn, to_publish)

    for uid in list(_procs):
        if uid not in desired:
            _stop(_procs.pop(uid)["proc"])
            _crash_reset(uid)
            store.reset_user_cache(uid)
            with _live_clients_lock:
                for k in [k for k in _live_clients if k[0] == uid]:
                    _live_clients.pop(k, None)
            print(f"[supervisor] stopped engine for {uid} (deactivated)")

    # Purge local ephemeral state if any user directory belongs to a deleted user.
    if USERS_DIR.exists():
        try:
            existing_rows = conn.query("select id from user")
            all_user_ids = {r["id"] for r in existing_rows}
            for entry in USERS_DIR.iterdir():
                if entry.is_dir() and entry.name not in all_user_ids:
                    shutil.rmtree(entry, ignore_errors=True)
                    print(f"[supervisor] purged deleted user dir {entry.name[:8]}")
        except Exception:
            pass


_applied_restart_seq = 0


def _tick(conn) -> None:
    global _applied_restart_seq, _seq_initialized
    control = store.read_control(conn)
    if not _seq_initialized:
        _applied_restart_seq = control["applied_restart_seq"]
        _seq_initialized = True
    if control["desired_state"] == "paused":
        if _procs:
            _stop_all()
            print("[supervisor] paused by admin - stopped all engines")
        store.write_status(conn, "paused", 0, _applied_restart_seq)
        return
    if control["restart_seq"] != _applied_restart_seq:
        _stop_all()
        _applied_restart_seq = control["restart_seq"]
        print(f"[supervisor] restart requested (seq={_applied_restart_seq}) - recycling all engines")
    _reconcile(conn)
    live_engines = sum(1 for e in _procs.values() if e["proc"].poll() is None)
    store.write_status(conn, "running", live_engines, _applied_restart_seq)


def _start_healthz() -> http.server.ThreadingHTTPServer:
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            if self.path != "/healthz":
                self.send_response(404)
                self.end_headers()
                return
            age = time.monotonic() - _last_loop_ok
            max_age = max(240.0, POLL * 4.0)
            healthy = age < max_age and not _shutdown.is_set()
            body = json.dumps({
                "ok": healthy,
                "age_s": round(age, 1),
                "lease": _holding_lease,
                "engines": sum(1 for e in _procs.values() if e["proc"].poll() is None),
            }).encode()
            self.send_response(200 if healthy else 503)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format, *args):  # noqa: A002
            return

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", HEALTHZ_PORT), Handler)
    t = threading.Thread(target=srv.serve_forever, name="healthz", daemon=True)
    t.start()
    return srv


def _check_binance_geo() -> None:
    try:
        r = requests.get("https://api.binance.com/api/v3/time", timeout=5)
        if r.status_code == 451:
            print("[supervisor] WARNING: Binance api.binance.com returned HTTP 451 (geo-blocked "
                  "in this region). Live Binance orders will fail; move daemon region.",
                  file=sys.stderr)
        else:
            print(f"[supervisor] Binance connectivity check: HTTP {r.status_code}")
    except Exception as e:
        print(f"[supervisor] Binance connectivity check error: {e}", file=sys.stderr)


def main() -> None:
    global _last_loop_ok, _holding_lease
    if os.name == "posix":
        os.umask(0o077)
    register_secrets(
        os.getenv("CF_API_TOKEN", ""),
        os.getenv("ENCRYPTION_MASTER_KEY", ""),
        os.getenv("ENCRYPTION_MASTER_KEY_PREVIOUS", ""),
        os.getenv("INTERNAL_API_KEY", ""),
    )
    signed_proxies_from_env()
    _check_env_perms()
    signal.signal(signal.SIGTERM, lambda *_: _shutdown.set())
    signal.signal(signal.SIGINT, lambda *_: _shutdown.set())

    conn = store.connect()
    srv = _start_healthz()
    print(f"[supervisor] up (owner={_OWNER_ID}). polling every {POLL}s. users dir: {USERS_DIR}")
    _check_binance_geo()

    lease_expires_at = 0.0
    lease_ttl = max(120, POLL * 3)
    try:
        while not _shutdown.is_set():
            try:
                if not store.acquire_lease(conn, _OWNER_ID, ttl_s=lease_ttl):
                    if _holding_lease:
                        print("[supervisor] lost leader lease - stopping engines", file=sys.stderr)
                        _stop_all()
                        _holding_lease = False
                    else:
                        print("[supervisor] standby: waiting for leader lease during rollout")
                    _last_loop_ok = time.monotonic()
                    _shutdown.wait(3.0)
                    continue
                _holding_lease = True
                lease_expires_at = time.monotonic() + lease_ttl
                _tick(conn)
                _last_loop_ok = time.monotonic()
            except Exception as e:
                print(f"[supervisor] reconcile error: {scrub(str(e))}", file=sys.stderr)
                if _holding_lease and time.monotonic() >= lease_expires_at - 15.0:
                    print("[supervisor] lease expiring during D1 outage - stopping engines to prevent split-brain",
                          file=sys.stderr)
                    _stop_all()
                    _holding_lease = False
            _shutdown.wait(POLL)
    finally:
        print("[supervisor] shutting down gracefully...")
        _stop_all()
        if _holding_lease and _last_publish_args:
            try:
                _flush_publish(conn, _last_publish_args)
            except Exception as e:
                print(f"[supervisor] final flush error: {scrub(str(e))}", file=sys.stderr)
        if _holding_lease:
            store.release_lease(conn, _OWNER_ID)
        if _pool is not None:
            _pool.shutdown(wait=False)
        conn.close()
        srv.shutdown()
        print("[supervisor] shutdown complete.")


if __name__ == "__main__":
    main()
