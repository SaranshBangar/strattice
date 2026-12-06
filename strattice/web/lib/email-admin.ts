// Shared validation, template definitions, and pure HTML/text builders for
// Strattice's admin email service. Free of "server-only" so both Client UI
// components (template presets, snippet, types) and Vitest unit tests can
// import it cleanly.

export const BRAND = "Strattice";
export const GOLD = "#C9A24B";

export type EmailProvider = "smtp" | "resend" | "webhook";
export type AdminEmailKind = "notification" | "promotional";

export type AdminEmailSegment =
  | ""
  | "verified"
  | "linked"
  | "no_keys"
  | "bot_active"
  | "bot_live"
  | "bot_practice"
  | "linked_bot_off"
  | "suppressed";

export interface AdminEmailFilter {
  segment: AdminEmailSegment;
  exchange: "" | "coindcx" | "binance";
  tier: "" | "free" | "starter" | "plus" | "pro" | "max";
  q: string;
  excludedUserIds: string[];
}

export interface AdminEmailContent {
  kind: AdminEmailKind;
  eyebrow?: string;
  subject: string;
  body: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
  personalizeGreeting: boolean;
}

export interface PredefinedEmailTemplate {
  id: string;
  label: string;
  description: string;
  kind: AdminEmailKind;
  eyebrow: string;
  subject: string;
  body: string;
  ctaLabel: string;
  ctaUrl: string;
  footerNote: string;
  recommendedSegment?: AdminEmailSegment;
}

