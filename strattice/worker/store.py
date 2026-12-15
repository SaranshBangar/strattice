"""Cloudflare D1 access for the supervisor (over the D1 REST API — no Workers binding on a
plain server). Reads desired state, writes observed state. The ONLY integration point with
the Next.js app, which talks to the SAME D1 database.

Env: CF_ACCOUNT_ID, CF_D1_DATABASE_ID, CF_API_TOKEN (D1 Edit permission).
"""
from __future__ import annotations

import json
import logging
import os
import random
import sqlite3
import threading
import time
import uuid
import zlib
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter

# Cloudflare D1 enforces a strict 100 bound-parameter limit per SQL statement.
_D1_MAX_PARAMS = 100
_EQUITY_SNAPSHOT_INTERVAL = int(os.getenv("EQUITY_SNAPSHOT_INTERVAL", "900"))
_EQUITY_RETENTION_DAYS = int(os.getenv("EQUITY_RETENTION_DAYS", "30"))


class D1:
    """D1 client supporting native Workers D1 Gateway (/query, /batch) or Cloudflare REST API."""

    def __init__(self) -> None:
        gw_url = (os.getenv("D1_GATEWAY_URL") or "").strip().rstrip("/")
        gw_tok = (os.getenv("D1_GATEWAY_TOKEN") or "").strip()
        self.batch_url: str | None = None
        if gw_url and gw_tok:
            self.token = gw_tok
            self.url = f"{gw_url}/query"
            self.batch_url = f"{gw_url}/batch"
            self._gateway = True
        else:
            acct = os.getenv("CF_ACCOUNT_ID")
            dbid = os.getenv("CF_D1_DATABASE_ID")
            self.token = os.getenv("CF_API_TOKEN")
            if not (acct and dbid and self.token):
                raise RuntimeError(
                    "set D1_GATEWAY_URL+D1_GATEWAY_TOKEN or CF_ACCOUNT_ID, CF_D1_DATABASE_ID, CF_API_TOKEN"
                )
            self.url = (f"https://api.cloudflare.com/client/v4/accounts/{acct}"
                        f"/d1/database/{dbid}/query")
            self._gateway = False
        self._s = requests.Session()
        adapter = HTTPAdapter(pool_connections=32, pool_maxsize=32)
        self._s.mount("https://", adapter)
        self._s.mount("http://", adapter)

    def close(self) -> None:
        self._s.close()

    def _post_with_retry(self, url: str, payload: dict) -> dict:
        last_exc: Exception | None = None
        for attempt in range(4):
            try:
                r = self._s.post(
                    url,
                    headers={"Authorization": f"Bearer {self.token}"},
                    json=payload,
                    timeout=30,
                )
                err_body = None
                if r.status_code >= 400:
                    try:
                        parsed = r.json()
                        if isinstance(parsed, dict) and parsed.get("success") is False:
                            err_body = parsed.get("errors") or parsed.get("error")
                    except ValueError:
                        err_body = None
                if err_body is not None:
                    err_text = str(err_body)
                    err_lower = err_text.lower()
                    is_deterministic = r.status_code == 400 or any(
                        tok in err_lower
                        for tok in (
                            "d1_error",
                            "sqlite",
                            "no such column",
                            "no such table",
                            "duplicate column",
                            "has no column",
                            "syntax error",
                            "constraint",
                        )
                    )
                    if is_deterministic:
                        raise RuntimeError(f"D1 error: {err_text}")
                if r.status_code in (429, 500, 502, 503, 504) and attempt < 3:
                    ra = r.headers.get("Retry-After")
                    delay = float(ra) if ra and ra.isdigit() else (0.5 * (2 ** attempt))
                    time.sleep(min(5.0, delay + random.uniform(0.0, 0.3)))
                    continue
                if err_body is not None:
                    raise RuntimeError(f"D1 error: {err_body}")
                r.raise_for_status()
                body = r.json()
                if not body.get("success"):
                    raise RuntimeError(f"D1 error: {body.get('errors') or body.get('error')}")
                return body
            except requests.RequestException as e:
                last_exc = e
                if attempt < 3:
                    time.sleep(min(5.0, 0.5 * (2 ** attempt) + random.uniform(0.0, 0.3)))
                    continue
                raise
        raise last_exc  # pragma: no cover

    def query(self, sql: str, params: list | None = None) -> list[dict]:
        p = params or []
        if len(p) > _D1_MAX_PARAMS:
            raise ValueError(f"D1 parameter count {len(p)} exceeds {_D1_MAX_PARAMS}")
        body = self._post_with_retry(self.url, {"sql": sql, "params": p})
        if self._gateway:
            return body.get("results") or []
        return body["result"][0]["results"]

    def batch(self, statements: list[tuple[str, list | None]]) -> list[list[dict]]:
        """Execute multiple SQL statements in minimal HTTP calls via Gateway /batch."""
        if not statements:
            return []
        for sql, params in statements:
            p = params or []
            if len(p) > _D1_MAX_PARAMS:
                raise ValueError(f"D1 parameter count {len(p)} exceeds {_D1_MAX_PARAMS}")
        if self.batch_url:
            out: list[list[dict]] = []
            for chunk in _chunked(statements, 40):
                body = self._post_with_retry(
                    self.batch_url,
                    {"statements": [{"sql": s, "params": (p or [])} for s, p in chunk]},
                )
                out.extend(body.get("results") or [])
            return out
        return [self.query(s, p) for s, p in statements]


