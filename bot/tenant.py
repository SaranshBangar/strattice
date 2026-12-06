"""Per-request / per-tick tenant execution context for multi-tenant worker mode.

When active via `use_tenant(ctx)`, `bot.config`, `bot.audit`, `bot.costs`,
`bot.sizing`, `bot.executor`, and `bot.notify` resolve to this tenant's isolated
config, SQLite DB path, live/dry flag, and costs parameters via ContextVar, while
single-tenant CLI and existing unit tests fall back unchanged when unset.
"""
from __future__ import annotations

import contextvars
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path


@dataclass
class TenantCtx:
    user_id: str
    cfg: dict
    db_path: Path
    live: bool
    exchange: str
    api_key: str = ""
    secret: str = ""
    costs_params: dict | None = None


_CURRENT: contextvars.ContextVar[TenantCtx | None] = contextvars.ContextVar(
    "strattice_tenant_ctx",
    default=None,
)


def current() -> TenantCtx | None:
    return _CURRENT.get()


@contextmanager
def use_tenant(ctx: TenantCtx):
    tok = _CURRENT.set(ctx)
    try:
        yield ctx
    finally:
        _CURRENT.reset(tok)