export const STRATTICE_EMAIL_TEMPLATES: PredefinedEmailTemplate[] = [
  {
    id: "founder-return-update",
    label: "Founder update: back building Strattice",
    description:
      "Personal note to all users letting them know you are back from hiatus and focused on shipping Strattice long-term.",
    kind: "promotional",
    eyebrow: "FOUNDER NOTE",
    subject: "I'm back building Strattice, and I'm serious about it",
    body:
      "After a quiet hiatus over the last few months, I am back actively building and shipping Strattice every week.\n\nIf you tried Strattice earlier, thank you for sticking around and trusting us with your feedback. I am treating Strattice as a long-term product: simpler plain-English onboarding (Practice Mode first, zero real money at risk until you explicitly switch), CoinDCX and Binance support, permanent static IPs for reliable exchange whitelisting, a custom strategy builder with multi-window backtests, and steady weekly updates.\n\nOver the coming weeks I'll keep tightening strategy quality, execution reliability, and education for traders getting started.\n\nIf there is anything that felt confusing, broken, or missing when you last logged in, hit reply and tell me bluntly. I read every reply myself.",
    ctaLabel: "See What's New on Strattice",
    ctaUrl: "/dashboard",
    footerNote: "Glad to be back building for you. - Saransh, Founder of Strattice",
  },
  {
    id: "launch-announcement",
    label: "Grand launch & early access welcome",
    description:
      "Announce new features or early-access launch updates across your active user base.",
    kind: "promotional",
    eyebrow: "PRODUCT UPDATE",
    subject: "Strattice is ready: start practicing in 1 click",
    body:
      "We just rolled out a much smoother onboarding experience on Strattice.\n\nOnce you link your CoinDCX or Binance keys (with withdrawals disabled), you can launch a proven Bitcoin starter strategy in Practice Mode with a single click and zero real money at risk.",
    ctaLabel: "Open Account Setup",
    ctaUrl: "/account",
    footerNote:
      "Questions or feedback? Reply directly to this email anytime.",
  },
  {
    id: "connect-keys-nudge",
    label: "Finish connecting exchange keys",
    description:
      "Nudge signed-up users who have not linked their CoinDCX or Binance API keys yet.",
    kind: "notification",
    eyebrow: "ONBOARDING",
    subject: "Your Strattice account is ready for Practice Mode",
    body:
      "You created your Strattice account, and the only step left is connecting your CoinDCX or Binance API key (read + spot trading only, withdrawals off).\n\nStep-by-step instructions and our permanent static IPs are waiting on your Account page. Everything starts in safe Practice Mode with virtual money.",
    ctaLabel: "Connect Exchange Keys",
    ctaUrl: "/account",
    footerNote:
      "Strattice never holds your funds and cannot withdraw from your exchange.",
    recommendedSegment: "no_keys",
  },
  {
    id: "static-ip-update",
    label: "Static outbound IPs ready for whitelisting",
    description:
      "Notify users with linked accounts that permanent static IPs are live for CoinDCX and Binance.",
    kind: "notification",
    eyebrow: "INFRASTRUCTURE",
    subject: "Permanent static IPs are now live on Strattice",
    body:
      "Strattice now routes all authenticated CoinDCX and Binance API requests through dedicated static IPv4 addresses.\n\nVisit your Account page to copy our current static IPs for your exchange key allowlist and keep Real Money execution running smoothly without 90-day key expiry.",
    ctaLabel: "View Static IPs",
    ctaUrl: "/account",
    footerNote:
      "Practice Mode continues working using public market data without extra setup.",
    recommendedSegment: "linked",
  },
  {
    id: "start-practice-bot",
    label: "Turn on your Practice Mode bot",
    description:
      "Prompt users who linked keys but haven't switched their bot ON yet.",
    kind: "notification",
    eyebrow: "GET STARTED",
    subject: "Ready to test a strategy on live market prices?",
    body:
      "Your exchange account is already linked on Strattice, and your bot is currently off.\n\nUse the 1-click starter button on your Account page to launch a strategy in Practice Mode and watch live virtual trades appear on your Dashboard.",
    ctaLabel: "Launch in Practice Mode",
    ctaUrl: "/account",
    footerNote:
      "Switch to Real Money only after Practice Mode earns your confidence.",
    recommendedSegment: "linked_bot_off",
  },
  {
    id: "maintenance-notice",
    label: "Scheduled maintenance notice",
    description:
      "Alert active bot operators ahead of planned server updates or restarts.",
    kind: "notification",
    eyebrow: "SERVICE NOTICE",
    subject: "Brief scheduled update on Strattice",
    body:
      "We are applying an update to the Strattice trading server shortly.\n\nExisting open positions continue to be tracked with their protective stop-losses and take-profits automatically once the server finishes its restart.",
    ctaLabel: "Check Dashboard",
    ctaUrl: "/dashboard",
    footerNote: "Your bot state and strategy settings remain unchanged.",
    recommendedSegment: "bot_active",
  },
  {
    id: "email-opt-out",
    label: "Broadcast opt-out confirmation",
    description:
      "Confirm to an excluded user that they have been removed from routine broadcast emails.",
    kind: "notification",
    eyebrow: "EMAIL PREFERENCES",
    subject: "You have been removed from Strattice broadcast emails",
    body:
      "As requested or updated by our admin team, your email address has been removed from Strattice broadcast and announcement emails.\n\nEssential account security emails and trade alerts you configure in Settings remain available whenever you sign in.",
    ctaLabel: "Open Notification Settings",
    ctaUrl: "/settings",
    footerNote: "You can review your alert preferences anytime.",
    recommendedSegment: "suppressed",
  },
  {
    id: "new-year-pro-gift",
    label: "New Year pricing & 1-year Pro gift",
    description:
      "Give early-access users a 1-month heads-up for 1 Jan 2027 Pro pricing and confirm their 1-year free Pro gift.",
    kind: "promotional",
    eyebrow: "EARLY ACCESS REWARD",
    subject: "1 year of Strattice Pro is on us (new plans launch 1 Jan 2027)",
    body:
      "Thank you for being part of Strattice early access. As a token of appreciation, your account is receiving 1 full year of Strattice Pro completely free through 1 January 2028.\n\nEverything remains free for all users throughout December. Starting 1 January 2027, Strattice will introduce a simple Free vs. Pro split (₹199/mo, ₹999 for 6 months, or ₹1,499/yr): Free stays open for Practice Mode with Bollinger Breakout & Donchian Trend, while Pro unlocks Real Money execution, all 6 templates + AI Forecast, the Custom Strategy Builder, and unlimited active strategies.\n\nNo card or action is needed from you to claim your free year.",
    ctaLabel: "View Your Plan Status",
    ctaUrl: "/billing",
    footerNote: "Happy early trading, and thank you for building with us.",
  },
];

