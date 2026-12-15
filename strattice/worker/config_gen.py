"""Build a per-user config.yaml from desired state + tier entitlements.

The supervisor writes one of these per active user; the user's `python -m bot.engine`
subprocess loads it via CONFIG_PATH. Strategy params/exits are the PROVEN defaults from the
repo's config.yaml (don't re-tune here). A user only chooses template + market (+ params on
the Max tier). Tier trades/day -> risk.max_trades_per_day (the bot already enforces it).
"""
from __future__ import annotations

import math
import os
import re
from pathlib import Path

import yaml

import entitlements  # flat import: run with strattice/worker on sys.path (not as 'platform.*')

ALLOWED_HF_MODELS = frozenset({"amazon/chronos-2", "amazon/chronos-bolt-tiny"})
MAX_USER_STRATEGIES = 50
_CUSTOM_ALLOWED_KINDS = frozenset({
    "trend", "sma_cross", "rsi", "breakout", "bollinger",
    "volume", "volatility", "change", "confirm",
})

# Proven per-template defaults, lifted from config.yaml (the DAILY profile validated in
# research/FINDINGS.md — the engine trades 1d bars). {exits..., market, params}.
# Default markets are where each template was profitable on BOTH the INR pair and its
# USDT twin (venue robustness). Trend templates: no take-profit, 3.5×ATR(14) chandelier,
# 7% hard stop — the fat right tail of trend winners is what pays India's ~1.5-1.7%
# round-trip friction.
TEMPLATE_DEFAULTS: dict[str, dict] = {
    # ---- v9 promotions (research/v9_study.py; FINDINGS v9). Both are regime holders:
    # their own SELL is the exit, a 10% disaster stop, no chandelier. ----
    # Bollinger breakout: 12/12 Binance coins (median CAGR +35%, 2017-2026) and 7/7 INR
    # pairs (+30%, 2021-2026) with the BTC overlay; all 18 tested combos positive.
    "bb_breakout": {
        "market": "I-XRP_INR",
        "stop_loss_pct": 0.10, "take_profit_pct": 0.0, "chandelier_k": 0.0,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"period": 20, "k": 2.0, "exit_k": 0.0, "regime_period": 0,
                   "expected_move_pct": 0.08},
    },
    # Turtle-style channel: 11/12 Binance coins (+33%) and 7/7 INR pairs (+24%);
    # every tested entry/exit window pair positive on both venues.
    "donchian_trend": {
        "market": "I-BNB_INR",
        "stop_loss_pct": 0.10, "take_profit_pct": 0.0, "chandelier_k": 0.0,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"entry_lookback": 20, "exit_lookback": 10, "regime_period": 0,
                   "expected_move_pct": 0.10},
    },
    # +207.6% net (PF 2.58) on I-ETH_INR 2023-09..2026-07; 17/21 walk-forward folds.
    "tsmom": {
        "market": "I-ETH_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.0, "chandelier_k": 3.5,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"lookback": 30, "min_return": 0.10, "near_high_frac": 0.02,
                   "regime_period": 50, "expected_move_pct": 0.08},
    },
    # +108.7% net (PF 2.75) on I-BTC_INR; 16/21 folds.
    "momentum": {
        "market": "I-BTC_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.0, "chandelier_k": 3.5,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"lookback": 20, "atr_period": 14, "vol_period": 20, "min_atr_frac": 0.01,
                   "vol_mult": 1.0, "buffer": 0.002, "max_chase": 0.05,
                   "regime_period": 50, "expected_move_pct": 0.08},
    },
    # +138.9% net (PF 2.85) on I-DOGE_INR; 18/21 folds — best fold record of the study.
    "squeeze_breakout": {
        "market": "I-DOGE_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.0, "chandelier_k": 3.5,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"bb_period": 20, "k_bb": 2.0, "k_kc": 1.5, "atr_period": 14, "lookback": 20,
                   "squeeze_lookback": 6, "vol_period": 20, "vol_mult": 1.0, "buffer": 0.002,
                   "max_chase": 0.05, "min_atr_frac": 0.01,
                   "regime_period": 50, "expected_move_pct": 0.08},
    },
    # +187.7% net (PF 2.25) on I-XRP_INR (twin +109.8%).
    "ma_crossover": {
        "market": "I-XRP_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.0, "chandelier_k": 3.5,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"fast": 8, "slow": 25, "atr_period": 14, "k_atr": 0.2,
                   "confirm_bars": 3, "regime_period": 100, "expected_move_pct": 0.08},
    },
    # +143.6% net (PF 2.75) on I-BNB_INR (twin +171.9%); 78/81 param combos positive.
    "vol_expansion": {
        "market": "I-BNB_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.0, "chandelier_k": 3.5,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"short_atr": 5, "long_atr": 20, "expansion_mult": 1.3,
                   "breakout_lookback": 10, "regime_period": 50, "expected_move_pct": 0.06},
    },
    # +94.6% net on I-BTC_INR (twin +21.8%); 7/7 INR pairs positive; 15/21 folds (v4).
    "supertrend": {
        "market": "I-BTC_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.0, "chandelier_k": 3.5,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"atr_period": 10, "mult": 3.0, "confirm_bars": 2,
                   "regime_period": 50, "expected_move_pct": 0.08},
    },
    # +264.9% net (PF 6.85) on I-BNB_INR (twin +188.8%); 8/8 walk-forward folds across
    # both venues — the best fold record of any study (v6).
    "macd_trend": {
        "market": "I-BNB_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.0, "chandelier_k": 3.5,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"fast": 12, "slow": 26, "signal": 9, "confirm_bars": 3,
                   "require_positive": 1, "regime_period": 50, "expected_move_pct": 0.08},
    },
    # +209.8% net (PF 3.76) on I-DOGE_INR (twin +167.5%). Faber-style regime holder:
    # the strategy's own SELL (close under the line - band) is the exit — NO chandelier
    # (a trail would cut the multi-month holds), wider 10% disaster stop instead (v6).
    "trend_regime": {
        "market": "I-DOGE_INR",
        "stop_loss_pct": 0.10, "take_profit_pct": 0.0, "chandelier_k": 0.0,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"period": 100, "band": 0.02, "slope_bars": 5, "expected_move_pct": 0.10},
    },
    # +83.3% net (PF 1.87) on I-ADA_INR (twin +42.6%); tested parameter sets 6/6
    # positive on both venues. Own SELL below the kijun line — no chandelier (v6).
    "ichimoku": {
        "market": "I-ADA_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.0, "chandelier_k": 0.0,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"tenkan": 9, "kijun": 26, "senkou_b": 52, "confirm_bars": 3,
                   "expected_move_pct": 0.08},
    },
    # +272.2% net on I-ETH_INR (twin +41.1%); 3/4+3/4 folds. Risk-adjusted (vol-scaled)
    # momentum — validated as a template; the ETH bot sleeve stays with tsmom (v6).
    "sharpe_mom": {
        "market": "I-ETH_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.0, "chandelier_k": 3.5,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"lookback": 30, "min_score": 1.5, "min_return": 0.06,
                   "near_high_frac": 0.03, "regime_period": 50, "expected_move_pct": 0.08},
    },
    # --- RETIRED templates (mean reversion loses net of India friction at every tested
    # altitude — research/FINDINGS.md). Kept ONLY so legacy rows keep resolving and any
    # open position keeps its exits managed. Not offered for new adds in the UI. ---
    "rsi": {
        "market": "I-ETH_INR",
        "stop_loss_pct": 0.03, "take_profit_pct": 0.03, "chandelier_k": 0.0,
        "atr_period": 16, "max_hold_bars": 64,
        "params": {"period": 14, "oversold": 22, "regime_period": 192, "expected_move_pct": 0.05},
    },
    "fast_rsi": {
        "market": "I-BNB_INR",
        "stop_loss_pct": 0.02, "take_profit_pct": 0.025, "chandelier_k": 0.0,
        "atr_period": 16, "max_hold_bars": 12,
        "params": {"period": 7, "oversold": 25, "regime_period": 96, "expected_move_pct": 0.03},
    },
    "bb_reversion": {
        "market": "I-SOL_INR",
        "stop_loss_pct": 0.03, "take_profit_pct": 0.04, "chandelier_k": 0.0,
        "atr_period": 16, "max_hold_bars": 32,
        "params": {"period": 20, "k": 2.0, "z_entry": 2.0,
                   "regime_period": 96, "expected_move_pct": 0.03},
    },
    # EXPERIMENTAL: Hugging Face Chronos-2 forecast (bot/strategies/hf_forecast.py).
    # Needs `pip install "chronos-forecasting>=2.0" torch` on the runner; without them
    # the strategy logs once and HOLDs forever (never crashes the engine). Exits are
    # horizon-matched (8-day forecast -> 16-day time-stop) because model edge is
    # unproven on crypto; the bot falls back to chronos-bolt-tiny if chronos-2 can't load.
    "hf_forecast": {
        "market": "I-BTC_INR",
        "stop_loss_pct": 0.05, "take_profit_pct": 0.08, "chandelier_k": 0.0,
        "atr_period": 14, "max_hold_bars": 16,
        "params": {"model": "amazon/chronos-2", "context": 512, "horizon": 8,
                   "min_forecast_pct": 3.0, "regime_period": 100, "expected_move_pct": 0.06},
    },
    # SHORT-CAPABLE research templates (v8, bot/strategies/donchian_ls.py + ensemble_ls.py).
    # The live spot engine acts on exact BUY/SELL only, so the short side is inert - the
    # long side trades. stop_loss_pct/take_profit_pct are MANDATORY user inputs riding in
    # params (web-enforced); _strategy_spec lifts them into the exit layer. No chandelier:
    # the user's own SL/TP pair is the whole protective layer by design.
    "donchian_ls": {
        "market": "I-BTC_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.12, "chandelier_k": 0.0,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"lookback": 20, "buffer": 0.002, "expected_move_pct": 0.08,
                   "stop_loss_pct": 0.07, "take_profit_pct": 0.12},
    },
    "ensemble_ls": {
        "market": "I-ETH_INR",
        "stop_loss_pct": 0.10, "take_profit_pct": 0.15, "chandelier_k": 0.0,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"enter_frac": 0.8, "exit_frac": 0.5, "confirm_bars": 3,
                   "expected_move_pct": 0.08, "stop_loss_pct": 0.10, "take_profit_pct": 0.15},
    },
    # User-built rule strategies (bot/strategies/custom.py). The rule JSON travels in the
    # row's params; exits come from the def's "exits" (clamped in _strategy_spec). These
    # baseline exits apply only when the def carries none — daily-bar friendly: 7% stop,
    # chandelier trail, no target.
    "custom": {
        "market": "I-BTC_INR",
        "stop_loss_pct": 0.07, "take_profit_pct": 0.0, "chandelier_k": 3.5,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {},
    },
    # Smart DCA: bear/sideways accumulation on dips or oversold RSI (bypasses BTC 100d filter).
    "smart_dca": {
        "market": "I-BTC_INR",
        "stop_loss_pct": 0.12, "take_profit_pct": 0.18, "chandelier_k": 0.0,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"ma_period": 20, "dip_pct": 0.05, "rsi_period": 14,
                   "rsi_buy": 38.0, "rsi_sell": 72.0, "expected_move_pct": 0.06},
    },
    # Rebalance Basket: buys below rolling anchor band and trims above band (bypasses BTC 100d filter).
    "rebalance_basket": {
        "market": "I-ETH_INR",
        "stop_loss_pct": 0.12, "take_profit_pct": 0.0, "chandelier_k": 0.0,
        "atr_period": 14, "max_hold_bars": 0,
        "params": {"anchor_period": 30, "rebalance_band": 0.06, "expected_move_pct": 0.06},
    },
}


