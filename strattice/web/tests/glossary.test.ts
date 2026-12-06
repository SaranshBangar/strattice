import { describe, expect, it } from "vitest";
import {
  GLOSSARY,
  GLOSSARY_ENTRIES,
  findGlossarySegments,
} from "../lib/glossary";

describe("structured crypto glossary", () => {
  it("keeps unique keys/slugs, complete copy, and zero em-dashes", () => {
    const keys = new Set<string>();
    const slugs = new Set<string>();
    for (const entry of GLOSSARY_ENTRIES) {
      expect(keys.has(entry.key)).toBe(false);
      expect(slugs.has(entry.slug)).toBe(false);
      keys.add(entry.key);
      slugs.add(entry.slug);

      expect(entry.summary.length).toBeGreaterThan(10);
      expect(entry.example.length).toBeGreaterThan(10);
      expect(entry.summary).not.toContain("\u2014");
      expect(entry.example).not.toContain("\u2014");
      expect(GLOSSARY[entry.key]).toBe(entry.summary);
    }
  });

  it("tokenizes prose cleanly without partial-word matches or duplicate links", () => {
    const sample =
      "A smart trader checks the 20-day SMA, Bollinger band breakout, ATR(14), volatility, and stop-loss twice before risking capital. Another stop-loss mention stays plain.";
    const segments = findGlossarySegments(sample);
    expect(segments.map((s) => (typeof s === "string" ? s : s.text)).join("")).toBe(
      sample,
    );

    const linkedKeys = segments
      .filter((s): s is Exclude<typeof s, string> => typeof s !== "string")
      .map((s) => s.key);

    expect(linkedKeys).toContain("sma");
    expect(linkedKeys).toContain("bollinger bands");
    expect(linkedKeys).toContain("breakout");
    expect(linkedKeys).toContain("atr");
    expect(linkedKeys).toContain("volatility");
    expect(linkedKeys).toContain("stop-loss");

    // "smart" must NOT trigger SMA, and "stop-loss" links only once per paragraph
    expect(linkedKeys.filter((k) => k === "stop-loss")).toHaveLength(1);
    const smartSegments = findGlossarySegments("stay smart with risk");
    expect(smartSegments).toEqual(["stay smart with risk"]);
  });
});
