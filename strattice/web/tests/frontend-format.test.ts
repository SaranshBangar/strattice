import { describe, expect, it } from "vitest";
import { fmtQty, inr } from "@/lib/dashboard-format";
import { demoData } from "@/lib/demo-data";
import { strategyLabel, templateFromEngineName } from "@/lib/strategies";

describe("dashboard-format", () => {
  it("places minus sign before rupee symbol", () => {
    expect(inr(-1.8)).toBe("-₹1.80");
    expect(inr(0)).toBe("₹0.00");
    expect(inr(1499.5)).toBe("₹1,499.50");
  });

  it("preserves precision for fractional crypto quantities", () => {
    expect(fmtQty(0.0041)).toBe("0.0041");
    expect(fmtQty(0.000082)).toBe("0.000082");
    expect(fmtQty(150.25)).toBe("150.25");
    expect(fmtQty(0)).toBe("0");
  });
});

describe("engine strategy name resolution", () => {
  it("strips legacy index and immutable uuid12 suffixes", () => {
    expect(templateFromEngineName("bb_breakout")).toBe("bb_breakout");
    expect(templateFromEngineName("bb_breakout_0")).toBe("bb_breakout");
    expect(templateFromEngineName("bb_breakout_a1b2c3d4e5f6")).toBe(
      "bb_breakout",
    );
    expect(templateFromEngineName("momentum_1")).toBe("momentum");
    expect(strategyLabel("bb_breakout_a1b2c3d4e5f6")).toBe(
      "Bollinger Breakout",
    );
    expect(strategyLabel("unknown_custom_thing")).toBe("unknown_custom_thing");
  });
});

describe("demoData accounting invariants", () => {
  it("keeps open positions and trade notionals within the ₹1,000 paper book", () => {
    const d = demoData();
    expect(d.openCost).toBeLessThan(1000);
    expect(d.latestEquity.equity - d.openCost).toBeGreaterThan(0);
    for (const t of d.trades) {
      expect(t.notional).toBeLessThan(1000);
    }
    expect(d.latestEquity.equity).toBeCloseTo(1000 + d.stats.paperPnl, 2);
  });
});

describe("Asia/Kolkata SSR/client date formatting consistency", () => {
  it("formats dates identically across locales/timezones when timeZone is explicit", () => {
    const sampleUnixMs = Date.UTC(2026, 11, 5, 20, 30, 0); // 2026-12-06 02:00 IST
    const fmt = (ms: number) =>
      new Date(ms).toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "2-digit",
        timeZone: "Asia/Kolkata",
      });
    expect(fmt(sampleUnixMs)).toMatch(/06 Dec 26/);
  });
});