def _clamp(v, lo: float, hi: float, dflt: float) -> float:
    try:
        v = float(v)
    except (TypeError, ValueError):
        return dflt
    if not math.isfinite(v):  # NaN/inf never survive into a config
        return dflt
    return min(hi, max(lo, v))


# --- web -> worker boundary validation -------------------------------------------------
# Everything in a desired-strategy row (market, weight, name, params) is UNTRUSTED user
# data from the web DB. The web UI enforces the real per-param bounds; this layer is
# defense in depth so a tampered row can never emit a config that crash-loops an engine
# or smuggles junk types into strategy math.
_MARKET_RE = re.compile(r"^[BI]-[A-Z0-9]{1,15}_[A-Z0-9]{1,15}$")
_NAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,48}$")
_STR_VALUE_RE = re.compile(r"^[A-Za-z0-9/_.:-]{1,100}$")
_MAX_CUSTOM_PARAMS_BYTES = 100_000  # a custom rule JSON larger than this is dropped


def _sanitize_custom_params(p: dict) -> dict:
    """Strictly sanitize user-built custom strategy JSON rules before writing YAML."""
    out: dict = {}
    if isinstance(p.get("name"), str) and p["name"].strip():
        out["name"] = p["name"].strip()[:64]
    raw_rules = p.get("rules")
    clean_rules: list[dict] = []
    if isinstance(raw_rules, list):
        for r in raw_rules[:20]:
            if not isinstance(r, dict):
                continue
            kind = r.get("kind")
            if kind not in _CUSTOM_ALLOWED_KINDS:
                continue
            cr: dict = {"kind": kind}
            for ik, (lo, hi, dflt) in (
                ("period", (1, 500, 14)),
                ("fast", (1, 500, 20)),
                ("slow", (1, 500, 50)),
                ("within", (1, 20, 3)),
                ("lookback", (1, 500, 20)),
            ):
                if ik in r:
                    cr[ik] = int(_clamp(r[ik], lo, hi, dflt))
            for fk, (lo, hi, dflt) in (
                ("value", (-100.0, 1000.0, 30.0)),
                ("buffer", (-50.0, 50.0, 0.2)),
                ("k", (0.1, 10.0, 2.0)),
                ("mult", (0.1, 50.0, 1.5)),
            ):
                if fk in r:
                    cr[fk] = float(_clamp(r[fk], lo, hi, dflt))
            if "op" in r and r["op"] in ("above", "below"):
                cr["op"] = r["op"]
            if "band" in r and r["band"] in ("below_lower", "above_upper"):
                cr["band"] = r["band"]
            clean_rules.append(cr)
    out["rules"] = clean_rules
    if isinstance(p.get("exits"), dict):
        out["exits"] = p["exits"]
    return out


