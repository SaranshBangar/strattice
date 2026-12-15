import "server-only";
import { createHmac } from "node:crypto";
import type { Exchange } from "./exchanges";

const PRIMARY_STATIC_IP =
  (process.env.NEXT_PUBLIC_OUTBOUND_STATIC_IPS ?? "")
    .split(",")[0]
    ?.trim() || "54.195.3.54";

export interface CredentialVerification {
  status: "verified" | "ip_blocked" | "invalid_key" | "unreachable";
  quoteCurrency: "INR" | "USDT";
  availableBalance?: number;
  message: string;
}

export async function verifyExchangeCredentials(
  exchange: Exchange,
  apiKey: string,
  secret: string,
): Promise<CredentialVerification> {
  const quoteCurrency = exchange === "binance" ? "USDT" : "INR";
  try {
    if (exchange === "coindcx") {
      const body = JSON.stringify({ timestamp: Date.now() });
      const sig = createHmac("sha256", secret).update(body).digest("hex");
      const r = await fetch("https://api.coindcx.com/exchange/v1/users/balances", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-AUTH-APIKEY": apiKey,
          "X-AUTH-SIGNATURE": sig,
        },
        body,
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      if (r.ok) {
        const rows = (await r.json().catch(() => [])) as Array<{
          currency?: string;
          balance?: string | number;
        }>;
        const inr = Array.isArray(rows)
          ? rows.find((b) => String(b?.currency || "").toUpperCase() === "INR")
          : undefined;
        const bal = inr ? Number(inr.balance ?? 0) : 0;
        return {
          status: "verified",
          quoteCurrency,
          availableBalance: Number.isFinite(bal) ? bal : 0,
          message: `Verified on CoinDCX · available balance ₹${(Number.isFinite(bal) ? bal : 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`,
        };
      }
      const txt = (await r.text().catch(() => "")).slice(0, 240);
      if (/ip|whitelist|allowlist|forbidden/i.test(txt) || r.status === 403) {
        return {
          status: "ip_blocked",
          quoteCurrency,
          message: `Keys saved! CoinDCX IP-restricted this web check (normal if whitelisted to Strattice static IP ${PRIMARY_STATIC_IP}).`,
        };
      }
      return {
        status: "invalid_key",
        quoteCurrency,
        message: `CoinDCX rejected these credentials (HTTP ${r.status}). Double-check API key, secret, and Spot Trading permissions.`,
      };
    }

    // Binance GET /api/v3/account
    const qs = `timestamp=${Date.now()}&recvWindow=5000`;
    const sig = createHmac("sha256", secret).update(qs).digest("hex");
    const r = await fetch(
      `https://api.binance.com/api/v3/account?${qs}&signature=${sig}`,
      {
        headers: { "X-MBX-APIKEY": apiKey },
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      },
    );
    if (r.ok) {
      const data = (await r.json().catch(() => ({}))) as {
        balances?: Array<{ asset?: string; free?: string }>;
      };
      const usdt = Array.isArray(data?.balances)
        ? data.balances.find((b) => String(b?.asset || "").toUpperCase() === "USDT")
        : undefined;
      const bal = usdt ? Number(usdt.free ?? 0) : 0;
      return {
        status: "verified",
        quoteCurrency,
        availableBalance: Number.isFinite(bal) ? bal : 0,
        message: `Verified on Binance · available balance $${(Number.isFinite(bal) ? bal : 0).toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
      };
    }
    const txt = (await r.text().catch(() => "")).slice(0, 240);
    if (r.status === 451 || /ip|whitelist|restricted/i.test(txt)) {
      return {
        status: "ip_blocked",
        quoteCurrency,
        message: `Keys saved! Binance blocked the web region/IP check (orders route through Strattice static IP ${PRIMARY_STATIC_IP}).`,
      };
    }
    return {
      status: "invalid_key",
      quoteCurrency,
      message: `Binance rejected these credentials (HTTP ${r.status}). Verify key, secret, and Spot Trading permission.`,
    };
  } catch {
    return {
      status: "unreachable",
      quoteCurrency,
      message:
        "Keys saved, but exchange verification timed out. Practice Mode works immediately; Real Money will check again on next poll.",
    };
  }
}
