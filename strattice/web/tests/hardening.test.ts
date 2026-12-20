import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { csvCell } from "../lib/csv";
import { verifyWebhook } from "../lib/cashfree-webhook";
import {
  escapeLike,
  renderAdminEmailHtml,
  renderWeeklyDigestHtml,
  renderWeeklyDigestText,
  sanitizeEmailHeader,
  validateAdminEmailContent,
  validateWebhookUrl,
} from "../lib/email-admin";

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

describe("escapeLike wildcard defense", () => {
  it("escapes %, _, and backslash literals", () => {
    expect(escapeLike("alice")).toBe("alice");
    expect(escapeLike("50%_off\\test")).toBe("50\\%\\_off\\\\test");
  });
});

describe("admin email service validation & HTML escaping", () => {
  it("validates content, allows safe relative paths, and blocks unsafe CTA URLs & control chars", () => {
    const ok = validateAdminEmailContent({
      kind: "notification",
      subject: "  Weekly status  ",
      body: "Line one.\n\nLine two.",
      ctaLabel: "Open Account",
      ctaUrl: "/account",
      personalizeGreeting: true,
    });
    expect(ok.subject).toBe("Weekly status");
    expect(ok.ctaUrl).toBe("/account");

    expect(() =>
      validateAdminEmailContent({
        kind: "notification",
        subject: "Bad\u0007bell",
        body: "Hello",
      }),
    ).toThrow();

    expect(() =>
      validateAdminEmailContent({
        kind: "notification",
        subject: "Click here",
        body: "Body",
        ctaUrl: "javascript:alert(1)",
      }),
    ).toThrow();

    expect(() =>
      validateAdminEmailContent({
        kind: "notification",
        subject: "Redirect",
        body: "Body",
        ctaUrl: "//evil.example.com",
      }),
    ).toThrow();
  });

  it("blocks private/loopback webhook SSRF URLs and allows https Google Apps Script", () => {
    expect(
      validateWebhookUrl("https://script.google.com/macros/s/abc123/exec"),
    ).toBe("https://script.google.com/macros/s/abc123/exec");

    for (const bad of [
      "http://script.google.com/macros/s/abc/exec",
      "https://localhost/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/hook",
      "https://192.168.1.1/hook",
      "https://[::1]/hook",
    ]) {
      expect(() => validateWebhookUrl(bad)).toThrow();
    }
  });

  it("escapes HTML/script tags across subject, greeting, body, CTA, and footer", () => {
    const content = validateAdminEmailContent({
      kind: "promotional",
      eyebrow: "<b>ALERT</b>",
      subject: "<script>alert(1)</script>",
      body: 'Hello <img src=x onerror="alert(2)"> & team',
      ctaLabel: "<a href=x>Click</a>",
      ctaUrl: "/dashboard",
      footerNote: "<i>note</i>",
      personalizeGreeting: true,
    });
    const html = renderAdminEmailHtml({
      content,
      recipientName: "<b onmouseover=x>Bob</b>",
      origin: "https://www.strattice.in",
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Hi &lt;b,");
    expect(html).toContain("https://www.strattice.in/dashboard");
    expect(sanitizeEmailHeader("Hello\r\nBcc: evil@test.com")).toBe(
      "Hello  Bcc: evil@test.com",
    );
  });
});

describe("Dormant pricing & Cashfree rollout", async () => {
  const {
    PRO_PLANS,
    PRO_LAUNCH_AT_ISO,
    FREE_MAX_ACTIVE,
    isPricingEnforced,
    isCheckoutEnabled,
    isFreeStarterTemplate,
    isProTier,
  } = await import("@/lib/pricing");

  it("keeps pricing enforcement and Cashfree checkout dormant regardless of date or env", () => {
    const prevEnforce = process.env.BILLING_ENFORCE;
    const prevCheckout = process.env.PRICING_CHECKOUT_ENABLED;
    const prevAppId = process.env.CASHFREE_APP_ID;
    const prevSecret = process.env.CASHFREE_SECRET_KEY;
    try {
      const dec31 = Date.parse("2026-12-31T23:59:59+05:30");
      const jan1 = Date.parse(PRO_LAUNCH_AT_ISO);
      expect(isPricingEnforced(dec31)).toBe(false);
      expect(isPricingEnforced(jan1)).toBe(false);

      process.env.BILLING_ENFORCE = "true";
      expect(isPricingEnforced(dec31)).toBe(false);
      expect(isPricingEnforced(jan1)).toBe(false);

      process.env.PRICING_CHECKOUT_ENABLED = "true";
      process.env.CASHFREE_APP_ID = "app_test";
      process.env.CASHFREE_SECRET_KEY = "secret_test";
      expect(isCheckoutEnabled()).toBe(false);
    } finally {
      if (prevEnforce === undefined) delete process.env.BILLING_ENFORCE;
      else process.env.BILLING_ENFORCE = prevEnforce;
      if (prevCheckout === undefined) delete process.env.PRICING_CHECKOUT_ENABLED;
      else process.env.PRICING_CHECKOUT_ENABLED = prevCheckout;
      if (prevAppId === undefined) delete process.env.CASHFREE_APP_ID;
      else process.env.CASHFREE_APP_ID = prevAppId;
      if (prevSecret === undefined) delete process.env.CASHFREE_SECRET_KEY;
      else process.env.CASHFREE_SECRET_KEY = prevSecret;
    }
  });

  it("configures hybrid Pro plans and Free tier limits accurately", () => {
    expect(PRO_PLANS.pro_monthly.priceInr).toBe(199);
    expect(PRO_PLANS.pro_monthly.billingType).toBe("order");
    expect(PRO_PLANS.pro_6m.priceInr).toBe(999);
    expect(PRO_PLANS.pro_6m.billingType).toBe("order");
    expect(PRO_PLANS.pro_yearly.priceInr).toBe(1499);
    expect(PRO_PLANS.pro_yearly.billingType).toBe("order");

    expect(FREE_MAX_ACTIVE).toBe(1);
    expect(isFreeStarterTemplate("bb_breakout")).toBe(true);
    expect(isFreeStarterTemplate("donchian_trend")).toBe(true);
    expect(isFreeStarterTemplate("macd_trend")).toBe(false);
    expect(isFreeStarterTemplate("custom")).toBe(false);

    expect(isProTier("free")).toBe(false);
    expect(isProTier("pro")).toBe(true);
  });
});

describe("weekly founder digest rendering", () => {
  it("escapes untrusted signup fields and avoids em-dashes", () => {
    const payload = {
      windowLabel: "2026-11-29 to 2026-12-06",
      totalUsers: 42,
      newUsers7d: 7,
      prevUsers7d: 5,
      totalPaying: 3,
      newPaying7d: 2,
      totalActivePro: 10,
      totalLinked: 18,
      activeBots: 12,
      liveBots: 3,
      practiceBots: 9,
      trades7d: 84,
      liveTrades7d: 14,
      paperTrades7d: 70,
      activeTraders7d: 9,
      topTemplates: [{ template: "bb_breakout", count: 8 }],
      recentSignups: [
        {
          email: "trader@example.com",
          name: "<script>alert(1)</script>",
          joinedIso: "2026-12-05",
        },
      ],
    };
    const html = renderWeeklyDigestHtml(payload, "https://www.strattice.in");
    const text = renderWeeklyDigestText(payload, "https://www.strattice.in");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("+2 vs prev 7d");
    expect(html).not.toContain("\u2014");
    expect(text).toContain("New Users (7d): 7 (+2 vs prev 7d)");
    expect(text).not.toContain("Paying");
    expect(text).toContain("Active Bots: 12");
    expect(text).not.toContain("\u2014");
  });
});

describe("SSRF hex IPv4-mapped IPv6 and admin fail-closed boundary", () => {
  it("blocks hex IPv4-mapped IPv6 loopback/metadata literals", () => {
    expect(() =>
      validateWebhookUrl("https://[::ffff:7f00:1]/hook"),
    ).toThrow(/private/i);
    expect(() =>
      validateWebhookUrl("https://[::ffff:a9fe:a9fe]/latest/meta-data"),
    ).toThrow(/private/i);
    expect(() =>
      validateWebhookUrl("https://[::ffff:127.0.0.1]/hook"),
    ).toThrow(/private/i);
    expect(validateWebhookUrl("https://script.google.com/macros/s/abc/exec")).toContain(
      "script.google.com",
    );
  });

  it("fails closed when ADMIN_EMAIL env var is unset", async () => {
    vi.resetModules();
    vi.doMock("server-only", () => ({}));
    const prevAdmin = process.env.ADMIN_EMAIL;
    const prevPublic = process.env.NEXT_PUBLIC_ADMIN_EMAIL;
    delete process.env.ADMIN_EMAIL;
    process.env.NEXT_PUBLIC_ADMIN_EMAIL = "saranshbangad@gmail.com";
    const { ADMIN_EMAIL, isAdmin } = await import("../lib/admin");
    expect(ADMIN_EMAIL).toBe("");
    expect(isAdmin("saranshbangad@gmail.com")).toBe(false);
    expect(isAdmin("")).toBe(false);
    if (prevAdmin !== undefined) process.env.ADMIN_EMAIL = prevAdmin;
    if (prevPublic !== undefined) process.env.NEXT_PUBLIC_ADMIN_EMAIL = prevPublic;
    else delete process.env.NEXT_PUBLIC_ADMIN_EMAIL;
  });
});