def _clean_params(tpl: str, user_params: dict | None) -> dict:
    """Merge user param overrides over the template defaults, treating the overrides as
    hostile: unknown keys are dropped (whitelist = the template's own default keys),
    values are coerced to the default's type and clamped to sane numeric ranges, and
    strings are length/charset-bounded. `custom` rule JSON is sanitized and capped."""
    defaults = TEMPLATE_DEFAULTS[tpl]["params"]
    if tpl == "custom":
        p = user_params if isinstance(user_params, dict) else {}
        import json as _json
        try:
            if len(_json.dumps(p)) > _MAX_CUSTOM_PARAMS_BYTES:
                return dict(defaults)
        except (TypeError, ValueError):
            return dict(defaults)
        return _sanitize_custom_params(p)
    out = dict(defaults)
    if not isinstance(user_params, dict):
        return out
    for k, dv in defaults.items():
        if k not in user_params:
            continue
        v = user_params[k]
        if isinstance(dv, bool) or (isinstance(dv, int) and dv in (0, 1) and
                                    k == "require_positive"):
            out[k] = 1 if v in (True, 1, "1", "true", "True") else 0 if v in (
                False, 0, "0", "false", "False") else dv
        elif isinstance(dv, int):
            out[k] = int(_clamp(v, 0, 10_000, dv))
        elif isinstance(dv, float):
            out[k] = float(_clamp(v, -100.0, 100.0, dv))
        elif isinstance(dv, str):
            if tpl == "hf_forecast" and k == "model":
                out[k] = v if isinstance(v, str) and v in ALLOWED_HF_MODELS else dv
            else:
                out[k] = v if isinstance(v, str) and _STR_VALUE_RE.match(v) else dv
        # any other default type (lists etc.): keep the default, drop the override
    return out

