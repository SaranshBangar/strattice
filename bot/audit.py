"""SQLite audit log: every signal, every order, plus position state.

The orders table's client_order_id UNIQUE constraint is the idempotency guard:
re-submitting the same logical order (on retry/restart) is rejected by the DB.
Risk state (daily P&L, trade count, open exposure) is rebuilt from here on startup,
so a crash/restart never loses safety accounting.
"""
import collections
import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import config, tenant

_lock = threading.Lock()  # single-process lock when tenant ContextVar is unset
_conn_obj: sqlite3.Connection | None = None

SIGNALS_RETENTION_DAYS = 30  # signals is a decision log (mostly HOLD); prune it, it never affects money


class _TenantPool:
    """Thread-safe bounded LRU pool of SQLite connections keyed by user DB path.
    Keeps open file descriptors bounded even with 1,500+ concurrent user engines."""

    def __init__(self, max_open: int | None = None):
        env_cap = int(os.getenv("SQLITE_POOL_SIZE", "64"))
        self.max_open = max(8, max_open if max_open is not None else env_cap)
        self._guard = threading.Lock()
        self._entries: collections.OrderedDict[str, list] = collections.OrderedDict()

    @contextmanager
    def tx(self, path: Path):
        key = str(path.resolve())
        with self._guard:
            entry = self._entries.get(key)
            if entry is None:
                while len(self._entries) >= self.max_open:
                    evicted = False
                    for old_k, old_entry in list(self._entries.items()):
                        old_lock, old_conn = old_entry
                        if old_lock.acquire(blocking=False):
                            try:
                                if old_conn is not None:
                                    try:
                                        old_conn.close()
                                    except Exception:
                                        pass
                                del self._entries[old_k]
                                evicted = True
                                break
                            finally:
                                old_lock.release()
                    if not evicted:
                        break
                entry = [threading.RLock(), None]
                self._entries[key] = entry
            else:
                self._entries.move_to_end(key)
            lock = entry[0]

        with lock:
            with self._guard:
                conn = entry[1]
                if conn is None:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    conn = sqlite3.connect(path, check_same_thread=False, timeout=30)
                    conn.row_factory = sqlite3.Row
                    conn.execute("PRAGMA journal_mode=WAL")
                    conn.execute("PRAGMA synchronous=NORMAL")
                    conn.execute("PRAGMA busy_timeout=15000")
                    entry[1] = conn
            with conn:
                yield conn

    def close(self, path: Path) -> None:
        key = str(path.resolve())
        with self._guard:
            entry = self._entries.get(key)
            if entry is None:
                return
            lock = entry[0]
        with lock:
            with self._guard:
                entry = self._entries.pop(key, None)
                if entry and entry[1] is not None:
                    try:
                        entry[1].close()
                    except Exception:
                        pass

    def close_all(self) -> None:
        with self._guard:
            keys = list(self._entries.keys())
        for k in keys:
            self.close(Path(k))

    def open_count(self) -> int:
        with self._guard:
            return sum(1 for entry in self._entries.values() if entry[1] is not None)


_tenant_pool = _TenantPool()


def close_tenant_db(path: Path) -> None:
    _tenant_pool.close(path)


@contextmanager
def _tx():
    ctx = tenant.current()
    if ctx is not None:
        with _tenant_pool.tx(ctx.db_path) as c:
            yield c
        return
    with _lock, _conn() as c:
        yield c


def _conn() -> sqlite3.Connection:
    """A single persistent connection, reused by every call in this process (instead of
    reconnecting per query). All access is still serialized by `_lock`, and every call site
    keeps using it as a `with conn:` context manager, so per-call commit/rollback semantics
    are unchanged - only the connection object itself is now long-lived. `check_same_thread`
    stays off so any multi-threaded caller is safe; `_lock` is what actually serializes
    access, not sqlite3's own thread affinity check."""
    global _conn_obj
    if _conn_obj is None:
        config.DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        # timeout: if another process (supervisor projection, sqlite3 CLI, backup) holds
        # the write lock, wait up to 30s instead of instantly raising 'database is locked'.
        _conn_obj = sqlite3.connect(config.DB_PATH, check_same_thread=False, timeout=30)
        _conn_obj.row_factory = sqlite3.Row
        # WAL lets a concurrent read-only connection (e.g. the SaaS supervisor's per-user
        # projection reader) proceed without blocking on this process's writes.
        _conn_obj.execute("PRAGMA journal_mode=WAL")
        _conn_obj.execute("PRAGMA busy_timeout=30000")
    return _conn_obj


