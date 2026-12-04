import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { csvCell } from "../lib/csv";
import { verifyWebhook } from "../lib/cashfree-webhook";

describe("csvCell formula-injection defense", () => {
  it("neutralizes formula prefixes including after leading whitespace", () => {
    expect(csvCell("=CMD|calc")).toBe("'=CMD|calc");
    expect(csvCell(" =HYPERLINK(\"https://x\")")).toBe(
      "\"' =HYPERLINK(\"\"https://x\"\")\"",
    );
    expect(csvCell("  +1+1")).toBe("'  +1+1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tfoo")).toBe("'\tfoo");
  });

  it("preserves plain negative numbers and quotes CR/LF/comma", () => {
    expect(csvCell(-123.45)).toBe("-123.45");
    expect(csvCell(" -42.5")).toBe(" -42.5");
    expect(csvCell("a,b\r\nc")).toBe('"a,b\r\nc"');
  });
});

describe("verifyWebhook replay protection", () => {
  it("accepts fresh valid signatures and rejects stale or malformed timestamps", () => {
    process.env.CASHFREE_SECRET_KEY = "unit_test_secret";
    const body = JSON.stringify({ type: "SUBSCRIPTION_PAYMENT_SUCCESS" });
    const now = 1_800_000_000_000;
    const freshTs = String(Math.floor(now / 1000));
    const sig = createHmac("sha256", "unit_test_secret")
      .update(freshTs + body)
      .digest("base64");

    expect(verifyWebhook(body, sig, freshTs, now)).toBe(true);
    expect(verifyWebhook(body, sig, "", now)).toBe(false);

    const staleTs = String(Math.floor((now - 6 * 60 * 1000) / 1000));
    const staleSig = createHmac("sha256", "unit_test_secret")
      .update(staleTs + body)
      .digest("base64");
    expect(verifyWebhook(body, staleSig, staleTs, now)).toBe(false);
  });
});
