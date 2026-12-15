"""Tier -> entitlements. Single source of truth for what each subscription tier unlocks.

Mirrors strattice/RESEARCH.md §3. The Next.js app MUST agree with this table; keep them in
sync (or have Next.js read it). Enforced here in the supervisor as the last line of defense:
even if the UI lets a user enable a forbidden strategy, resolve() + config_gen drop it.

PRICING IS DISABLED FOR NOW: the platform is fully free. Every tier resolves to the same
fully-unlocked entitlements; the paid tier names are kept only so legacy subscription rows
still resolve. The allowlist/cap machinery stays in place for when pricing returns.
"""
from __future__ import annotations

import os
import time
from dataclasses import dataclass

# Matches web/lib/pricing.ts (1 Jan 2027 00:00:00 +05:30 = 1798741800)
PRO_LAUNCH_UNIX = 1798741800
FREE_STARTER_TEMPLATES = frozenset(("bb_breakout", "donchian_trend"))
FREE_MAX_ACTIVE = 1


def is_pricing_enforced(now_s: float | None = None) -> bool:
    override = (os.environ.get("BILLING_ENFORCE") or "").strip().lower()
    if override == "true":
        return True
    if override == "false":
        return False
    return (time.time() if now_s is None else now_s) >= PRO_LAUNCH_UNIX


def is_pro_tier(tier: str | None) -> bool:
    return (tier or "").strip().lower() != "free"

# Strategy templates we offer = the bot's REGISTRY (bot/strategies/__init__.py).
# "custom" is the user-built rule strategy: the rule JSON travels in the row's params
# and is interpreted by bot/strategies/custom.py.
# ACTIVE = the daily trend engines validated in research/FINDINGS.md; RETIRED = mean
# reversion (loses net of India friction at every altitude) — kept in the allowlist so
# LEGACY rows still resolve and open positions keep their exits managed, but the web UI
# no longer offers them for new adds (see web/lib/entitlements.ts RETIRED_TEMPLATES).
# v9 (research/FINDINGS.md v9, deep multi-cycle study on Binance 2017-2026 + CoinDCX
# INR 2021-2026) promoted bb_breakout + donchian_trend and retired the four trend
# templates that failed on at least one venue (ichimoku, ma_crossover,
# squeeze_breakout, sharpe_mom).
ACTIVE_TEMPLATES = (
    "bb_breakout", "donchian_trend", "vol_expansion", "momentum", "tsmom",
    "supertrend", "smart_dca", "rebalance_basket", "hf_forecast", "custom",
)
RETIRED_TEMPLATES = ("rsi", "fast_rsi", "bb_reversion",
                     "ichimoku", "ma_crossover", "squeeze_breakout", "sharpe_mom",
                     "trend_regime", "macd_trend")
# SHORT-CAPABLE research templates (v8): symmetric long/short trend modules. The live
# spot engine acts on exact BUY/SELL only, so their SHORT side is inert; the long side
# trades with the user's MANDATORY stop-loss/take-profit (enforced web-side, lifted
# into exits in config_gen._strategy_spec). Gated in the web UI behind the per-user
# allow_shorting permission.
SHORT_CAPABLE_TEMPLATES = ("donchian_ls", "ensemble_ls")  # ensemble_ls: retired from new adds (v9)
ALL_TEMPLATES = ACTIVE_TEMPLATES + RETIRED_TEMPLATES + SHORT_CAPABLE_TEMPLATES
DEFAULT_TEMPLATE = "tsmom"  # the starting template new users see first


@dataclass(frozen=True)
class Tier:
    name: str
    price_inr: int
    trades_per_day: int
    max_active: int | None      # None = unlimited (all templates)
    allowed: frozenset[str]     # which templates this tier may run
    custom: bool                # may build custom (parameterized) strategies
    dashboard: str              # "basic" | "full"


_ALL = frozenset(ALL_TEMPLATES)

# Everything free while pricing is off: all templates, no active cap, full dashboard.
TIERS: dict[str, Tier] = {
    "free":    Tier("free",    0, 100, None, _ALL, True, "full"),
    "starter": Tier("starter", 0, 100, None, _ALL, True, "full"),
    "plus":    Tier("plus",    0, 100, None, _ALL, True, "full"),
    "pro":     Tier("pro",     199, 100, None, _ALL, True, "full"),
    "max":     Tier("max",     0, 100, None, _ALL, True, "full"),
}