def integrity_check() -> str | None:
    """Run SQLite's quick_check. None if healthy, else the first problem line. A corrupt
    audit DB means positions/risk accounting can't be trusted - the engine must refuse
    to trade on it (restore data/backups/, or investigate) rather than guess."""
    try:
        with _tx() as c:
            row = c.execute("PRAGMA quick_check").fetchone()
        verdict = str(row[0]) if row else "no result"
        return None if verdict == "ok" else verdict
    except sqlite3.DatabaseError as e:
        return str(e)


BACKUP_KEEP = 7  # daily rotation depth


def backup_db(keep: int = BACKUP_KEEP) -> "str | None":
    """Consistent daily snapshot of bot.db into data/backups/bot-YYYYMMDD.db via the
    SQLite online-backup API (safe while the engine is writing). At most one per UTC
    day (idempotent within a day); prunes to the newest `keep`. Returns the path
    written, or None if today's backup already exists / on any failure (backup is
    best-effort and must never break trading)."""
    try:
        dbp = config.db_path()
        bdir = dbp.parent / "backups"
        bdir.mkdir(parents=True, exist_ok=True)
        day = datetime.now(timezone.utc).strftime("%Y%m%d")
        dest = bdir / f"bot-{day}.db"
        if dest.exists():
            return None
        with _tx() as c:
            out = sqlite3.connect(dest)
            try:
                c.backup(out)
            finally:
                out.close()
        try:  # least-privilege: backups hold the same trade history as the live DB
            import os
            if os.name == "posix":
                os.chmod(dest, 0o600)
        except OSError:
            pass
        backups = sorted(bdir.glob("bot-*.db"))
        for old in backups[:-keep]:
            old.unlink(missing_ok=True)
        return str(dest)
    except Exception:  # noqa: BLE001
        import logging
        logging.getLogger("audit").exception("bot.db backup failed")
        return None