def connect() -> D1:
    return D1()


def _effective_tier(row: dict) -> str:
    """Entitled while period hasn't ended and the sub isn't expired; 'cancelled' and
    'past_due' keep access until period_end (grace). Mirrors web/lib/queries.ts effectiveTier()."""
    end = row.get("period_end")
    live = end is not None and end > time.time()
    ok = live and row.get("status") in ("active", "cancelled", "past_due")
    return row["tier"] if (ok and row.get("tier")) else "free"


EXCHANGE_COLUMN_DDL = ("alter table exchange_credentials add column exchange "
                       "text not null default 'coindcx'")
_PREFS_DDL = """create table if not exists notification_prefs (
  user_id          text primary key references user(id) on delete cascade,
  email_enabled    integer not null default 1,
  telegram_enabled integer not null default 0,
  telegram_chat_id text,
  currency         text not null default 'INR',
  stat_window      text not null default '1d',
  allow_shorting   integer not null default 0,
  updated_at       text not null default (datetime('now'))
)"""
_ALLOW_SHORTING_DDL = ("alter table notification_prefs add column allow_shorting "
                       "integer not null default 0")
_BTC_FILTER_DDL = ("alter table notification_prefs add column btc_filter_enabled "
                   "integer not null default 1")
_WEBHOOK_SIGNALS_DDL = """create table if not exists webhook_signals (
  id           text primary key,
  user_id      text not null references user(id) on delete cascade,
  market       text not null,
  action       text not null,
  source       text not null default 'tradingview',
  note         text,
  status       text not null default 'pending',
  error        text,
  created_at   integer not null,
  processed_at integer
)"""


def _ignore_dup(db: D1, ddl: str) -> None:
    try:
        db.query(ddl)
    except RuntimeError as e:
        if "duplicate column" not in str(e):
            raise


def active_users(db: D1, shard_id: int = 0, shard_total: int = 1) -> list[dict]:
    """Bot-on users eligible to run (optionally filtered to one shard).
    Practice Mode (live=0) runs even without linked keys; Live Mode (live=1) requires keys.
    Credentials decrypted in memory when present. Corrupt rows are skipped safely."""
    import crypto  # local import: only the supervisor path needs the master key

    sql = """select b.user_id, b.live, s.tier, s.status, s.period_end,
                    c.api_key_enc, c.secret_enc, c.exchange,
                    coalesce(np.allow_shorting, 0) as allow_shorting,
                    coalesce(np.btc_filter_enabled, 1) as btc_filter_enabled
             from bot_state b
             left join subscriptions s on s.user_id = b.user_id
             left join exchange_credentials c on c.user_id = b.user_id
             left join notification_prefs np on np.user_id = b.user_id
             where b.active = 1"""
    rows = None
    for _ in range(5):
        try:
            rows = db.query(sql)
            break
        except RuntimeError as e:
            msg = str(e)
            if "no such column" in msg and "exchange" in msg:
                _ignore_dup(db, EXCHANGE_COLUMN_DDL)
            elif "no such table: notification_prefs" in msg:
                db.query(_PREFS_DDL)
            elif "no such column" in msg and "allow_shorting" in msg:
                _ignore_dup(db, _ALLOW_SHORTING_DDL)
            elif "no such column" in msg and "btc_filter_enabled" in msg:
                _ignore_dup(db, _BTC_FILTER_DDL)
            else:
                raise
    if rows is None:
        rows = db.query(sql)
    eligible = [
        r for r in rows
        if (not bool(r["live"])) or (r.get("api_key_enc") and r.get("secret_enc"))
    ]
    if shard_total > 1:
        eligible = [
            r for r in eligible
            if (zlib.crc32(str(r["user_id"]).encode("utf-8")) % shard_total) == shard_id
        ]

    # Batched query for active users' strategies, chunked <= 90 to stay under D1's 100-param limit.
    uids = [r["user_id"] for r in eligible]
    strats_by_uid: dict[str, list[dict]] = {uid: [] for uid in uids}
    strat_stmts: list[tuple[str, list]] = []
    for batch in _chunked(uids, 90):
        placeholders = ",".join("?" for _ in batch)
        strat_stmts.append((
            f"""select id, user_id, template, market, params, enabled, weight from user_strategies
               where user_id in ({placeholders}) order by user_id, position, created_at""",
            list(batch),
        ))
    for strat_rows in db.batch(strat_stmts):
        for s in strat_rows:
            strats_by_uid.setdefault(s["user_id"], []).append(s)

    out = []
    for r in eligible:
        uid = r["user_id"]
        try:
            strats = []
            for s in strats_by_uid.get(uid, []):
                parsed_params = json.loads(s["params"]) if s.get("params") else None
                strats.append({**s, "enabled": bool(s["enabled"]), "params": parsed_params})
        except Exception as e:
            now_m = time.monotonic()
            with _state_lock:
                last_log = _unreadable_logged.get(uid, -1e9)
                should_log = (now_m - last_log) >= 3600.0
                if should_log:
                    _unreadable_logged[uid] = now_m
            if should_log:
                logging.getLogger("store").error(
                    "skipping unreadable user %s: %s (%s)",
                    uid[:8], e, type(e).__name__,
                )
                try:
                    heartbeat(db, uid, "Stored credentials or strategy config unreadable - please re-save in Account.")
                except Exception:
                    pass
            continue

        cred_error: str | None = None
        has_creds = bool(r.get("api_key_enc") and r.get("secret_enc"))
        if has_creds:
            try:
                api_key = crypto.decrypt(r["api_key_enc"])
                secret = crypto.decrypt(r["secret_enc"])
            except Exception as e:
                now_m = time.monotonic()
                with _state_lock:
                    last_log = _unreadable_logged.get(uid, -1e9)
                    should_log = (now_m - last_log) >= 3600.0
                    if should_log:
                        _unreadable_logged[uid] = now_m
                if should_log:
                    logging.getLogger("store").error(
                        "unreadable credentials for user %s (live=%s): %s (%s)",
                        uid[:8], bool(r["live"]), e, type(e).__name__,
                    )
                if bool(r["live"]):
                    if should_log:
                        try:
                            heartbeat(db, uid, "Stored credentials or strategy config unreadable - please re-save in Account.")
                        except Exception:
                            pass
                    continue
                api_key = ""
                secret = ""
                cred_error = "Stored API keys unreadable - running Practice Mode only; re-save keys in Account before going live."
        else:
            api_key = ""
            secret = ""

        out.append({
            "user_id": uid,
            "exchange": (r.get("exchange") or "coindcx").lower(),
            "tier": _effective_tier(r),
            "live": bool(r["live"]),
            "allow_shorting": bool(r.get("allow_shorting")),
            "btc_filter_enabled": bool(r.get("btc_filter_enabled", 1)),
            "strategies": strats,
            "api_key": api_key,
            "secret": secret,
            "cred_error": cred_error,
        })
    return out