export const APPS_SCRIPT_SNIPPET = `function doPost(e) {
  var d = JSON.parse(e.postData.contents);
  GmailApp.sendEmail(d.to, d.subject, d.text || "", {
    htmlBody: d.html || d.text,
    name: d.fromName || "Strattice",
    replyTo: d.replyTo || ""
  });
  return ContentService.createTextOutput(JSON.stringify({ ok: true }))
    .setMimeType(ContentService.MimeType.JSON);
}`;

/** Escape SQL LIKE wildcards (`\`, `%`, `_`) so user search terms match literally. */
export function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

/** Strip CR/LF/NUL characters so header fields cannot inject SMTP headers. */
export function sanitizeEmailHeader(s: string): string {
  return s.replace(/[\r\n\0]/g, " ").trim();
}

export function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Resolve CTA URL against origin while blocking dangerous protocols (`javascript:`, `//evil.com`). */
export function resolveCtaUrl(
  ctaUrl: string | undefined,
  origin: string,
): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const raw = (ctaUrl ?? "").trim();
  if (!raw) return cleanOrigin;
  if (raw.startsWith("/")) {
    if (raw.startsWith("//") || /[\r\n\0]/.test(raw)) {
      throw new Error("CTA URL path must stay within Strattice.");
    }
    return `${cleanOrigin}${raw}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Enter a valid CTA URL starting with https:// or /");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("CTA URL must use http://, https://, or a relative / path.");
  }
  return parsed.toString();
}

function isPrivateIpv4Octets(octets: number[]): boolean {
  if (
    octets.length !== 4 ||
    octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)
  ) {
    return true;
  }
  const [a, b] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

export function isDisallowedHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !h ||
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return true;
  }
  // IPv4 literal check
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    return isPrivateIpv4Octets(m.slice(1).map(Number));
  }
  // IPv6 loopback / ULA / link-local / dotted or hex IPv4-mapped literal checks
  if (h.includes(":")) {
    const v4Dotted =
      /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (v4Dotted) return isPrivateIpv4Octets(v4Dotted.slice(1).map(Number));
    const v4Hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
    if (v4Hex) {
      const hi = parseInt(v4Hex[1], 16);
      const lo = parseInt(v4Hex[2], 16);
      return isPrivateIpv4Octets([
        (hi >> 8) & 255,
        hi & 255,
        (lo >> 8) & 255,
        lo & 255,
      ]);
    }
    if (
      h === "::" ||
      h === "::1" ||
      h.startsWith("fe80:") ||
      h.startsWith("fc") ||
      h.startsWith("fd")
    ) {
      return true;
    }
  }
  return false;
}

/** Validate an outbound webhook URL (HTTPS required, no private/loopback SSRF targets). */
export function validateWebhookUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500 || /[\r\n\0\s]/.test(trimmed)) {
    throw new Error("Enter a valid webhook URL.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid https:// webhook URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Webhook URL must use https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Webhook URL cannot contain embedded credentials.");
  }
  if (isDisallowedHost(parsed.hostname)) {
    throw new Error("Webhook URL cannot target local or private network hosts.");
  }
  return parsed.toString();
}

function hasDisallowedControlChars(s: string, multiline: boolean): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 10 || code === 13) {
      if (!multiline) return true;
      continue;
    }
    if (code === 9) continue;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function validateAdminEmailContent(raw: unknown): AdminEmailContent {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Email payload must be an object.");
  }
  const r = raw as Record<string, unknown>;
  const kind: AdminEmailKind =
    r.kind === "promotional" ? "promotional" : "notification";

  const subject = String(r.subject ?? "").trim();
  if (!subject || subject.length > 160 || hasDisallowedControlChars(subject, false)) {
    throw new Error("Subject must be 1 to 160 printable characters.");
  }

  const body = String(r.body ?? "").trim();
  if (!body || body.length > 4000 || hasDisallowedControlChars(body, true)) {
    throw new Error("Body must be 1 to 4000 characters without control characters.");
  }

  const eyebrow =
    r.eyebrow != null && String(r.eyebrow).trim()
      ? sanitizeEmailHeader(String(r.eyebrow)).slice(0, 60)
      : undefined;
  const ctaLabel =
    r.ctaLabel != null && String(r.ctaLabel).trim()
      ? sanitizeEmailHeader(String(r.ctaLabel)).slice(0, 60)
      : undefined;
  const rawCtaUrl =
    r.ctaUrl != null && String(r.ctaUrl).trim()
      ? String(r.ctaUrl).trim().slice(0, 300)
      : undefined;
  if (rawCtaUrl) {
    resolveCtaUrl(rawCtaUrl, "https://www.strattice.in");
  }
  const footerNote =
    r.footerNote != null && String(r.footerNote).trim()
      ? sanitizeEmailHeader(String(r.footerNote)).slice(0, 300)
      : undefined;

  return {
    kind,
    eyebrow,
    subject: sanitizeEmailHeader(subject),
    body: body.replace(/\r\n/g, "\n"),
    ctaLabel,
    ctaUrl: rawCtaUrl,
    footerNote,
    personalizeGreeting: r.personalizeGreeting !== false,
  };
}

export function renderAdminEmailText(opts: {
  content: AdminEmailContent;
  recipientName?: string | null;
  origin: string;
}): string {
  const { content, recipientName, origin } = opts;
  const firstName = recipientName?.trim().split(/\s+/)[0];
  const greeting =
    content.personalizeGreeting && firstName ? `Hi ${firstName},\n\n` : "";
  const label =
    content.eyebrow ||
    (content.kind === "promotional" ? "PRODUCT UPDATE" : "NOTIFICATION");
  const ctaHref = resolveCtaUrl(content.ctaUrl, origin);
  const ctaText = content.ctaLabel || `Open ${BRAND}`;
  const note = content.footerNote ? `\n${content.footerNote}\n` : "";

  return (
    `${BRAND}\n${label}\n\n` +
    `${content.subject}\n\n` +
    `${greeting}${content.body}\n\n` +
    `${ctaText}: ${ctaHref}\n` +
    `${note}` +
    `\nNotification settings: ${origin.replace(/\/+$/, "")}/settings\n`
  );
}

export function renderAdminEmailHtml(opts: {
  content: AdminEmailContent;
  recipientName?: string | null;
  origin: string;
}): string {
  const { content, recipientName, origin } = opts;
  const cleanOrigin = origin.replace(/\/+$/, "");
  const label =
    content.eyebrow ||
    (content.kind === "promotional" ? "PRODUCT UPDATE" : "NOTIFICATION");
  const firstName = recipientName?.trim().split(/\s+/)[0];
  const rawParagraphs = content.body
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const paragraphs =
    content.personalizeGreeting && firstName
      ? [`Hi ${firstName},`, ...rawParagraphs]
      : rawParagraphs;

  const bodyHtml = paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 14px;color:#AEB6C8;font-size:14px;line-height:1.65;">${escHtml(p).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");

  const ctaHref = resolveCtaUrl(content.ctaUrl, cleanOrigin);
  const ctaLabel = content.ctaLabel || `Open ${BRAND}`;
  const footerNote = content.footerNote
    ? `<p style="margin:18px 0 0;color:#5A6379;font-size:12px;line-height:1.6;">${escHtml(content.footerNote)}</p>`
    : "";

  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#0B0D12;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0B0D12;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="520" cellpadding="0" cellspacing="0"
        style="max-width:520px;width:100%;background:#131722;border:1px solid #232838;border-radius:14px;
        font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
        <tr><td style="padding:28px 32px 8px;">
          <img src="${escHtml(cleanOrigin)}/favicon-180.png" width="34" height="34" alt="${BRAND} logo"
            style="display:block;width:34px;height:34px;border-radius:8px;">
          <div style="margin-top:12px;font-size:19px;font-weight:600;letter-spacing:-0.5px;color:#E6E9F0;">
            stra<span style="color:${GOLD};">tt</span>ice
          </div>
        </td></tr>
        <tr><td style="padding:10px 32px 28px;">
          <div style="margin-bottom:8px;font-size:11px;font-weight:600;letter-spacing:0.12em;text-transform:uppercase;color:${GOLD};">
            ${escHtml(label)}
          </div>
          <h1 style="margin:0 0 14px;font-size:19px;line-height:1.35;font-weight:600;color:#E6E9F0;">${escHtml(content.subject)}</h1>
          ${bodyHtml}
          <a href="${escHtml(ctaHref)}"
            style="display:inline-block;margin-top:6px;padding:11px 22px;background:${GOLD};
            color:#0B0D12;text-decoration:none;border-radius:8px;font-size:14px;font-weight:700;">${escHtml(ctaLabel)}</a>
          ${footerNote}
        </td></tr>
        <tr><td style="padding:18px 32px;border-top:1px solid #232838;">
          <p style="margin:0;color:#5A6379;font-size:11px;line-height:1.6;">
            ${BRAND}: automated crypto strategies on CoinDCX and Binance.<br>
            You received this because you have a ${BRAND} account ·
            <a href="${escHtml(cleanOrigin)}/settings" style="color:${GOLD};text-decoration:none;">Notification settings</a>
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

// ---------- weekly Sunday developer digest ----------
export interface WeeklyDigestPayload {
  windowLabel: string;
  totalUsers: number;
  newUsers7d: number;
  prevUsers7d: number;
  totalPaying: number;
  newPaying7d: number;
  totalActivePro: number;
  totalLinked: number;
  activeBots: number;
  liveBots: number;
  practiceBots: number;
  trades7d: number;
  liveTrades7d: number;
  paperTrades7d: number;
  activeTraders7d: number;
  topTemplates: { template: string; count: number }[];
  recentSignups: { email: string; name: string | null; joinedIso: string }[];
}

function deltaLabel(curr: number, prev: number): string {
  const diff = curr - prev;
  if (diff === 0) return "flat vs prev 7d";
  return `${diff > 0 ? "+" : ""}${diff} vs prev 7d`;
}

export function renderWeeklyDigestText(
  digest: WeeklyDigestPayload,
  origin: string,
): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const tplLines = digest.topTemplates.length
    ? digest.topTemplates
        .map((t, i) => `  ${i + 1}. ${t.template} (${t.count} active)`)
        .join("\n")
    : "  none";
  const signupLines = digest.recentSignups.length
    ? digest.recentSignups
        .map(
          (u) =>
            `  - ${u.email}${u.name ? ` (${u.name})` : ""} [${u.joinedIso}]`,
        )
        .join("\n")
    : "  no new signups yet";

  return (
    `${BRAND} · Weekly Sunday Developer Digest (${digest.windowLabel})\n\n` +
    `New Users (7d): ${digest.newUsers7d} (${deltaLabel(digest.newUsers7d, digest.prevUsers7d)}) | Total Users: ${digest.totalUsers}\n` +
    `New Paying Users (7d): ${digest.newPaying7d} | Total Paying (Cashfree): ${digest.totalPaying} (All active Pro: ${digest.totalActivePro})\n` +
    `Linked Exchange Accounts: ${digest.totalLinked}\n` +
    `Active Bots: ${digest.activeBots} (${digest.liveBots} Real Money / ${digest.practiceBots} Practice Mode)\n` +
    `Trades (7d): ${digest.trades7d} (${digest.liveTrades7d} live / ${digest.paperTrades7d} practice) across ${digest.activeTraders7d} user(s)\n\n` +
    `Top Active Strategy Templates:\n${tplLines}\n\n` +
    `Latest Signups:\n${signupLines}\n\n` +
    `Open Admin Console: ${cleanOrigin}/admin\n`
  );
}

export function renderWeeklyDigestHtml(
  digest: WeeklyDigestPayload,
  origin: string,
): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const kpiRow = (label: string, value: string, sub?: string) => `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid #232838;color:#828AA0;font-size:13px;vertical-align:top;">${escHtml(label)}</td>
      <td style="padding:10px 0;border-bottom:1px solid #232838;text-align:right;vertical-align:top;">
        <div style="color:#E6E9F0;font-size:14px;font-weight:700;">${escHtml(value)}</div>
        ${sub ? `<div style="margin-top:2px;color:#5A6379;font-size:11px;">${escHtml(sub)}</div>` : ""}
      </td>
    </tr>`;

  const topTemplatesHtml = digest.topTemplates.length
    ? digest.topTemplates
        .map(
          (t) =>
            `<li style="margin:0 0 4px;color:#AEB6C8;font-size:12px;"><code style="color:#E6E9F0;">${escHtml(t.template)}</code> (${t.count} active)</li>`,
        )
        .join("")
    : `<li style="color:#5A6379;font-size:12px;">No enabled strategies yet.</li>`;

  const recentSignupsHtml = digest.recentSignups.length
    ? digest.recentSignups
        .map(
          (u) =>
            `<li style="margin:0 0 4px;color:#AEB6C8;font-size:12px;">${escHtml(u.email)}${u.name ? ` (${escHtml(u.name)})` : ""} <span style="color:#5A6379;">· ${escHtml(u.joinedIso)}</span></li>`,
        )
        .join("")
    : `<li style="color:#5A6379;font-size:12px;">No signups recorded.</li>`;

  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#0B0D12;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0B0D12;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="540" cellpadding="0" cellspacing="0"
        style="max-width:540px;width:100%;background:#131722;border:1px solid #232838;border-radius:14px;
        font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
        <tr><td style="padding:28px 32px 10px;">
          <div style="font-size:11px;font-weight:600;letter-spacing:0.12em;text-transform:uppercase;color:${GOLD};">
            WEEKLY SUNDAY DIGEST · ${escHtml(digest.windowLabel)}
          </div>
          <h1 style="margin:8px 0 6px;font-size:20px;font-weight:600;color:#E6E9F0;">
            stra<span style="color:${GOLD};">tt</span>ice developer metrics
          </h1>
          <p style="margin:0;color:#828AA0;font-size:13px;line-height:1.5;">
            7-day snapshot of user signups, paid Pro conversions, bot activity, and executed trades.
          </p>
        </td></tr>
        <tr><td style="padding:8px 32px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            ${kpiRow("New users (7d)", `${digest.newUsers7d}`, `${digest.totalUsers} total · ${deltaLabel(digest.newUsers7d, digest.prevUsers7d)}`)}
            ${kpiRow("New paying users (7d)", `${digest.newPaying7d}`, `${digest.totalPaying} paid via Cashfree · ${digest.totalActivePro} active Pro total`)}
            ${kpiRow("Linked exchange keys", `${digest.totalLinked}`, "CoinDCX & Binance accounts ready")}
            ${kpiRow("Active bots", `${digest.activeBots}`, `${digest.liveBots} Real Money · ${digest.practiceBots} Practice Mode`)}
            ${kpiRow("Trades executed (7d)", `${digest.trades7d}`, `${digest.liveTrades7d} live · ${digest.paperTrades7d} practice · ${digest.activeTraders7d} active trader(s)`)}
          </table>
        </td></tr>
        <tr><td style="padding:4px 32px 16px;">
          <div style="margin-bottom:6px;font-size:11px;font-weight:600;letter-spacing:0.1em;text-transform:uppercase;color:#828AA0;">
            Top Enabled Templates
          </div>
          <ul style="margin:0 0 14px;padding-left:18px;">${topTemplatesHtml}</ul>
          <div style="margin-bottom:6px;font-size:11px;font-weight:600;letter-spacing:0.1em;text-transform:uppercase;color:#828AA0;">
            Latest Signups
          </div>
          <ul style="margin:0 0 18px;padding-left:18px;">${recentSignupsHtml}</ul>
          <a href="${escHtml(cleanOrigin)}/admin"
            style="display:inline-block;padding:11px 22px;background:${GOLD};color:#0B0D12;
            text-decoration:none;border-radius:8px;font-size:14px;font-weight:700;">Open Admin Console</a>
        </td></tr>
        <tr><td style="padding:16px 32px;border-top:1px solid #232838;">
          <p style="margin:0;color:#5A6379;font-size:11px;line-height:1.5;">
            Sent automatically every Sunday by the Strattice Developer Digest service.
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}