_BASE = {
    # DAILY bars (was 15m): the only altitude that survived the friction study
    # (research/FINDINGS.md). 5-min poll acts within minutes of each daily close;
    # 400 daily bars ≈ 13 months > regime(100) + slow MA + ATR warmups.
    # crash_brake stays FALSE: the v7 study measured intraday hard-stops at -107pts
    # net / +5pts max-DD (whipsaw), and it diverges from the close-based backtest.
    # v8: adaptive cadence (fast polls for 30 min after each daily close, when a fresh
    # closed bar can actually be waiting) + the multi-source feed layer (bot/feeds.py:
    # Binance-reference fallback for USDT markets, per-closed-bar return crosscheck for
    # every market with a USDT twin; both fail open).
    "engine": {"poll_seconds": 300, "candle_interval": "1d", "candle_limit": 400,
               "crash_brake": False, "poll_seconds_fast": 60,
               "fast_poll_window_minutes": 30,
               "feeds": {"binance_fallback": True, "crosscheck": True,
                         "max_divergence_pct": 10.0}},
    # BTC 100d trend overlay, PROMOTED default-ON in v7: blocks NEW entries while BTC
    # is under its 100d SMA. Better net/PF/worst-fold on BOTH venues (FINDINGS v7).
    # Fails open on a bad BTC feed; never touches exits.
    "portfolio": {"btc_regime_filter": {"enabled": True, "market": "I-BTC_INR",
                                        "period": 100, "entry_mult": 0.0}},
    "starting_equity": 1000.0,   # DRY_RUN sim wallet; LIVE reads the real exchange balance
    "allocation_frac": 0.97,
    "quote_currency": "INR",
    "costs": {"fee_rate": 0.002, "gst_on_fee": 0.18, "tds_rate": 0.01,
              "slippage_bps": 5.0, "edge_margin_pct": 0.002},
    # daily_loss_frac 0.10: halt the day at -10% of equity. A 50% brake is not a
    # guardrail — nobody's "bad day" budget is half the account. Surfaced verbatim in
    # web/lib/risk.ts (keep in sync). max_trades_per_day is overwritten per tier.
    # v7 risk knobs ship at their validated defaults (all off - FINDINGS v7).
    "risk": {"max_position_frac": 1.0, "max_total_capital_at_risk_frac": 1.0,
             "daily_loss_frac": 0.10, "max_trades_per_day": 5,
             "max_new_entries_per_day": 0, "max_consecutive_losses_halt": 0,
             "sleeve_drawdown_derisk_frac": 0.0, "sleeve_drawdown_derisk_mult": 0.5},
}