_CONTROL_DDL = """create table if not exists supervisor_control (
  id                  text primary key default 'singleton',
  desired_state       text not null default 'running',
  restart_seq         integer not null default 0,
  state               text,
  engines             integer,
  applied_restart_seq integer not null default 0,
  last_heartbeat      integer,
  last_error          text,
  updated_at          text not null default (datetime('now'))
)"""

_LEASE_DDL = """create table if not exists supervisor_lease (
  id         text primary key default 'singleton',
  owner_id   text not null,
  expires_at integer not null
)"""


def _with_control_table(db: D1, fn):
    try:
        return fn()
    except RuntimeError as e:
        if "no such table: supervisor_control" not in str(e):
            raise
        db.query(_CONTROL_DDL)
        return fn()


def _with_lease_table(db: D1, fn):
    try:
        return fn()
    except RuntimeError as e:
        if "no such table: supervisor_lease" not in str(e):
            raise
        db.query(_LEASE_DDL)
        return fn()


def acquire_lease(db: D1, owner_id: str, ttl_s: int = 120,
                  shard_id: int = 0, shard_total: int = 1) -> bool:
    """Single-leader lease in D1 (per-shard when sharded) so rolling containers never double-trade."""
    lease_key = "singleton" if shard_total <= 1 else f"shard-{shard_id}"
    now = int(time.time())
    exp = now + ttl_s
    rows = _with_lease_table(
        db,
        lambda: db.query(
            """insert into supervisor_lease(id, owner_id, expires_at) values (?, ?, ?)
               on conflict(id) do update set owner_id=excluded.owner_id, expires_at=excluded.expires_at
               where supervisor_lease.owner_id = excluded.owner_id or supervisor_lease.expires_at < ?
               returning owner_id""",
            [lease_key, owner_id, exp, now],
        ),
    )
    return bool(rows and rows[0].get("owner_id") == owner_id)


def release_lease(db: D1, owner_id: str, shard_id: int = 0, shard_total: int = 1) -> None:
    lease_key = "singleton" if shard_total <= 1 else f"shard-{shard_id}"
    try:
        _with_lease_table(
            db,
            lambda: db.query(
                "delete from supervisor_lease where id = ? and owner_id = ?",
                [lease_key, owner_id],
            ),
        )
    except Exception as e:
        logging.getLogger("store").warning("lease release failed: %s", e)


def read_control(db: D1) -> dict:
    """Desired supervisor regime written by the admin console."""
    rows = _with_control_table(db, lambda: db.query(
        "select desired_state, restart_seq, applied_restart_seq from supervisor_control where id = 'singleton'"))
    if not rows:
        return {"desired_state": "running", "restart_seq": 0, "applied_restart_seq": 0}
    r = rows[0]
    return {
        "desired_state": r.get("desired_state") or "running",
        "restart_seq": int(r.get("restart_seq") or 0),
        "applied_restart_seq": int(r.get("applied_restart_seq") or 0),
    }


def write_status(db: D1, state: str, engines: int, applied_restart_seq: int,
                 error: str | None = None) -> None:
    _with_control_table(db, lambda: db.query(
        """insert into supervisor_control
             (id, state, engines, applied_restart_seq, last_heartbeat, last_error, updated_at)
           values ('singleton', ?, ?, ?, ?, ?, datetime('now'))
           on conflict(id) do update set state=excluded.state, engines=excluded.engines,
             applied_restart_seq=excluded.applied_restart_seq,
             last_heartbeat=excluded.last_heartbeat, last_error=excluded.last_error,
             updated_at=datetime('now')""",
        [state, engines, applied_restart_seq, int(time.time()), error]))