def init() -> None:
    with _tx() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS signals (
                id        INTEGER PRIMARY KEY AUTOINCREMENT,
                ts        TEXT NOT NULL,
                strategy  TEXT NOT NULL,
                market    TEXT NOT NULL,
                action    TEXT NOT NULL,         -- BUY / SELL / HOLD
                price     REAL,
                meta      TEXT
            );
            CREATE TABLE IF NOT EXISTS orders (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                client_order_id TEXT NOT NULL UNIQUE,   -- idempotency key
                ts              TEXT NOT NULL,
                strategy        TEXT NOT NULL,
                market          TEXT NOT NULL,
                side            TEXT NOT NULL,
                qty             REAL NOT NULL,
                price           REAL NOT NULL,
                notional        REAL NOT NULL,
                status          TEXT NOT NULL,          -- placed / rejected / dry_run / error
                dry_run         INTEGER NOT NULL,
                exchange_order_id TEXT,
                realized_pnl    REAL NOT NULL DEFAULT 0,
                tds             REAL NOT NULL DEFAULT 0,   -- India TDS withheld (cash drag, not P&L)
                response        TEXT
            );
            CREATE TABLE IF NOT EXISTS positions (
                strategy   TEXT NOT NULL,
                market     TEXT NOT NULL,
                qty        REAL NOT NULL DEFAULT 0,   -- signed: + long, - short
                avg_price  REAL NOT NULL DEFAULT 0,
                peak_price REAL NOT NULL DEFAULT 0,   -- highest close since entry (chandelier stop)
                entry_ts   INTEGER NOT NULL DEFAULT 0,-- entry candle ts (ms) for the time-stop
                PRIMARY KEY (strategy, market)
            );
            CREATE TABLE IF NOT EXISTS meta (
                key   TEXT PRIMARY KEY,
                value REAL NOT NULL
            );
            """
        )
        # ponytail: lazy migrations for DBs created before these columns existed.
        ocols = {r["name"] for r in c.execute("PRAGMA table_info(orders)")}
        if "tds" not in ocols:
            c.execute("ALTER TABLE orders ADD COLUMN tds REAL NOT NULL DEFAULT 0")
        if "day" not in ocols:
            # plain column (not generated: older sqlite3 builds may lack that support),
            # backfilled once, kept current going forward by log_order(). Replaces the
            # unindexable `substr(ts,1,10)=?` scan in today_stats(), hit on every risk
            # check.
            c.execute("ALTER TABLE orders ADD COLUMN day TEXT")
            c.execute("UPDATE orders SET day = substr(ts,1,10) WHERE day IS NULL")
        c.execute("CREATE INDEX IF NOT EXISTS idx_orders_status_day ON orders(status, day)")
        pcols = {r["name"] for r in c.execute("PRAGMA table_info(positions)")}
        if "peak_price" not in pcols:
            c.execute("ALTER TABLE positions ADD COLUMN peak_price REAL NOT NULL DEFAULT 0")
        if "entry_ts" not in pcols:
            c.execute("ALTER TABLE positions ADD COLUMN entry_ts INTEGER NOT NULL DEFAULT 0")
    prune_signals()


def prune_signals(keep_days: int = SIGNALS_RETENTION_DAYS) -> None:
    """signals is a decision log written every poll cycle regardless of action (mostly
    HOLD) - it never affects money or risk accounting, only orders/positions do. Called
    once per engine start so the table doesn't grow forever."""
    cutoff = (datetime.now(timezone.utc) - timedelta(days=keep_days)).isoformat()
    with _tx() as c:
        c.execute("DELETE FROM signals WHERE ts < ?", (cutoff,))


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def log_signal(strategy: str, market: str, action: str, price, meta: dict | None = None) -> None:
    with _tx() as c:
        c.execute(
            "INSERT INTO signals(ts,strategy,market,action,price,meta) VALUES(?,?,?,?,?,?)",
            (_now(), strategy, market, action, price, json.dumps(meta or {})),
        )


def order_exists(client_order_id: str) -> bool:
    with _tx() as c:
        row = c.execute(
            "SELECT 1 FROM orders WHERE client_order_id=?", (client_order_id,)
        ).fetchone()
        return row is not None


def order_status_of(client_order_id: str) -> str | None:
    """The recorded status for a coid, or None if never logged. Lets the executor treat
    an 'error' row (outcome unknown) differently from a real placed/dry_run duplicate."""
    with _tx() as c:
        row = c.execute(
            "SELECT status FROM orders WHERE client_order_id=?", (client_order_id,)
        ).fetchone()
        return row["status"] if row else None