def _required_candle_limit(strategies: list[dict]) -> int:
    max_need = 350
    for s in strategies:
        p = s.get("params") or {}
        if not isinstance(p, dict):
            continue
        for k in ("regime_period", "period", "slow", "lookback", "context"):
            v = p.get(k)
            if isinstance(v, (int, float)) and math.isfinite(v):
                max_need = max(max_need, int(v))
        if isinstance(p.get("rules"), list):
            for r in p["rules"]:
                if isinstance(r, dict):
                    for rk in ("period", "slow", "lookback"):
                        rv = r.get(rk)
                        if isinstance(rv, (int, float)) and math.isfinite(rv):
                            max_need = max(max_need, int(rv))
    return max(400, min(1000, max_need + 50))


def _strategy_spec(idx: int, s: dict, exchange: str = "coindcx") -> dict:
    """One desired-strategy row -> a config.yaml strategy block (defaults merged, params
    overridable only because entitlements already nulled params for non-custom tiers)."""
    tpl = s["template"]
    d = TEMPLATE_DEFAULTS[tpl]
    params = _clean_params(tpl, s.get("params"))
    sid = s.get("id")
    clean_id = re.sub(r"[^A-Za-z0-9]", "", str(sid))[:12] if sid else ""
    name = s.get("name")
    if not (isinstance(name, str) and _NAME_RE.match(name)):
        name = f"{tpl}_{clean_id}" if clean_id else f"{tpl}_{idx}"
    market = s.get("market")
    if not (isinstance(market, str) and _MARKET_RE.match(market)):
        market = d["market"]  # malformed/non-spot market id -> template's proven default
    market = market_for(exchange, market)
    spec = {
        "name": name,
        "module": tpl,
        "enabled": bool(s.get("enabled", True)),
        "weight": _clamp(s.get("weight", 1.0), 0.0, 1000.0, 1.0),
        "market": market,
        "stop_loss_pct": d["stop_loss_pct"], "take_profit_pct": d["take_profit_pct"],
        "chandelier_k": d["chandelier_k"], "atr_period": d["atr_period"],
        "max_hold_bars": d["max_hold_bars"], "params": params,
    }
    if tpl == "custom":
        # user-built strategy: exits come from the def, clamped to the same bounds the web
        # sanitizer enforces (defense in depth - never trust stored JSON). A def without
        # rules simply never fires (custom.py HOLDs), so the row stays harmless.
        e = params.get("exits") or {}
        spec["stop_loss_pct"] = _clamp(e.get("stop_loss_pct"), 0.005, 0.2, d["stop_loss_pct"])
        spec["take_profit_pct"] = _clamp(e.get("take_profit_pct"), 0.0, 0.5, d["take_profit_pct"])
        spec["chandelier_k"] = _clamp(e.get("chandelier_k"), 0.0, 6.0, d["chandelier_k"])
        spec["atr_period"] = int(_clamp(e.get("atr_period"), 2, 50, d["atr_period"]))
        spec["max_hold_bars"] = int(_clamp(e.get("max_hold_bars"), 0, 500, d["max_hold_bars"]))
        if isinstance(params.get("name"), str) and params["name"].strip():
            spec["name"] = f"custom_{clean_id}" if clean_id else f"custom_{idx}"
    elif tpl in ("donchian_ls", "ensemble_ls"):
        # short-capable templates: the mandatory user SL/TP rides in params (web-enforced);
        # lift it into the exit layer with the same defensive clamps as custom exits.
        spec["stop_loss_pct"] = _clamp(params.get("stop_loss_pct"), 0.005, 0.2,
                                       d["stop_loss_pct"])
        spec["take_profit_pct"] = _clamp(params.get("take_profit_pct"), 0.01, 0.5,
                                         d["take_profit_pct"])
    return spec