def heartbeat(db: D1, user_id: str, error: str | None = None) -> None:
    db.query(
        """insert into bot_state(user_id, active, last_heartbeat, last_error)
           values (?, 1, ?, ?)
           on conflict(user_id) do update set last_heartbeat=excluded.last_heartbeat,
             last_error=excluded.last_error""",
        [user_id, int(time.time()), error],
    )


def heartbeats_batch(db: D1, items: list[tuple[str, str | None]]) -> None:
    """Flush all user heartbeats in minimal batched D1 statements (30 rows/stmt <= 100 params)."""
    if not items:
        return
    now = int(time.time())
    stmts: list[tuple[str, list]] = []
    for chunk in _chunked(items, 30):
        params: list = []
        for uid, err in chunk:
            params += [uid, now, err]
        stmts.append((
            "insert into bot_state(user_id, active, last_heartbeat, last_error) values "
            + ",".join("(?,1,?,?)" for _ in chunk)
            + " on conflict(user_id) do update set last_heartbeat=excluded.last_heartbeat,"
              " last_error=excluded.last_error",
            params,
        ))
    db.batch(stmts)


def equity_snapshots_batch(db: D1, rows: list[list]) -> None:
    """Flush equity snapshot inserts in minimal batched D1 statements (16 rows/stmt <= 100 params)."""
    if not rows:
        return
    stmts: list[tuple[str, list]] = []
    for chunk in _chunked(rows, 16):
        params: list = []
        for r in chunk:
            params += r
        stmts.append((
            "insert into equity_snapshots(user_id,equity,free,unrealized_pnl,realized_today,trades_today) values "
            + ",".join("(?,?,?,?,?,?)" for _ in chunk),
            params,
        ))
    try:
        db.batch(stmts)
    except RuntimeError as e:
        if "no such column: unrealized_pnl" not in str(e):
            raise
        _ignore_dup(db, "alter table equity_snapshots add column unrealized_pnl real not null default 0")
        db.batch(stmts)


def existing_user_ids(db: D1, candidate_ids: list[str]) -> set[str]:
    """Check which candidate user ids still exist in D1 without full-scanning user table."""
    if not candidate_ids:
        return set()
    stmts: list[tuple[str, list]] = []
    for chunk in _chunked(candidate_ids, 90):
        ph = ",".join("?" for _ in chunk)
        stmts.append((f"select id from user where id in ({ph})", list(chunk)))
    found: set[str] = set()
    for res in db.batch(stmts):
        for r in res:
            found.add(str(r["id"]))
    return found


def _chunked(seq, n):
    for i in range(0, len(seq), n):
        yield seq[i:i + n]


_state_lock = threading.Lock()
_hydrated_users: set[tuple[str, int]] = set()
_published_trade_sig: dict[str, dict[str, tuple]] = {}
_notified_settled_coids: dict[str, set[str]] = {}
_last_positions_sig: dict[str, tuple] = {}
_last_meta_sig: dict[str, tuple] = {}
_last_equity_state: dict[str, tuple[float, float, int, float]] = {}  # uid -> (eq, unr, trades_today, monotonic_ts)
_last_prune_at = 0.0
_published_candles_sig: dict[tuple[str, str, str], tuple[int, float]] = {}
_ops_error_last: dict[tuple[str, str], float] = {}
_unreadable_logged: dict[str, float] = {}

_MARKET_CANDLES_DDL = """create table if not exists market_candles (
  exchange   text not null,
  pair       text not null,
  interval   text not null,
  bars_json  text not null,
  updated_at integer not null,
  primary key (exchange, pair, interval)
)"""

_OPS_ERRORS_DDL = """create table if not exists ops_errors (
  id         text primary key,
  source     text not null,
  level      text not null default 'error',
  message    text not null,
  meta_json  text,
  created_at integer not null
)"""


def mark_user_ready(user_id: str, live: bool = False) -> None:
    _hydrated_users.add((user_id, 0 if live else 1))


def reset_user_cache(user_id: str) -> None:
    _hydrated_users.discard((user_id, 0))
    _hydrated_users.discard((user_id, 1))
    _published_trade_sig.pop(user_id, None)
    _notified_settled_coids.pop(user_id, None)
    _last_positions_sig.pop(user_id, None)
    _last_meta_sig.pop(user_id, None)
    _last_equity_state.pop(user_id, None)


def _positions_sig(positions: list[dict], dry_run: int = 1) -> tuple:
    return (
        dry_run,
        tuple(sorted(
            (p["strategy"], p["market"], p["qty"], p["avg_price"],
             float(p.get("peak_price", 0.0) or 0.0), int(p.get("entry_ts", 0) or 0))
            for p in positions
        )),
    )


_EQUITY_INSERT = (
    "insert into equity_snapshots(user_id,equity,free,unrealized_pnl,realized_today,trades_today)"
    " values (?,?,?,?,?,?)"
)

_ENGINE_META_DDL = """create table if not exists engine_meta (
  user_id    text not null references user(id) on delete cascade,
  key        text not null,
  value      text not null,
  updated_at text not null default (datetime('now')),
  primary key (user_id, key)
)"""