def log_order(o: dict) -> bool:
    """Insert an order row. Returns False if the client_order_id already exists (idempotent skip)."""
    with _tx() as c:
        try:
            ts = _now()
            c.execute(
                """INSERT INTO orders
                   (client_order_id,ts,strategy,market,side,qty,price,notional,
                    status,dry_run,exchange_order_id,realized_pnl,tds,response,day)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    o["client_order_id"], ts, o["strategy"], o["market"], o["side"],
                    o["qty"], o["price"], o["notional"], o["status"], int(o["dry_run"]),
                    o.get("exchange_order_id"), o.get("realized_pnl", 0.0),
                    o.get("tds", 0.0), json.dumps(o.get("response", {})), ts[:10],
                ),
            )
            return True
        except sqlite3.IntegrityError:
            return False


def orders_with_status(status: str, days: int = 3) -> list[sqlite3.Row]:
    """Orders in a given status within the last `days` (UTC). Feeds the boot
    reconciliation pass (status='error' = outcome unknown, worth asking the exchange)."""
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    with _tx() as c:
        return c.execute(
            "SELECT * FROM orders WHERE status=? AND ts >= ? ORDER BY id",
            (status, cutoff),
        ).fetchall()


def heal_order(client_order_id: str, *, status: str, qty: float | None = None,
               price: float | None = None, notional: float | None = None,
               realized_pnl: float | None = None, tds: float | None = None,
               response: dict | None = None) -> None:
    """Correct an order row after reconciliation resolved its true outcome on the
    exchange. Only the provided fields change; the row keeps its identity (coid)."""
    sets, vals = ["status=?"], [status]
    for col, v in (("qty", qty), ("price", price), ("notional", notional),
                   ("realized_pnl", realized_pnl), ("tds", tds)):
        if v is not None:
            sets.append(f"{col}=?")
            vals.append(v)
    if response is not None:
        sets.append("response=?")
        vals.append(json.dumps(response))
    vals.append(client_order_id)
    with _tx() as c:
        c.execute(f"UPDATE orders SET {', '.join(sets)} WHERE client_order_id=?", vals)


def get_position(strategy: str, market: str) -> tuple[float, float]:
    with _tx() as c:
        row = c.execute(
            "SELECT qty,avg_price FROM positions WHERE strategy=? AND market=?",
            (strategy, market),
        ).fetchone()
        return (row["qty"], row["avg_price"]) if row else (0.0, 0.0)


def set_position(strategy: str, market: str, qty: float, avg_price: float,
                 peak_price: float = 0.0, entry_ts: int = 0) -> None:
    with _tx() as c:
        c.execute(
            """INSERT INTO positions(strategy,market,qty,avg_price,peak_price,entry_ts)
               VALUES(?,?,?,?,?,?)
               ON CONFLICT(strategy,market) DO UPDATE SET
                 qty=excluded.qty, avg_price=excluded.avg_price,
                 peak_price=excluded.peak_price, entry_ts=excluded.entry_ts""",
            (strategy, market, qty, avg_price, peak_price, entry_ts),
        )


def get_meta(strategy: str, market: str) -> tuple[float, int]:
    """(peak_price, entry_ts) for the open position; (0.0, 0) if none."""
    with _tx() as c:
        row = c.execute(
            "SELECT peak_price,entry_ts FROM positions WHERE strategy=? AND market=?",
            (strategy, market),
        ).fetchone()
        return (row["peak_price"], row["entry_ts"]) if row else (0.0, 0)


def update_peak(strategy: str, market: str, price: float) -> None:
    """Raise the running high-water mark for an open long (feeds the chandelier stop)."""
    with _tx() as c:
        c.execute(
            "UPDATE positions SET peak_price=MAX(peak_price,?) WHERE strategy=? AND market=? AND qty>0",
            (price, strategy, market),
        )


def _mode_dry_run() -> int:
    return 0 if config.is_live() else 1


def today_stats() -> dict:
    """Risk accounting for the current UTC day, rebuilt from the orders/positions tables."""
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    mode = _mode_dry_run()
    with _tx() as c:
        row = c.execute(
            """SELECT COUNT(*) AS n, COALESCE(SUM(realized_pnl),0) AS pnl,
                      COALESCE(SUM(tds),0) AS tds,
                      COALESCE(SUM(side='buy'),0) AS buys
               FROM orders WHERE status IN ('placed','dry_run') AND dry_run=? AND day=?""",
            (mode, day),
        ).fetchone()
        exposure = c.execute(
            "SELECT COALESCE(SUM(ABS(qty)*avg_price),0) AS exp FROM positions"
        ).fetchone()["exp"]
    return {"trades_today": row["n"], "realized_today": row["pnl"],
            "tds_today": row["tds"], "capital_at_risk": exposure,
            "buys_today": row["buys"]}


def consecutive_losses(days: int = 90) -> int:
    """Number of consecutive most-recent round-trip CLOSES (sell fills) with negative
    realized P&L, scanning newest-first within `days` and stopping at the first win.
    Buys are excluded (their realized_pnl is just the entry fee). Feeds the optional
    max_consecutive_losses_halt breaker."""
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    mode = _mode_dry_run()
    with _tx() as c:
        rows = c.execute(
            """SELECT realized_pnl FROM orders
               WHERE status IN ('placed','dry_run') AND dry_run=? AND side='sell' AND ts >= ?
               ORDER BY id DESC LIMIT 100""",
            (mode, cutoff),
        ).fetchall()
    n = 0
    for r in rows:
        if r["realized_pnl"] < 0:
            n += 1
        else:
            break
    return n


def strategy_realized(strategy: str) -> float:
    """All-time realized P&L for ONE strategy (its sleeve equity delta)."""
    mode = _mode_dry_run()
    with _tx() as c:
        return c.execute(
            "SELECT COALESCE(SUM(realized_pnl),0) AS pnl FROM orders "
            "WHERE status IN ('placed','dry_run') AND dry_run=? AND strategy=?",
            (mode, strategy),
        ).fetchone()["pnl"]


def bump_sleeve_peak(strategy: str, value: float) -> float:
    """Monotonic per-sleeve high-water-mark of cumulative realized P&L (meta table,
    key sleeve_peak:<strategy>). Returns the resulting peak. Restart-durable, so a
    sleeve's drawdown is measured from its best-ever realized equity."""
    key = f"sleeve_peak:{strategy}"
    with _tx() as c:
        row = c.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        peak = float(row["value"]) if row else 0.0
        if value > peak:
            peak = value
            c.execute(
                "INSERT INTO meta(key,value) VALUES(?,?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (key, peak),
            )
    return peak


def get_cooldown_until(strategy: str, market: str) -> int:
    """Candle-ts (ms) until which new entries for this sleeve are blocked (re-entry
    cooldown after a stop-out). 0 = no cooldown recorded."""
    key = f"cooldown_until:{strategy}:{market}"
    with _tx() as c:
        row = c.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return int(row["value"]) if row else 0


def set_cooldown_until(strategy: str, market: str, until_ts: int) -> None:
    key = f"cooldown_until:{strategy}:{market}"
    with _tx() as c:
        c.execute(
            "INSERT INTO meta(key,value) VALUES(?,?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, float(until_ts)),
        )


def total_realized(dry_run: bool | None = None) -> float:
    """All-time realized P&L (placed/dry_run), isolated per mode when dry_run is None."""
    mode = _mode_dry_run() if dry_run is None else (1 if dry_run else 0)
    with _tx() as c:
        return c.execute(
            "SELECT COALESCE(SUM(realized_pnl),0) AS pnl FROM orders "
            "WHERE status IN ('placed','dry_run') AND dry_run=?",
            (mode,),
        ).fetchone()["pnl"]


def total_tds(dry_run: bool | None = None) -> float:
    """All-time TDS cash drag (placed/dry_run), isolated per mode."""
    mode = _mode_dry_run() if dry_run is None else (1 if dry_run else 0)
    with _tx() as c:
        return c.execute(
            "SELECT COALESCE(SUM(tds),0) AS tds FROM orders "
            "WHERE status IN ('placed','dry_run') AND dry_run=?",
            (mode,),
        ).fetchone()["tds"]


def equity_peak() -> float:
    """Persisted all-time high-water-mark of equity (quote currency). 0.0 if never
    recorded yet - the first bump_equity_peak() bootstraps it."""
    with _tx() as c:
        row = c.execute("SELECT value FROM meta WHERE key='equity_peak'").fetchone()
    return float(row["value"]) if row else 0.0


def bump_equity_peak(equity: float) -> float:
    """Raise the stored equity high-water-mark to `equity` if it's a new high; return the
    resulting peak. Monotonic and restart-durable, so drawdown is always measured from the
    best equity the account has ever reached - not just this session's."""
    with _tx() as c:
        row = c.execute("SELECT value FROM meta WHERE key='equity_peak'").fetchone()
        peak = float(row["value"]) if row else 0.0
        if equity > peak:
            peak = equity
            c.execute(
                "INSERT INTO meta(key,value) VALUES('equity_peak',?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (peak,),
            )
    return peak


def position_held_by_other(strategy: str, market: str) -> bool:
    """True if a DIFFERENT strategy holds a nonzero position in this market (no-dup-asset rule)."""
    with _tx() as c:
        row = c.execute(
            "SELECT 1 FROM positions WHERE market=? AND strategy!=? AND qty!=0 LIMIT 1",
            (market, strategy),
        ).fetchone()
        return row is not None


def open_positions() -> list[sqlite3.Row]:
    with _tx() as c:
        return c.execute("SELECT * FROM positions WHERE qty != 0").fetchall()