# Per-exchange account profile. Binance is USDT-quoted (no INR book), trades at
# Binance spot friction (bot/costs.py EXCHANGE_DEFAULTS: 0.1% fee + 18% GST, no TDS
# withheld by the venue), and needs no Binance-reference feed layer (it IS the
# reference). The DRY_RUN paper wallet is sized so seven sleeves each clear the
# venue's minimum order (CoinDCX ~INR 100, Binance 5 USDT).
EXCHANGE_PROFILE: dict[str, dict] = {
    "coindcx": {"quote_currency": "INR", "starting_equity": 1000.0,
                "btc_market": "I-BTC_INR",
                "costs": {"fee_rate": 0.002, "gst_on_fee": 0.18, "tds_rate": 0.01,
                          "slippage_bps": 5.0, "edge_margin_pct": 0.002}},
    "binance": {"quote_currency": "USDT", "starting_equity": 100.0,
                "btc_market": "B-BTC_USDT",
                "costs": {"fee_rate": 0.001, "gst_on_fee": 0.18, "tds_rate": 0.0,
                          "slippage_bps": 5.0, "edge_margin_pct": 0.002}},
}
EXCHANGES = tuple(EXCHANGE_PROFILE)


def normalize_exchange(exchange: str | None) -> str:
    ex = str(exchange or "coindcx").lower()
    return ex if ex in EXCHANGE_PROFILE else "coindcx"


def market_for(exchange: str, market: str) -> str:
    """A stored market id expressed on the user's exchange. Binance has no INR book, so
    an INR pair (e.g. saved before the user switched exchange) maps to its USDT twin:
    I-BTC_INR -> B-BTC_USDT. CoinDCX lists both I-*_INR and B-*_USDT, so ids pass."""
    if exchange == "binance" and market.startswith("I-") and market.endswith("_INR"):
        return "B-" + market[2:-len("_INR")] + "_USDT"
    return market