def _ensure_positions_cols(db: D1) -> None:
    _ignore_dup(db, "alter table positions add column peak_price real not null default 0")
    _ignore_dup(db, "alter table positions add column entry_ts integer not null default 0")
    _ignore_dup(db, "alter table positions add column dry_run integer")


def _with_engine_meta(db: D1, fn):
    try:
        return fn()
    except RuntimeError as e:
        if "no such table: engine_meta" not in str(e):
            raise
        db.query(_ENGINE_META_DDL)
        return fn()


def _insert_equity_snapshot(db: D1, params: list) -> None:
    try:
        db.query(_EQUITY_INSERT, params)
    except RuntimeError as e:
        if "no such column: unrealized_pnl" not in str(e):
            raise
        _ignore_dup(db, "alter table equity_snapshots add column unrealized_pnl real not null default 0")
        db.query(_EQUITY_INSERT, params)


def _should_write_equity(user_id: str, equity: dict) -> bool:
    now = time.monotonic()
    prev = _last_equity_state.get(user_id)
    eq = float(equity["equity"])
    unr = float(equity["unrealized_pnl"])
    tt = int(equity["trades_today"])
    if prev is None:
        return True
    p_eq, p_unr, p_tt, p_ts = prev
    if tt != p_tt:
        return True
    if abs(eq - p_eq) / max(1.0, abs(p_eq)) >= 0.001:
        return True
    if abs(unr - p_unr) >= 1.0:
        return True
    return (now - p_ts) >= _EQUITY_SNAPSHOT_INTERVAL


def _trade_sig(t: dict) -> tuple:
    return (
        str(t["status"]),
        round(float(t["qty"]), 8),
        round(float(t.get("pnl", t.get("realized_pnl", 0.0))), 4),
    )


