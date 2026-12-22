import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { COINS, coinLogoSources, coinLogoUrl } from "../lib/coins";
import { BASELINE_USD_RATES, getUsdRates, usdRate } from "../lib/fx";
import {
  getFallbackEmailConfigs,
  sendOpsAlertEmail,
  type ResolvedEmailConfig,
} from "../lib/email";
import { isOpsHealthy, type OpsOverview } from "../lib/ops";
import { evaluateBtcRegime, evaluateStrategySignal } from "../lib/signal-radar";
import { simulate, type Candle } from "../lib/strategy-sim";

const PUBLIC_COINS_DIR = path.resolve(import.meta.dirname, "..", "public", "coins");

describe("stability & third-party independence", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("self-hosts all 14 catalog coin PNGs with zero external CDN URLs", () => {
    expect(COINS.length).toBe(14);
    for (const c of COINS) {
      const url = coinLogoUrl(c);
      expect(url).toBe(`/coins/${c.symbol.toLowerCase()}.png`);
      expect(coinLogoSources(c)).toEqual([]);
      const file = path.join(PUBLIC_COINS_DIR, `${c.symbol.toLowerCase()}.png`);
      expect(fs.existsSync(file)).toBe(true);
      const buf = fs.readFileSync(file);
      expect(buf.length).toBeGreaterThan(200);
      expect(buf.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    }
  });

  it("falls back to built-in FX rates when upstream FX API fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("network offline")),
    );
    const snap = await getUsdRates();
    expect(["d1", "d1-stale", "fallback"]).toContain(snap.source);
    expect(snap.rates.USD).toBe(1);
    expect(snap.rates.INR).toBeGreaterThan(0);
    expect(BASELINE_USD_RATES.INR).toBeGreaterThan(0);
    expect(await usdRate("USD")).toBe(1);
    const inr = await usdRate("INR");
    expect(inr).toBeGreaterThan(0);
  });

  it("derives automatic email fallback transports cleanly", () => {
    const primary: ResolvedEmailConfig = {
      provider: "resend",
      source: "db",
      configured: true,
      host: "smtp.gmail.com",
      port: 587,
      username: "ops@strattice.in",
      mailCredential: "app-password",
      fromAddress: "ops@strattice.in",
      fromName: "Strattice",
      apiCredential: "re_test_key",
      hookEndpoint: "https://hooks.example.com/mail",
      hasMailSecret: true,
      hasApiKey: true,
      hasHookUrl: true,
      updatedAt: null,
      updatedBy: null,
    };
    const fallbacks = getFallbackEmailConfigs(primary);
    expect(fallbacks.map((f) => f.provider)).toEqual(["smtp", "webhook"]);
    expect(fallbacks.every((f) => f.configured)).toBe(true);
  });

  it("returns a structured error if ADMIN_EMAIL is missing for ops alert emails", async () => {
    const res = await sendOpsAlertEmail({
      key: "worker_heartbeat",
      status: "down",
      message: "heartbeat stale",
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("ADMIN_EMAIL");
  });

  it("computes ops health accurately from alerts, backups, supervisor heartbeat, and recent errors", () => {
    const nowMs = 1_800_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const baseOverview: OpsOverview = {
      errors: [
        {
          id: "old",
          source: "supervisor",
          level: "error",
          message: "old timeout",
          meta_json: null,
          created_at: nowSec - 90_000,
        },
      ],
      backups: [
        {
          id: "b1",
          bucket: "strattice-backups",
          object_key: "backups/d1.json",
          bytes: 1024,
          tables_json: "{}",
          status: "ok",
          error: null,
          created_at: nowSec - 3600,
        },
      ],
      alerts: [
        {
          key: "worker_heartbeat",
          status: "ok",
          fail_count: 0,
          last_alert_at: 0,
          last_message: "heartbeat fresh",
          updated_at: nowSec - 30,
        },
      ],
      fxUpdatedAt: nowSec - 60,
      candlePairs: 14,
      candleUpdatedAt: nowSec - 60,
    };
    const healthySup = {
      desired_state: "running",
      last_heartbeat: nowSec - 30,
      last_error: null,
    };

    expect(isOpsHealthy(baseOverview, healthySup, nowMs)).toBe(true);
    expect(
      isOpsHealthy(
        {
          ...baseOverview,
          alerts: [{ ...baseOverview.alerts[0], status: "down" }],
        },
        healthySup,
        nowMs,
      ),
    ).toBe(false);
    expect(
      isOpsHealthy(
        {
          ...baseOverview,
          backups: [{ ...baseOverview.backups[0], status: "error" }],
        },
        healthySup,
        nowMs,
      ),
    ).toBe(false);
    expect(
      isOpsHealthy(
        baseOverview,
        { ...healthySup, last_heartbeat: nowSec - 700 },
        nowMs,
      ),
    ).toBe(false);
    expect(
      isOpsHealthy(
        baseOverview,
        { desired_state: "paused", last_heartbeat: nowSec - 700, last_error: null },
        nowMs,
      ),
    ).toBe(true);
    expect(
      isOpsHealthy(
        {
          ...baseOverview,
          errors: [
            {
              id: "recent",
              source: "worker",
              level: "error",
              message: "recent error",
              meta_json: null,
              created_at: nowSec - 600,
            },
          ],
        },
        healthySup,
        nowMs,
      ),
    ).toBe(false);
  });

  it("evaluates BTC 100d regime filter, bypass strategies, and Smart DCA / Rebalance sims", () => {
    // 110 daily candles trending downward (BTC below 100d SMA) followed by a rebound dip
    const candles: Candle[] = Array.from({ length: 115 }, (_, i) => {
      const base = i < 90 ? 100_000 : 80_000 - (i - 90) * 300;
      return {
        t: 1_700_000_000_000 + i * 86_400_000,
        o: base,
        h: base * 1.01,
        l: base * 0.99,
        c: base,
        v: 1000,
      };
    });

    const blockingRegime = evaluateBtcRegime(candles, true);
    expect(blockingRegime.enabled).toBe(true);
    expect(blockingRegime.blocking).toBe(true);

    const offRegime = evaluateBtcRegime(candles, false);
    expect(offRegime.enabled).toBe(false);
    expect(offRegime.blocking).toBe(false);

    const smartDcaSignal = evaluateStrategySignal(
      "smart_dca",
      "B-BTC_USDT",
      candles,
      null,
      true,
    );
    expect(smartDcaSignal.bypassesBtcFilter).toBe(true);
    expect(smartDcaSignal.blockedByBtc).toBe(false);

    // Sinusoidal range candles produce closed trades for both bear/sideways strategies
    const rangeCandles: Candle[] = Array.from({ length: 140 }, (_, i) => {
      const price = 100 + Math.sin(i / 4) * 14;
      return {
        t: 1_700_000_000_000 + i * 86_400_000,
        o: price,
        h: price * 1.02,
        l: price * 0.98,
        c: price,
        v: 500,
      };
    });
    const dcaSim = simulate("smart_dca", rangeCandles);
    const rebSim = simulate("rebalance_basket", rangeCandles);
    expect(dcaSim.trades.length).toBeGreaterThan(0);
    expect(rebSim.trades.length).toBeGreaterThan(0);
  });
});