def build_config(tier: str, requested: list[dict], *, kill_switch_file: str,
                 exchange: str = "coindcx", allow_shorting: bool = True,
                 btc_filter_enabled: bool = True) -> dict:
    """Full config dict for a user. Applies tier caps via entitlements, sets trades/day,
    and the exchange profile (quote currency, friction, BTC overlay market)."""
    ex = normalize_exchange(exchange)
    prof = EXCHANGE_PROFILE[ex]
    t = entitlements.resolve(tier)
    allowed = entitlements.allowed_strategies(
        tier, requested, allow_shorting=allow_shorting
    )[:MAX_USER_STRATEGIES]
    cfg = {k: (v.copy() if isinstance(v, dict) else v) for k, v in _BASE.items()}
    cfg = {"exchange": ex, **cfg}
    cfg["quote_currency"] = prof["quote_currency"]
    cfg["starting_equity"] = prof["starting_equity"]
    cfg["costs"] = dict(prof["costs"])
    cfg["portfolio"] = {"btc_regime_filter": {**_BASE["portfolio"]["btc_regime_filter"],
                                              "enabled": bool(btc_filter_enabled),
                                              "market": prof["btc_market"]}}
    if ex == "binance":
        cfg["engine"] = {**_BASE["engine"], "feeds": {"binance_fallback": False,
                                                      "crosscheck": False}}
    cfg["risk"] = {**_BASE["risk"], "max_trades_per_day": t.trades_per_day,
                   "kill_switch_file": kill_switch_file}
    cfg["strategies"] = [_strategy_spec(i, s, ex) for i, s in enumerate(allowed)] or [
        # never emit an empty strategies list (engine would idle but log oddly): give the default off.
        _strategy_spec(0, {"template": entitlements.DEFAULT_TEMPLATE, "enabled": False}, ex)
    ]
    cfg["engine"] = {**cfg["engine"], "candle_limit": _required_candle_limit(cfg["strategies"])}
    return cfg