def hydrate_user_db(db: D1, user_id: str, db_path: Path, *, live: bool = False) -> bool:
    """Rebuild mode-specific engine SQLite from D1 on ephemeral container startup.
    Isolates Practice Mode (dry_run=1) from Live Mode (dry_run=0) orders and positions."""
    mode_dry_run = 0 if live else 1
    if db_path.exists():
        mark_user_ready(user_id, live=live)
        return False

    try:
        results = db.batch([
            (
                """select client_order_id, ts, strategy, market, side, qty, price, notional,
                          status, dry_run, realized_pnl, tds
                   from trades where user_id = ? and dry_run = ? order by ts desc limit 1000""",
                [user_id, mode_dry_run],
            ),
            (
                """select p.strategy, p.market, p.qty, p.avg_price, p.peak_price, p.entry_ts
                   from positions p
                   where p.user_id = ? and p.qty != 0
                     and (
                       p.dry_run = ?
                       or (p.dry_run is null and """
                + ("exists" if live else "not exists")
                + """ (
                         select 1 from trades t
                         where t.user_id = p.user_id and t.strategy = p.strategy
                           and t.market = p.market and t.dry_run = 0
                       ))
                     )""",
                [user_id, mode_dry_run],
            ),
            ("select key, value from engine_meta where user_id = ?", [user_id]),
        ])
        trades, positions, meta_rows = results[0], results[1], results[2]
    except RuntimeError:
        trades = db.query(
            """select client_order_id, ts, strategy, market, side, qty, price, notional,
                      status, dry_run, realized_pnl, tds
               from trades where user_id = ? and dry_run = ? order by ts desc limit 1000""",
            [user_id, mode_dry_run],
        )
        pos_sql = (
            """select p.strategy, p.market, p.qty, p.avg_price, p.peak_price, p.entry_ts
               from positions p
               where p.user_id = ? and p.qty != 0
                 and (
                   p.dry_run = 0
                   or (p.dry_run is null and exists (
                     select 1 from trades t
                     where t.user_id = p.user_id and t.strategy = p.strategy
                       and t.market = p.market and t.dry_run = 0
                   ))
                 )"""
            if live
            else
            """select p.strategy, p.market, p.qty, p.avg_price, p.peak_price, p.entry_ts
               from positions p
               where p.user_id = ? and p.qty != 0
                 and (
                   p.dry_run = 1
                   or (p.dry_run is null and not exists (
                     select 1 from trades t
                     where t.user_id = p.user_id and t.strategy = p.strategy
                       and t.market = p.market and t.dry_run = 0
                   ))
                 )"""
        )
        try:
            positions = db.query(pos_sql, [user_id])
        except RuntimeError as e:
            if "no such column" not in str(e):
                raise
            _ensure_positions_cols(db)
            positions = db.query(pos_sql, [user_id])
        meta_rows = _with_engine_meta(
            db,
            lambda: db.query("select key, value from engine_meta where user_id = ?", [user_id]),
        )

    db_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = db_path.with_suffix(".db.tmp")
    tmp.unlink(missing_ok=True)
    con = sqlite3.connect(tmp)
    try:
        con.executescript(
            """
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS signals (
                id        INTEGER PRIMARY KEY AUTOINCREMENT,
                ts        TEXT NOT NULL,
                strategy  TEXT NOT NULL,
                market    TEXT NOT NULL,
                action    TEXT NOT NULL,
                price     REAL,
                meta      TEXT
            );
            CREATE TABLE IF NOT EXISTS orders (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                client_order_id TEXT NOT NULL UNIQUE,
                ts              TEXT NOT NULL,
                strategy        TEXT NOT NULL,
                market          TEXT NOT NULL,
                side            TEXT NOT NULL,
                qty             REAL NOT NULL,
                price           REAL NOT NULL,
                notional        REAL NOT NULL,
                status          TEXT NOT NULL,
                dry_run         INTEGER NOT NULL,
                exchange_order_id TEXT,
                realized_pnl    REAL NOT NULL DEFAULT 0,
                tds             REAL NOT NULL DEFAULT 0,
                response        TEXT,
                day             TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_orders_status_day ON orders(status, day);
            CREATE TABLE IF NOT EXISTS positions (
                strategy   TEXT NOT NULL,
                market     TEXT NOT NULL,
                qty        REAL NOT NULL DEFAULT 0,
                avg_price  REAL NOT NULL DEFAULT 0,
                peak_price REAL NOT NULL DEFAULT 0,
                entry_ts   INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (strategy, market)
            );
            CREATE TABLE IF NOT EXISTS meta (
                key   TEXT PRIMARY KEY,
                value REAL NOT NULL
            );
            """
        )
        for t in reversed(trades):
            ts = str(t["ts"])
            con.execute(
                """INSERT OR IGNORE INTO orders
                     (client_order_id, ts, strategy, market, side, qty, price, notional,
                      status, dry_run, realized_pnl, tds, day)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (t["client_order_id"], ts, t["strategy"], t["market"], t["side"],
                 t["qty"], t["price"], t["notional"], t["status"], int(t["dry_run"]),
                 t["realized_pnl"], t["tds"], ts[:10]),
            )
        for p in positions:
            con.execute(
                """INSERT OR REPLACE INTO positions(strategy, market, qty, avg_price, peak_price, entry_ts)
                   VALUES (?,?,?,?,?,?)""",
                (p["strategy"], p["market"], p["qty"], p["avg_price"],
                 float(p.get("peak_price") or p["avg_price"]), int(p.get("entry_ts") or 0)),
            )
        for m in meta_rows:
            try:
                val = float(m["value"])
            except (TypeError, ValueError):
                continue
            con.execute("INSERT OR REPLACE INTO meta(key, value) VALUES (?,?)", (m["key"], val))
        con.commit()
    finally:
        con.close()

    if os.name == "posix":
        os.chmod(tmp, 0o600)
    os.replace(tmp, db_path)

    with _state_lock:
        sig_map = _published_trade_sig.setdefault(user_id, {})
        notified = _notified_settled_coids.setdefault(user_id, set())
        for t in trades:
            sig_map[t["client_order_id"]] = _trade_sig(t)
            if t["status"] in ("placed", "dry_run"):
                notified.add(t["client_order_id"])
        _last_positions_sig[user_id] = _positions_sig([
            {"strategy": p["strategy"], "market": p["market"], "qty": p["qty"],
             "avg_price": p["avg_price"],
             "peak_price": float(p.get("peak_price") or p["avg_price"]),
             "entry_ts": int(p.get("entry_ts") or 0)}
            for p in positions
        ], mode_dry_run)
        _last_meta_sig[user_id] = tuple(sorted((m["key"], str(m["value"])) for m in meta_rows))
        _hydrated_users.add((user_id, mode_dry_run))
    logging.getLogger("store").info(
        "hydrated %s (live=%s) from D1: %d orders, %d positions, %d meta keys",
        user_id[:8], live, len(trades), len(positions), len(meta_rows),
    )
    return True


def publish(db: D1, user_id: str, trades: list[dict], positions: list[dict],
            equity: dict, meta: dict[str, float] | None = None, *, live: bool = False,
            collect_snapshots: list[list] | None = None) -> None:
    """Upsert the read model from a user's engine SQLite projection.
    Chunked to stay strictly <= 100 D1 bound parameters per statement."""
    global _last_prune_at

    mode_dry_run = 0 if live else 1
    with _state_lock:
        sig_map = _published_trade_sig.setdefault(user_id, {})
        notified = _notified_settled_coids.setdefault(user_id, set())
        pending_trades = [t for t in trades if sig_map.get(t["coid"]) != _trade_sig(t)]
    notify_candidates: list[dict] = []

    # 14 bound params per row -> max 7 rows/batch = 98 params (<= 100 D1 limit).
    for batch in _chunked(pending_trades, 7):
        params = []
        for t in batch:
            params += [str(uuid.uuid4()), user_id, t["coid"], t["strategy"], t["market"],
                       t["side"], t["qty"], t["price"], t["notional"], t["status"],
                       int(t["dry_run"]), t["pnl"], t["tds"], t["ts"]]
        db.query(
            "insert into trades(id,user_id,client_order_id,strategy,market,side,qty,price,"
            "notional,status,dry_run,realized_pnl,tds,ts) values "
            + ",".join("(?,?,?,?,?,?,?,?,?,?,?,?,?,?)" for _ in batch)
            + " on conflict(user_id,client_order_id) do update set "
              "status=excluded.status, qty=excluded.qty, price=excluded.price, "
              "notional=excluded.notional, realized_pnl=excluded.realized_pnl, "
              "tds=excluded.tds",
            params,
        )
        with _state_lock:
            for t in batch:
                sig_map[t["coid"]] = _trade_sig(t)
                if t["status"] in ("placed", "dry_run") and t["coid"] not in notified:
                    notify_candidates.append(t)
                    notified.add(t["coid"])
    with _state_lock:
        if len(sig_map) > 1000:
            _published_trade_sig[user_id] = {t["coid"]: _trade_sig(t) for t in trades}
            _notified_settled_coids[user_id] = {
                t["coid"] for t in trades if t["status"] in ("placed", "dry_run")
            }

    if notify_candidates:
        _notify_trades(user_id, notify_candidates)

    sig = _positions_sig(positions, mode_dry_run)
    with _state_lock:
        pos_changed = _last_positions_sig.get(user_id) != sig and (
            bool(positions) or (user_id, mode_dry_run) in _hydrated_users
        )
    if pos_changed:
        def _upsert_positions() -> None:
            # 8 bound params per row -> max 12 rows/batch = 96 params (<= 100 D1 limit).
            for batch in _chunked(positions, 12):
                params = []
                for p in batch:
                    params += [
                        user_id, p["strategy"], p["market"], p["qty"], p["avg_price"],
                        float(p.get("peak_price", 0.0) or 0.0),
                        int(p.get("entry_ts", 0) or 0),
                        mode_dry_run,
                    ]
                db.query(
                    "insert into positions(user_id,strategy,market,qty,avg_price,peak_price,entry_ts,dry_run) values "
                    + ",".join("(?,?,?,?,?,?,?,?)" for _ in batch)
                    + " on conflict(user_id,strategy,market) do update set "
                      "qty=excluded.qty, avg_price=excluded.avg_price, "
                      "peak_price=excluded.peak_price, entry_ts=excluded.entry_ts, "
                      "dry_run=excluded.dry_run",
                    params,
                )

        try:
            _upsert_positions()
        except RuntimeError as e:
            if "no such column" not in str(e) and "has no column named" not in str(e):
                raise
            _ensure_positions_cols(db)
            _upsert_positions()

        existing_rows = db.query(
            "select strategy, market from positions where user_id = ?",
            [user_id],
        )
        desired_keys = {(p["strategy"], p["market"]) for p in positions}
        for row in existing_rows:
            if (row["strategy"], row["market"]) not in desired_keys:
                db.query(
                    "delete from positions where user_id = ? and strategy = ? and market = ?",
                    [user_id, row["strategy"], row["market"]],
                )
        with _state_lock:
            _last_positions_sig[user_id] = sig

    if meta is not None:
        meta_sig = tuple(sorted((str(k), str(v)) for k, v in meta.items()))
        with _state_lock:
            meta_changed = _last_meta_sig.get(user_id) != meta_sig
        if meta_changed:
            items = list(meta.items())
            # Upsert first, then delete stale keys so D1 never observes an empty gap.
            for batch in _chunked(items, 30):
                params = []
                for k, v in batch:
                    params += [user_id, str(k), str(v)]
                _with_engine_meta(
                    db,
                    lambda b=batch, p=params: db.query(
                        "insert into engine_meta(user_id,key,value) values "
                        + ",".join("(?,?,?)" for _ in b)
                        + " on conflict(user_id,key) do update set "
                          "value=excluded.value, updated_at=datetime('now')",
                        p,
                    ),
                )
            existing_meta = _with_engine_meta(
                db,
                lambda: db.query("select key from engine_meta where user_id = ?", [user_id]),
            )
            desired_meta = {str(k) for k, _ in items}
            for row in existing_meta:
                if row["key"] not in desired_meta:
                    _with_engine_meta(
                        db,
                        lambda k=row["key"]: db.query(
                            "delete from engine_meta where user_id = ? and key = ?",
                            [user_id, k],
                        ),
                    )
            with _state_lock:
                _last_meta_sig[user_id] = meta_sig

    with _state_lock:
        write_eq = _should_write_equity(user_id, equity)
        if write_eq:
            _last_equity_state[user_id] = (
                float(equity["equity"]),
                float(equity["unrealized_pnl"]),
                int(equity["trades_today"]),
                time.monotonic(),
            )
    if write_eq:
        snap_row = [
            user_id, equity["equity"], equity["free"], equity["unrealized_pnl"],
            equity["realized_today"], equity["trades_today"],
        ]
        if collect_snapshots is not None:
            with _state_lock:
                collect_snapshots.append(snap_row)
        else:
            _insert_equity_snapshot(db, snap_row)

    do_prune = False
    now_mono = time.monotonic()
    with _state_lock:
        if now_mono - _last_prune_at >= 86_400:
            _last_prune_at = now_mono
            do_prune = True
    if do_prune:
        try:
            db.query(
                "delete from equity_snapshots where id in ("
                "select id from equity_snapshots where ts < datetime('now', ?) limit 5000)",
                [f"-{_EQUITY_RETENTION_DAYS} days"],
            )
        except Exception as e:
            logging.getLogger("store").warning("equity_snapshots prune failed: %s", e)


def _notify_trades(user_id: str, trades: list[dict]) -> None:
    """POST new fills to the web app so it emails/messages the user. Never raises."""
    base = (os.getenv("STRATTICE_URL") or os.getenv("BETTER_AUTH_URL") or "").rstrip("/")
    key = os.getenv("INTERNAL_API_KEY")
    if not (base and key):
        return
    for t in trades:
        try:
            r = requests.post(
                f"{base}/api/internal/notify",
                headers={"x-internal-key": key},
                json={"userId": user_id, "side": t["side"], "market": t["market"],
                      "qty": t["qty"], "price": t["price"], "notional": t["notional"],
                      "strategy": t.get("strategy"), "dryRun": bool(t["dry_run"])},
                timeout=15,
            )
            r.raise_for_status()
        except Exception as e:  # noqa: BLE001 - notifications must never break publish
            from bot.reliability import scrub
            logging.getLogger("store").error("trade notify failed: %s", scrub(str(e)))


def publish_market_candles(
    db: D1,
    shared_candles: dict[tuple[str, str, str], list[dict] | None],
) -> int:
    """Persist validated candle bars into D1 `market_candles` (throttled every 5m per pair)."""
    if not shared_candles:
        return 0
    now_mono = time.monotonic()
    now_s = int(time.time())
    stmts: list[tuple[str, list]] = []

    for key, bars in shared_candles.items():
        if not bars or len(bars) < 2:
            continue
        last_ts = int(bars[-1].get("time") or 0)
        with _state_lock:
            prev = _published_candles_sig.get(key)
            if prev is not None and prev[0] == last_ts and (now_mono - prev[1]) < 300.0:
                continue
        compact = [
            [
                int(b["time"]),
                float(b["open"]),
                float(b["high"]),
                float(b["low"]),
                float(b["close"]),
                float(b.get("volume", 0.0) or 0.0),
            ]
            for b in bars[-260:]
        ]
        ex, pair, interval = key
        stmts.append((
            "insert into market_candles(exchange,pair,interval,bars_json,updated_at) values (?,?,?,?,?) "
            "on conflict(exchange,pair,interval) do update set "
            "bars_json=excluded.bars_json, updated_at=excluded.updated_at",
            [ex, pair, interval, json.dumps(compact, separators=(",", ":")), now_s],
        ))

    if not stmts:
        return 0
    try:
        db.batch(stmts)
    except RuntimeError as e:
        if "no such table: market_candles" not in str(e):
            raise
        db.query(_MARKET_CANDLES_DDL)
        db.batch(stmts)

    with _state_lock:
        for (ex, pair, interval), _p in [
            ((s[1][0], s[1][1], s[1][2]), s[1]) for s in stmts
        ]:
            b = shared_candles.get((ex, pair, interval))
            if b:
                _published_candles_sig[(ex, pair, interval)] = (int(b[-1].get("time") or 0), now_mono)
    return len(stmts)


def report_ops_error(
    db: D1,
    source: str,
    message: str,
    meta: dict | None = None,
    level: str = "error",
) -> None:
    """Rate-limited persistent error logging into D1 `ops_errors`. Never raises."""
    from bot.reliability import scrub

    clean_msg = scrub(str(message))[:400]
    dedupe_key = (source[:32], clean_msg[:80])
    now_mono = time.monotonic()
    with _state_lock:
        last = _ops_error_last.get(dedupe_key, -1e9)
        if now_mono - last < 900.0:
            return
        _ops_error_last[dedupe_key] = now_mono
        if len(_ops_error_last) > 500:
            _ops_error_last.clear()

    now_s = int(time.time())
    meta_json = scrub(json.dumps(meta, default=str))[:1000] if meta else None
    params = [str(uuid.uuid4()), source[:40], level[:16], clean_msg, meta_json, now_s]
    sql = "insert into ops_errors(id,source,level,message,meta_json,created_at) values (?,?,?,?,?,?)"
    try:
        db.query(sql, params)
    except RuntimeError as e:
        if "no such table: ops_errors" in str(e):
            try:
                db.query(_OPS_ERRORS_DDL)
                db.query(sql, params)
            except Exception:
                pass


def fetch_pending_webhook_signals(db: D1, user_ids: list[str]) -> dict[str, list[dict]]:
    """Fetch queued TradingView/webhook signals for active shard users."""
    if not user_ids:
        return {}
    by_user: dict[str, list[dict]] = {}
    stmts: list[tuple[str, list]] = []
    for batch in _chunked(user_ids, 90):
        ph = ",".join("?" for _ in batch)
        stmts.append((
            f"""select id, user_id, market, action, source, note, created_at
               from webhook_signals
               where status = 'pending' and user_id in ({ph})
               order by created_at asc limit 50""",
            list(batch),
        ))
    try:
        results = db.batch(stmts)
    except RuntimeError as e:
        if "no such table: webhook_signals" not in str(e):
            raise
        db.query(_WEBHOOK_SIGNALS_DDL)
        return {}
    for rows in results:
        for r in rows:
            by_user.setdefault(str(r["user_id"]), []).append(dict(r))
    return by_user


def mark_webhook_signal(
    db: D1,
    signal_id: str,
    status: str,
    error: str | None = None,
) -> None:
    """Update a webhook_signals row after execution or rejection."""
    now_s = int(time.time())
    err_s = str(error)[:300] if error else None
    try:
        db.query(
            """update webhook_signals
               set status = ?, error = ?, processed_at = ?
               where id = ? and status = 'pending'""",
            [status, err_s, now_s, signal_id],
        )
    except RuntimeError as e:
        if "no such table: webhook_signals" not in str(e):
            raise