def resolve(tier: str) -> Tier:
    """Unknown/expired tier -> free. (Caller decides expiry; this only maps the name.)"""
    return TIERS.get((tier or "").lower(), TIERS["free"])


def allowed_strategies(
    tier: str,
    requested: list[dict],
    *,
    allow_shorting: bool = True,
    pricing_enforced: bool | None = None,
) -> list[dict]:
    """Filter+cap a user's requested strategies to what their tier permits.

    requested: [{template, market, params, enabled, ...}, ...] (desired state from the DB).
    Keeps retired/short-gated rows disabled (exits still managed) rather than dropping them
    so open positions keep exit monitoring. When billing is enforced, free accounts keep
    non-starter / custom rows exit-only (enabled=False) and cap enabled starters to FREE_MAX_ACTIVE.
    """
    t = resolve(tier)
    enforced = is_pricing_enforced() if pricing_enforced is None else pricing_enforced
    paid = is_pro_tier(t.name)

    out = [
        (
            {**s, "enabled": False}
            if (not allow_shorting and s.get("template") in SHORT_CAPABLE_TEMPLATES)
            else s
        )
        for s in requested
        if s.get("template") in t.allowed
    ]

    if enforced and not paid:
        capped: list[dict] = []
        active_starters = 0
        for s in out:
            tpl = s.get("template")
            is_custom = tpl == "custom" or bool(s.get("params"))
            if tpl not in FREE_STARTER_TEMPLATES or is_custom:
                capped.append({**s, "enabled": False})
                continue
            if s.get("enabled", True):
                if active_starters >= FREE_MAX_ACTIVE:
                    capped.append({**s, "enabled": False})
                else:
                    active_starters += 1
                    capped.append(s)
            else:
                capped.append(s)
        return capped

    if not t.custom:
        # strip any param overrides for non-custom tiers -> they run stock template params only
        out = [{**s, "params": None} if s.get("params") else s for s in out]
    if t.max_active is not None:
        kept, n = [], 0
        for s in out:
            if s.get("enabled", True):
                if n >= t.max_active:
                    s = {**s, "enabled": False}  # over cap -> force off
                else:
                    n += 1
            kept.append(s)
        out = kept
    return out


if __name__ == "__main__":
    # self-check: check-entitlements.mjs compares TIERS + ALL_TEMPLATES directly.
    free = resolve("free")
    assert free.trades_per_day == 100 and free.allowed == _ALL and free.custom
    assert free.max_active is None and free.dashboard == "full"
    assert resolve("nonsense").name == "free"
    assert resolve("MAX").trades_per_day == 100 and resolve("max").custom

    # free user may run any mix of templates when pricing_enforced=False; unknown templates still drop.
    req = [
        {"template": "ma_crossover", "market": "I-BTC_INR", "enabled": True},
        {"template": "rsi", "market": "I-ETH_INR", "enabled": True},
        {"template": "squeeze_breakout", "market": "I-DOGE_INR", "enabled": True},
        {"template": "not_a_template", "market": "I-BTC_INR", "enabled": True},
    ]
    got = allowed_strategies("free", req, pricing_enforced=False)
    assert len(got) == 3 and sum(s["enabled"] for s in got) == 3, got

    # when pricing_enforced=True, free accounts drop non-starters/custom to enabled=False
    # (exit-only) and cap active starters to FREE_MAX_ACTIVE (1).
    enforced_req = [
        {"template": "tsmom", "market": "I-BTC_INR", "enabled": True},
        {"template": "bb_breakout", "market": "I-BTC_INR", "enabled": True},
        {"template": "donchian_trend", "market": "I-ETH_INR", "enabled": True},
        {"template": "custom", "market": "I-SOL_INR", "enabled": True, "params": {"v": 1}},
    ]
    enforced_got = allowed_strategies("free", enforced_req, pricing_enforced=True)
    assert [s["enabled"] for s in enforced_got] == [False, True, False, False], enforced_got
    pro_got = allowed_strategies("pro", enforced_req, pricing_enforced=True)
    assert all(s["enabled"] for s in pro_got), pro_got
    print("entitlements self-check OK")