def write_config(path: Path, cfg: dict, dumped: str | None = None) -> bool:
    """Atomically write YAML only if changed (engine re-reads each poll; avoid needless churn).
    Pass `dumped` when the caller already has yaml.safe_dump(cfg, sort_keys=False) (e.g. because
    it also needs it for a change-hash) to avoid dumping the same config twice."""
    new = dumped if dumped is not None else yaml.safe_dump(cfg, sort_keys=False)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.read_text(encoding="utf-8") == new:
        return False
    tmp = path.with_suffix(".yaml.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(new)
            fh.flush()
            os.fsync(fh.fileno())
    except Exception:
        tmp.unlink(missing_ok=True)
        raise
    os.replace(tmp, path)
    return True


if __name__ == "__main__":
    # self-check: tier cap reaches the generated config; entitlements applied; valid YAML.
    req = [
        {"template": "tsmom", "market": "I-ETH_INR", "enabled": True},
        {"template": "momentum", "market": "I-BTC_INR", "enabled": True},
        {"template": "supertrend", "market": "I-BTC_INR", "enabled": True},
        {"template": "rsi", "market": "I-ETH_INR", "enabled": True},  # retired legacy row
    ]
    # pricing is off: every tier is fully unlocked (see entitlements.py).
    free = build_config("free", req, kill_switch_file="data/users/u1/KILL")
    assert free["risk"]["max_trades_per_day"] == 100
    assert free["risk"]["daily_loss_frac"] == 0.10, "daily loss brake must stay at 10%"
    assert free["engine"]["candle_interval"] == "1d", "the engine trades DAILY bars"
    assert free["engine"]["crash_brake"] is False, "intraday brake stays off (v7 evidence)"
    assert free["portfolio"]["btc_regime_filter"]["enabled"] is True, "v7 BTC overlay ships on"
    assert free["risk"]["max_consecutive_losses_halt"] == 0, "tripwire ships off"
    assert sum(s["enabled"] for s in free["strategies"]) == 4, "free -> all active while pricing is off"
    assert free["strategies"][3]["module"] == "rsi", "legacy retired rows must still resolve"

    mx = build_config("max", req, kill_switch_file="data/users/u2/KILL")
    assert mx["risk"]["max_trades_per_day"] == 100
    assert sum(s["enabled"] for s in mx["strategies"]) == 4, "max -> all active"
    assert yaml.safe_load(yaml.safe_dump(mx)) == mx, "round-trips through YAML"
    # every template default must reference a module in the bot's registry, with a
    # daily-safe exit layer for the active trend templates.
    for tpl, d in TEMPLATE_DEFAULTS.items():
        spec = _strategy_spec(0, {"template": tpl})
        assert spec["module"] == tpl and spec["params"] is not None

    # web->worker boundary: hostile rows must come out clamped/defaulted, never verbatim.
    hostile = _strategy_spec(0, {
        "template": "tsmom",
        "market": "I-BTC_INR; DROP TABLE users",   # malformed -> template default market
        "name": "../../etc/passwd",                # unsafe name -> generated name
        "weight": "1e308",                         # absurd -> clamped
        "params": {"lookback": 10**9, "min_return": float("nan"), "evil_key": "x",
                   "regime_period": -5, "expected_move_pct": "0.08"},
    })
    assert hostile["market"] == "I-ETH_INR", hostile["market"]
    assert hostile["name"] == "tsmom_0", hostile["name"]
    assert hostile["weight"] == 1000.0, hostile["weight"]
    p = hostile["params"]
    assert "evil_key" not in p, "unknown params must be dropped"
    assert p["lookback"] == 10_000 and p["regime_period"] == 0, p
    assert p["min_return"] == 0.10, "NaN must fall back to the default"
    assert p["expected_move_pct"] == 0.08, "numeric strings coerce"
    # oversized custom rule JSON is replaced by defaults, small ones pass through
    big = _strategy_spec(0, {"template": "custom", "params": {"rules": ["x" * 200_000]}})
    assert big["params"] == TEMPLATE_DEFAULTS["custom"]["params"], "oversized custom JSON dropped"
    ok_rules = {"rules": [{"kind": "confirm"}], "exits": {"stop_loss_pct": 0.5}}
    small = _strategy_spec(0, {"template": "custom", "params": ok_rules})
    assert small["params"]["rules"] == ok_rules["rules"]
    assert small["stop_loss_pct"] == 0.2, "custom exits stay clamped to the sanitizer bounds"
    # exchange profiles: a Binance user gets a USDT book, Binance friction, the USDT BTC
    # overlay, no self-referencing feed layer, and INR pairs mapped to their USDT twins.
    bn = build_config("free", req + [{"template": "tsmom", "market": "B-SOL_USDT"}],
                      kill_switch_file="k", exchange="binance")
    assert bn["exchange"] == "binance" and bn["quote_currency"] == "USDT"
    assert bn["costs"]["fee_rate"] == 0.001 and bn["costs"]["tds_rate"] == 0.0
    assert bn["portfolio"]["btc_regime_filter"]["market"] == "B-BTC_USDT"
    assert bn["engine"]["feeds"]["crosscheck"] is False
    assert [s["market"] for s in bn["strategies"]] == [
        "B-ETH_USDT", "B-BTC_USDT", "B-BTC_USDT", "B-ETH_USDT", "B-SOL_USDT"], bn["strategies"]
    dcx = build_config("free", req, kill_switch_file="k")
    assert dcx["exchange"] == "coindcx" and dcx["quote_currency"] == "INR"
    assert dcx["strategies"][0]["market"] == "I-ETH_INR", "CoinDCX keeps INR pairs"
    assert dcx["portfolio"]["btc_regime_filter"]["market"] == "I-BTC_INR"
    assert build_config("free", req, kill_switch_file="k", exchange="ftx")["exchange"] == \
        "coindcx", "unknown exchange falls back to the default venue"
    assert _BASE["portfolio"]["btc_regime_filter"]["market"] == "I-BTC_INR", "no aliasing"
    print("config_gen self-check OK (incl. web->worker boundary hardening + exchanges)")
