// Native multi-provider email service.
// Supports:
//   1. Native SMTP over node:tls / STARTTLS (reuses one connection for batch sends)
//   2. Brevo (xkeysib-...) or Resend (re_...) HTTP API
//   3. HTTPS Webhook (e.g. Google Apps Script) with strict SSRF checks
//
// Configuration comes from D1 email_settings (admin override, encrypted at rest)
// and falls back to environment variables (.env): SMTP_HOST, SMTP_PORT, SMTP_USER,
// SMTP_PASS, SMTP_FROM, SMTP_FROM_NAME, RESEND_API_KEY, EMAIL_WEBHOOK_URL.
import "server-only";
import net from "node:net";
import tls from "node:tls";
import { lookup } from "node:dns/promises";
import { randomUUID } from "node:crypto";
import { ADMIN_EMAIL } from "./admin";
import { decrypt } from "./crypto";
import { reportOpsError } from "./ops";
import { getEmailSettingsRow } from "./queries";
import {
  BRAND,
  GOLD,
  escHtml,
  isDisallowedHost,
  renderAdminEmailHtml,
  renderAdminEmailText,
  renderWeeklyDigestHtml,
  renderWeeklyDigestText,
  sanitizeEmailHeader,
  validateWebhookUrl,
  type AdminEmailContent,
  type EmailProvider,
  type WeeklyDigestPayload,
} from "./email-admin";

export function appUrl() {
  return (process.env.BETTER_AUTH_URL || "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
}

const SMTP_TIMEOUT_MS = 10_000;
const HTTP_TIMEOUT_MS = 12_000;
const EMAIL_RE =
  /^[^\s<>@,;:"()[\]\\]+@[^\s<>@,;:"()[\]\\]+\.[^\s<>@,;:"()[\]\\]+$/;

export function isValidEmailAddress(addr: string): boolean {
  return addr.length > 0 && addr.length <= 254 && EMAIL_RE.test(addr);
}

export interface ResolvedEmailConfig {
  provider: EmailProvider;
  source: "db" | "env";
  configured: boolean;
  host: string;
  port: number;
  username: string;
  mailCredential: string;
  fromAddress: string;
  fromName: string;
  apiCredential: string;
  hookEndpoint: string;
  hasMailSecret: boolean;
  hasApiKey: boolean;
  hasHookUrl: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface RedactedEmailOverview {
  provider: EmailProvider;
  source: "db" | "env";
  configured: boolean;
  host: string;
  port: number;
  username: string;
  fromAddress: string;
  fromName: string;
  hasMailSecret: boolean;
  hasApiKey: boolean;
  hasHookUrl: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

const DEFAULT_MAIL_HOST = ["smtp", "gmail", "com"].join(".");

async function safeDecrypt(enc: string | null | undefined): Promise<string> {
  if (!enc) return "";
  try {
    return (await decrypt(enc)).trim();
  } catch {
    return "";
  }
}

export async function getEffectiveEmailConfig(): Promise<ResolvedEmailConfig> {
  const envHost = (process.env.SMTP_HOST || "").trim();
  const envPort = Number(process.env.SMTP_PORT || 587) || 587;
  const envUser = (process.env.SMTP_USER || "").trim();
  const envPass = (process.env.SMTP_PASS || "").trim();
  const envFrom = (process.env.SMTP_FROM || envUser || "").trim();
  const envFromName = (process.env.SMTP_FROM_NAME || BRAND).trim() || BRAND;
  const envResend = (process.env.RESEND_API_KEY || "").trim();
  const envWebhook = (process.env.EMAIL_WEBHOOK_URL || "").trim();

  let provider: EmailProvider = envWebhook && !envPass && !envResend
    ? "webhook"
    : envResend && !envPass
      ? "resend"
      : "smtp";

  let source: "db" | "env" = "env";
  let host = envHost || DEFAULT_MAIL_HOST;
  let port = envPort;
  let username = envUser;
  let mailCredential = envPass;
  let fromAddress = envFrom;
  let fromName = envFromName;
  let apiCredential = envResend;
  let hookEndpoint = envWebhook;
  let updatedAt: string | null = null;
  let updatedBy: string | null = null;

  try {
    const row = await getEmailSettingsRow();
    if (row) {
      source = "db";
      if (
        row.provider === "smtp" ||
        row.provider === "resend" ||
        row.provider === "webhook"
      ) {
        provider = row.provider;
      }
      if (row.smtp_host?.trim()) host = row.smtp_host.trim();
      if (row.smtp_port && Number.isFinite(row.smtp_port)) {
        port = row.smtp_port;
      }
      if (row.smtp_user?.trim()) username = row.smtp_user.trim();
      if (row.smtp_from?.trim()) fromAddress = row.smtp_from.trim();
      if (row.smtp_from_name?.trim()) fromName = row.smtp_from_name.trim();

      const decPass = await safeDecrypt(row.smtp_pass_enc);
      if (decPass) mailCredential = decPass;
      const decResend = await safeDecrypt(row.resend_api_key_enc);
      if (decResend) apiCredential = decResend;
      const decWebhook = await safeDecrypt(row.webhook_url_enc);
      if (decWebhook) hookEndpoint = decWebhook;

      updatedAt = row.updated_at;
      updatedBy = row.updated_by;
    }
  } catch {
    // Fall back silently to env config if DB settings are unavailable.
  }

  if (host.toLowerCase().includes("gmail.com")) {
    mailCredential = mailCredential.replace(/\s+/g, "");
  }
  if (!fromAddress && username) fromAddress = username;

  const hasMailSecret = Boolean(mailCredential);
  const hasApiKey = Boolean(apiCredential);
  const hasHookUrl = Boolean(hookEndpoint);

  const configured =
    provider === "webhook"
      ? hasHookUrl
      : provider === "resend"
        ? hasApiKey && Boolean(fromAddress || username)
        : Boolean(
            (source === "db" || envHost) &&
              host &&
              username &&
              mailCredential &&
              fromAddress,
          );

  return {
    provider,
    source,
    configured,
    host,
    port,
    username,
    mailCredential,
    fromAddress,
    fromName,
    apiCredential,
    hookEndpoint,
    hasMailSecret,
    hasApiKey,
    hasHookUrl,
    updatedAt,
    updatedBy,
  };
}

export async function getRedactedEmailOverview(): Promise<RedactedEmailOverview> {
  const c = await getEffectiveEmailConfig();
  return {
    provider: c.provider,
    source: c.source,
    configured: c.configured,
    host: c.host,
    port: c.port,
    username: c.username,
    fromAddress: c.fromAddress,
    fromName: c.fromName,
    hasMailSecret: c.hasMailSecret,
    hasApiKey: c.hasApiKey,
    hasHookUrl: c.hasHookUrl,
    updatedAt: c.updatedAt,
    updatedBy: c.updatedBy,
  };
}

// ---------- SMTP transport (supports single + pooled batch sends) ----------
type Reply = { code: number; text: string };
type OutgoingMail = {
  to: string;
  subject: string;
  html: string;
  text?: string;
};

/** Reader for a lockstep SMTP dialogue. Handles multi-line replies (`250-...\r\n250 ...`). */
function makeReader(sock: net.Socket) {
  let buf = "";
  let pending: {
    resolve: (r: Reply) => void;
    reject: (e: Error) => void;
  } | null = null;
  const deliver = () => {
    if (!pending) return;
    const m = buf.match(/^(?:\d{3}-[^\r\n]*\r?\n)*(\d{3}) [^\r\n]*\r?\n/);
    if (!m) return;
    const code = parseInt(m[1], 10);
    buf = buf.slice(m[0].length);
    const p = pending;
    pending = null;
    p.resolve({ code, text: m[0] });
  };
  sock.on("data", (d) => {
    buf += d.toString("utf8");
    deliver();
  });
  sock.on("error", (e) => pending?.reject(e));
  sock.on("close", () => pending?.reject(new Error("SMTP connection closed")));
  return () =>
    new Promise<Reply>((resolve, reject) => {
      pending = { resolve, reject };
      deliver();
    });
}

function connectTls(opts: tls.ConnectionOptions): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const s = tls.connect(opts, () => resolve(s));
    s.once("error", reject);
  });
}

async function cmd(
  sock: net.Socket,
  read: () => Promise<Reply>,
  line: string,
  ok: number[],
) {
  sock.write(line + "\r\n");
  const r = await read();
  if (!ok.includes(r.code))
    throw new Error(`SMTP "${line.split(" ")[0]}" -> ${r.text.trim()}`);
  return r;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

function attachTimeout(s: net.Socket): net.Socket {
  s.setTimeout(SMTP_TIMEOUT_MS, () => {
    s.destroy(new Error("SMTP timeout"));
  });
  return s;
}

async function openAuthenticatedSmtp(cfg: ResolvedEmailConfig): Promise<{
  sock: net.Socket;
  read: () => Promise<Reply>;
  domain: string;
}> {
  const fromAddr = cfg.fromAddress.trim();
  const domain = fromAddr.split("@")[1] || "localhost";
  const ehlo = `EHLO ${domain}`;

  let sock: net.Socket;
  if (cfg.port === 465) {
    sock = attachTimeout(
      await connectTls({
        host: cfg.host,
        port: cfg.port,
        servername: cfg.host,
      }),
    );
  } else {
    const plain = attachTimeout(
      await new Promise<net.Socket>((resolve, reject) => {
        const s = net.connect(
          { host: cfg.host, port: cfg.port },
          () => resolve(s),
        );
        s.setTimeout(SMTP_TIMEOUT_MS, () =>
          s.destroy(new Error("SMTP connect timeout")),
        );
        s.once("error", reject);
      }),
    );
    const readP = makeReader(plain);
    await readP(); // greeting
    await cmd(plain, readP, ehlo, [250]);
    await cmd(plain, readP, "STARTTLS", [220]);
    sock = attachTimeout(
      await connectTls({ socket: plain, servername: cfg.host }),
    );
  }

  const read = makeReader(sock);
  if (cfg.port === 465) await read(); // greeting on implicit-TLS socket
  await cmd(sock, read, ehlo, [250]);
  await cmd(sock, read, "AUTH LOGIN", [334]);
  await cmd(sock, read, b64(cfg.username), [334]);
  await cmd(sock, read, b64(cfg.mailCredential), [235]);
  return { sock, read, domain };
}

async function sendMessageOnOpenSmtp(
  conn: { sock: net.Socket; read: () => Promise<Reply>; domain: string },
  cfg: ResolvedEmailConfig,
  msg: OutgoingMail,
) {
  const fromAddr = cfg.fromAddress.trim();
  const cleanTo = msg.to.trim();
  const cleanSubject = sanitizeEmailHeader(msg.subject);
  const fromName = sanitizeEmailHeader(cfg.fromName || BRAND);
  if (!isValidEmailAddress(cleanTo) || !isValidEmailAddress(fromAddr)) {
    throw new Error("Invalid email address for SMTP envelope");
  }

  await cmd(conn.sock, conn.read, `MAIL FROM:<${fromAddr}>`, [250]);
  await cmd(conn.sock, conn.read, `RCPT TO:<${cleanTo}>`, [250, 251]);
  await cmd(conn.sock, conn.read, "DATA", [354]);

  const headers = [
    `From: ${fromName} <${fromAddr}>`,
    `To: <${cleanTo}>`,
    `Subject: ${cleanSubject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@${conn.domain}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
  ].join("\r\n");
  const body = msg.html.replace(/\r?\n/g, "\r\n").replace(/\r\n\./g, "\r\n..");
  conn.sock.write(headers + "\r\n\r\n" + body + "\r\n.\r\n");
  const done = await conn.read();
  if (done.code !== 250) {
    throw new Error(`SMTP body rejected -> ${done.text.trim()}`);
  }
}

async function smtpSendBatch(
  messages: OutgoingMail[],
  cfg: ResolvedEmailConfig,
): Promise<{ delivered: number; failed: number; errors: string[] }> {
  if (messages.length === 0) return { delivered: 0, failed: 0, errors: [] };
  if (!cfg.configured) {
    return {
      delivered: 0,
      failed: messages.length,
      errors: ["SMTP is not configured."],
    };
  }
  if (!isValidEmailAddress(cfg.fromAddress.trim())) {
    return {
      delivered: 0,
      failed: messages.length,
      errors: ["Sender email address is invalid."],
    };
  }

  let delivered = 0;
  let failed = 0;
  const errors: string[] = [];
  let conn: {
    sock: net.Socket;
    read: () => Promise<Reply>;
    domain: string;
  } | null = null;

  try {
    conn = await openAuthenticatedSmtp(cfg);
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (!isValidEmailAddress(m.to.trim())) {
        failed++;
        errors.push(`Invalid recipient address: ${m.to}`);
        continue;
      }
      try {
        if (!conn) conn = await openAuthenticatedSmtp(cfg);
        await sendMessageOnOpenSmtp(conn, cfg, m);
        delivered++;
      } catch (err) {
        const msgText = err instanceof Error ? err.message : String(err);
        // Retry once with a fresh connection if the socket dropped mid-batch.
        try {
          conn?.sock.destroy();
          conn = await openAuthenticatedSmtp(cfg);
          await sendMessageOnOpenSmtp(conn, cfg, m);
          delivered++;
        } catch (retryErr) {
          failed++;
          const rMsg =
            retryErr instanceof Error ? retryErr.message : String(retryErr);
          if (errors.length < 5) errors.push(`${m.to}: ${rMsg || msgText}`);
          conn?.sock.destroy();
          conn = null;
        }
      }
    }
    if (conn) {
      await cmd(conn.sock, conn.read, "QUIT", [221]).catch(() => {});
    }
  } catch (err) {
    const msgText = err instanceof Error ? err.message : String(err);
    failed = messages.length - delivered;
    errors.push(msgText);
  } finally {
    conn?.sock.destroy();
  }

  return { delivered, failed, errors };
}

// ---------- HTTP providers (Resend / Brevo + Webhook) ----------
export async function assertPublicDns(rawUrl: string): Promise<string> {
  const safe = validateWebhookUrl(rawUrl);
  const host = new URL(safe).hostname;
  let resolved: { address: string }[];
  try {
    resolved = await lookup(host, { all: true });
  } catch {
    throw new Error("Could not resolve webhook host.");
  }
  if (!resolved.length) {
    throw new Error("Could not resolve webhook host.");
  }
  for (const r of resolved) {
    if (isDisallowedHost(r.address)) {
      throw new Error("Webhook host resolves to a disallowed private address.");
    }
  }
  return safe;
}

async function sendResendOrBrevoOne(
  msg: OutgoingMail,
  cfg: ResolvedEmailConfig,
): Promise<void> {
  const cleanTo = msg.to.trim();
  const fromAddr = cfg.fromAddress.trim();
  if (!isValidEmailAddress(cleanTo) || !isValidEmailAddress(fromAddr)) {
    throw new Error("Invalid email address for sender or recipient");
  }
  const fromName = sanitizeEmailHeader(cfg.fromName || BRAND);
  const cleanSubject = sanitizeEmailHeader(msg.subject);

  if (cfg.apiCredential.startsWith("xkeysib-")) {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": cfg.apiCredential,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender: { name: fromName, email: fromAddr },
        to: [{ email: cleanTo }],
        subject: cleanSubject,
        htmlContent: msg.html,
        ...(msg.text ? { textContent: msg.text } : {}),
        replyTo: { email: fromAddr },
      }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!r.ok) {
      const txt = await r.text().catch(() => "");
      throw new Error(`Brevo HTTP ${r.status}: ${txt.slice(0, 160)}`);
    }
    return;
  }

  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiCredential}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      from: `${fromName} <${fromAddr}>`,
      to: [cleanTo],
      subject: cleanSubject,
      html: msg.html,
      ...(msg.text ? { text: msg.text } : {}),
      reply_to: fromAddr,
    }),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    throw new Error(`Resend HTTP ${r.status}: ${txt.slice(0, 160)}`);
  }
}

async function sendWebhookOne(
  msg: OutgoingMail,
  cfg: ResolvedEmailConfig,
): Promise<void> {
  const cleanTo = msg.to.trim();
  if (!isValidEmailAddress(cleanTo)) {
    throw new Error("Invalid recipient email address");
  }
  const url = await assertPublicDns(cfg.hookEndpoint);
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      to: cleanTo,
      subject: sanitizeEmailHeader(msg.subject),
      html: msg.html,
      text: msg.text ?? "",
      fromName: sanitizeEmailHeader(cfg.fromName || BRAND),
      replyTo: cfg.fromAddress || cfg.username || "",
    }),
    redirect: "manual",
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });

  // Google Apps Script executes doPost and responds with 302 to script.googleusercontent.com.
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get("location");
    if (!loc) throw new Error(`Webhook redirect ${res.status} without location`);
    const nextUrl = await assertPublicDns(new URL(loc, url).toString());
    const follow = await fetch(nextUrl, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!follow.ok) {
      throw new Error(`Webhook redirect target HTTP ${follow.status}`);
    }
    return;
  }

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Webhook HTTP ${res.status}: ${txt.slice(0, 160)}`);
  }
}

export function getFallbackEmailConfigs(
  primary: ResolvedEmailConfig,
): ResolvedEmailConfig[] {
  const candidates: ResolvedEmailConfig[] = [];
  const hasSmtp = Boolean(
    primary.host &&
      primary.username &&
      primary.mailCredential &&
      (primary.fromAddress || primary.username),
  );
  const hasResend = Boolean(
    primary.apiCredential && (primary.fromAddress || primary.username),
  );
  const hasWebhook = Boolean(primary.hookEndpoint);

  if (primary.provider !== "smtp" && hasSmtp) {
    candidates.push({
      ...primary,
      provider: "smtp",
      configured: true,
      fromAddress: primary.fromAddress || primary.username,
    });
  }
  if (primary.provider !== "resend" && hasResend) {
    candidates.push({
      ...primary,
      provider: "resend",
      configured: true,
      fromAddress: primary.fromAddress || primary.username,
    });
  }
  if (primary.provider !== "webhook" && hasWebhook) {
    candidates.push({
      ...primary,
      provider: "webhook",
      configured: true,
    });
  }
  return candidates;
}

async function deliverSingleTransport(
  messages: OutgoingMail[],
  cfg: ResolvedEmailConfig,
): Promise<{
  delivered: number;
  failedMessages: OutgoingMail[];
  errors: string[];
}> {
  if (!cfg.configured) {
    return {
      delivered: 0,
      failedMessages: messages,
      errors: ["Email delivery is not configured yet."],
    };
  }
  if (cfg.provider === "smtp") {
    const r = await smtpSendBatch(messages, cfg);
    const failedMessages =
      r.failed === 0
        ? []
        : r.failed === messages.length
          ? messages
          : messages.slice(r.delivered);
    return { delivered: r.delivered, failedMessages, errors: r.errors };
  }

  let delivered = 0;
  const failedMessages: OutgoingMail[] = [];
  const errors: string[] = [];
  const fn =
    cfg.provider === "resend" ? sendResendOrBrevoOne : sendWebhookOne;

  // Bounded concurrency (4 at a time) for HTTP APIs without overwhelming Vercel limits.
  const CONCURRENCY = 4;
  for (let i = 0; i < messages.length; i += CONCURRENCY) {
    const chunk = messages.slice(i, i + CONCURRENCY);
    const results = await Promise.allSettled(chunk.map((m) => fn(m, cfg)));
    for (let j = 0; j < results.length; j++) {
      const r = results[j];
      if (r.status === "fulfilled") {
        delivered++;
      } else {
        failedMessages.push(chunk[j]);
        if (errors.length < 5) {
          const msgText =
            r.reason instanceof Error ? r.reason.message : String(r.reason);
          errors.push(`${chunk[j].to}: ${msgText}`);
        }
      }
    }
  }
  return { delivered, failedMessages, errors };
}

async function deliverBatchWithConfig(
  messages: OutgoingMail[],
  cfg: ResolvedEmailConfig,
): Promise<{ delivered: number; failed: number; errors: string[] }> {
  if (!cfg.configured) {
    return {
      delivered: 0,
      failed: messages.length,
      errors: ["Email delivery is not configured yet."],
    };
  }

  let totalDelivered = 0;
  let remaining = messages;
  const allErrors: string[] = [];

  for (const transport of [cfg, ...getFallbackEmailConfigs(cfg)]) {
    if (!remaining.length) break;
    const step = await deliverSingleTransport(remaining, transport);
    totalDelivered += step.delivered;
    remaining = step.failedMessages;
    for (const err of step.errors) {
      if (allErrors.length < 5) allErrors.push(`[${transport.provider}] ${err}`);
    }
  }

  if (remaining.length > 0 && allErrors.length) {
    void reportOpsError("email", allErrors[0], {
      provider: cfg.provider,
      failed: remaining.length,
    });
  }

  return {
    delivered: totalDelivered,
    failed: remaining.length,
    errors: allErrors,
  };
}

/** Fire-and-forget wrapper: an email failure never breaks the caller's flow. */
async function send(
  to: string,
  subject: string,
  html: string,
): Promise<boolean> {
  try {
    const cfg = await getEffectiveEmailConfig();
    if (!cfg.configured) {
      console.warn(`[email] not configured; skipping "${subject}" -> ${to}`);
      return false;
    }
    const res = await deliverBatchWithConfig([{ to, subject, html }], cfg);
    if (res.delivered > 0) return true;
    if (res.errors.length) {
      console.error(`[email] failed "${subject}" -> ${to}:`, res.errors[0]);
    }
    return false;
  } catch (e) {
    console.error(
      `[email] failed "${subject}" -> ${to}:`,
      (e as Error).message,
    );
    return false;
  }
}

// ---------- admin broadcast / direct senders ----------
export async function sendAdminEmailBatch(
  recipients: { email: string; name?: string | null }[],
  content: AdminEmailContent,
): Promise<{
  delivered: number;
  failed: number;
  provider: EmailProvider;
  errors: string[];
}> {
  const cfg = await getEffectiveEmailConfig();
  const origin = appUrl();
  if (!cfg.configured) {
    return {
      delivered: 0,
      failed: recipients.length,
      provider: cfg.provider,
      errors: [
        "Email service is not configured. Save SMTP, Resend/Brevo, or Webhook settings first.",
      ],
    };
  }

  const messages: OutgoingMail[] = recipients.map((r) => ({
    to: r.email,
    subject: content.subject,
    html: renderAdminEmailHtml({ content, recipientName: r.name, origin }),
    text: renderAdminEmailText({ content, recipientName: r.name, origin }),
  }));

  const res = await deliverBatchWithConfig(messages, cfg);
  return {
    delivered: res.delivered,
    failed: res.failed,
    provider: cfg.provider,
    errors: res.errors,
  };
}

export async function sendAdminTestEmail(
  to: string,
  adminName?: string | null,
  draft?: AdminEmailContent,
): Promise<{ ok: boolean; provider: EmailProvider; error?: string }> {
  const content: AdminEmailContent = draft ?? {
    kind: "notification",
    eyebrow: "EMAIL TEST",
    subject: `${BRAND} email delivery test`,
    body:
      "This test confirms that Strattice admin email delivery is configured and working properly.\n\nYou can send targeted onboarding reminders, infrastructure notices, and launch updates from the Email Service tab.",
    ctaLabel: "Open Admin Console",
    ctaUrl: "/admin",
    footerNote: "Sent via the Strattice Admin Email Service.",
    personalizeGreeting: true,
  };
  const res = await sendAdminEmailBatch(
    [{ email: to, name: adminName ?? null }],
    content,
  );
  return {
    ok: res.delivered === 1 && res.failed === 0,
    provider: res.provider,
    error: res.errors[0],
  };
}

export async function sendWeeklyFounderDigestEmail(
  to: string,
  digest: WeeklyDigestPayload,
): Promise<{ ok: boolean; provider: EmailProvider; error?: string }> {
  const cfg = await getEffectiveEmailConfig();
  if (!cfg.configured) {
    return {
      ok: false,
      provider: cfg.provider,
      error: "Email service is not configured.",
    };
  }
  const origin = appUrl();
  const subject = `${BRAND} Weekly Digest (${digest.windowLabel}): +${digest.newUsers7d} users, +${digest.newPaying7d} paying`;
  const res = await deliverBatchWithConfig(
    [
      {
        to,
        subject,
        html: renderWeeklyDigestHtml(digest, origin),
        text: renderWeeklyDigestText(digest, origin),
      },
    ],
    cfg,
  );
  return {
    ok: res.delivered === 1 && res.failed === 0,
    provider: cfg.provider,
    error: res.errors[0],
  };
}

// ---------- transactional template ----------
type Row = [string, string];

function layout(opts: {
  heading: string;
  lead: string;
  rows?: Row[];
  cta?: { label: string; href: string };
  note?: string;
}) {
  const rows = (opts.rows ?? [])
    .map(
      ([k, v]) => `<tr>
        <td style="padding:6px 0;color:#828AA0;font-size:13px;">${escHtml(k)}</td>
        <td style="padding:6px 0;color:#E6E9F0;font-size:13px;text-align:right;font-weight:600;">${escHtml(v)}</td>
      </tr>`,
    )
    .join("");
  const rowsBlock = rows
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
         style="margin:20px 0;border-top:1px solid #232838;border-bottom:1px solid #232838;">${rows}</table>`
    : "";
  const safeHref =
    opts.cta && /^https?:\/\//i.test(opts.cta.href) ? opts.cta.href : "";
  const cta =
    opts.cta && safeHref
      ? `<a href="${escHtml(safeHref)}"
         style="display:inline-block;margin-top:8px;padding:11px 22px;background:${GOLD};
         color:#0B0D12;text-decoration:none;border-radius:8px;font-size:14px;font-weight:700;">${escHtml(opts.cta.label)}</a>`
      : "";
  const note = opts.note
    ? `<p style="margin:20px 0 0;color:#5A6379;font-size:12px;line-height:1.6;">${escHtml(opts.note)}</p>`
    : "";

  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#0B0D12;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0B0D12;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="480" cellpadding="0" cellspacing="0"
        style="max-width:480px;width:100%;background:#131722;border:1px solid #232838;border-radius:14px;
        font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
        <tr><td style="padding:28px 32px 8px;">
          <img src="${appUrl()}/favicon-180.png" width="34" height="34" alt="${BRAND} logo"
            style="display:block;width:34px;height:34px;border-radius:8px;">
          <div style="margin-top:12px;font-size:19px;font-weight:600;letter-spacing:-0.5px;color:#E6E9F0;">
            stra<span style="color:${GOLD};">tt</span>ice
          </div>
        </td></tr>
        <tr><td style="padding:8px 32px 28px;">
          <h1 style="margin:12px 0 6px;font-size:18px;font-weight:600;color:#E6E9F0;">${escHtml(opts.heading)}</h1>
          <p style="margin:0;color:#AEB6C8;font-size:14px;line-height:1.6;">${escHtml(opts.lead)}</p>
          ${rowsBlock}
          ${cta}
          ${note}
        </td></tr>
        <tr><td style="padding:18px 32px;border-top:1px solid #232838;">
          <p style="margin:0;color:#5A6379;font-size:11px;line-height:1.6;">
            ${BRAND} · automated crypto strategies on CoinDCX and Binance.<br>
            You get this because you have a ${BRAND} account.
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

const money = (n: number, market = "") => {
  const isUsdt = /_USDT$/i.test(market);
  const sym = isUsdt ? "$" : "₹";
  const locale = isUsdt ? "en-US" : "en-IN";
  return `${sym}${Number(n).toLocaleString(locale, { maximumFractionDigits: 2 })}`;
};
const first = (name?: string | null) => (name ? name.split(" ")[0] : "there");

// ---------- typed senders ----------
export function sendSignUpEmail(to: string, name?: string | null) {
  return send(
    to,
    `Welcome to ${BRAND}`,
    layout({
      heading: `Welcome, ${first(name)}.`,
      lead: `Your ${BRAND} account is ready. Link your CoinDCX or Binance API keys and pick a strategy to get the bot running.`,
      cta: { label: "Open dashboard", href: `${appUrl()}/dashboard` },
    }),
  );
}

export function sendSignInEmail(to: string, name?: string | null) {
  return send(
    to,
    `New sign-in to ${BRAND}`,
    layout({
      heading: "New sign-in",
      lead: `Hi ${first(name)}, your ${BRAND} account was just signed in.`,
      rows: [["Time", new Date().toUTCString()]],
      note: `If this wasn't you, change your password and remove your exchange API keys immediately.`,
    }),
  );
}

export function sendVerifyEmail(to: string, url: string, name?: string | null) {
  return send(
    to,
    `Verify your ${BRAND} email`,
    layout({
      heading: "Confirm your email",
      lead: `Hi ${first(name)}, confirm this address to finish setting up your ${BRAND} account. This link expires in an hour.`,
      cta: { label: "Verify email", href: url },
      note: `If you didn't create a ${BRAND} account, you can ignore this email.`,
    }),
  );
}

export function sendResetEmail(to: string, url: string, name?: string | null) {
  return send(
    to,
    `Reset your ${BRAND} password`,
    layout({
      heading: "Reset your password",
      lead: `Hi ${first(name)}, use the button below to set a new ${BRAND} password. This link expires in an hour.`,
      cta: { label: "Reset password", href: url },
      note: `If you didn't request this, ignore this email - your password stays unchanged.`,
    }),
  );
}

export function sendApiKeyEmail(
  to: string,
  label: string,
  exchange = "CoinDCX",
) {
  return send(
    to,
    `${exchange} keys linked`,
    layout({
      heading: "API keys linked",
      lead: `New ${exchange} API keys were added to your ${BRAND} account. They're encrypted at rest and used only to run your strategies.`,
      rows: [
        ["Exchange", exchange],
        ["Label", label],
      ],
      cta: { label: "Review account", href: `${appUrl()}/account` },
      note: `If you didn't do this, remove the keys and revoke them in ${exchange}.`,
    }),
  );
}

type BillingKind = "active" | "failed" | "cancelled" | "expired";
export function sendBillingEmail(to: string, kind: BillingKind, tier?: string) {
  const copy: Record<
    BillingKind,
    { subject: string; heading: string; lead: string }
  > = {
    active: {
      subject: "Subscription active",
      heading: "You're subscribed",
      lead: `Payment received. Your ${tier ?? ""} plan is active.`,
    },
    failed: {
      subject: "Payment failed",
      heading: "Payment failed",
      lead: `We couldn't collect your subscription payment. Access continues until the current period ends.`,
    },
    cancelled: {
      subject: "Subscription cancelled",
      heading: "Subscription cancelled",
      lead: `Your plan is cancelled. You keep access until the end of the current billing period.`,
    },
    expired: {
      subject: "Subscription expired",
      heading: "Subscription expired",
      lead: `Your subscription has ended and your account is back on the free plan.`,
    },
  };
  const c = copy[kind];
  return send(
    to,
    c.subject,
    layout({
      heading: c.heading,
      lead: c.lead,
      rows: tier ? [["Plan", tier]] : undefined,
      cta: { label: "Manage billing", href: `${appUrl()}/billing` },
    }),
  );
}

export function sendTradeEmail(
  to: string,
  t: {
    side: string;
    market: string;
    qty: number;
    price: number;
    notional: number;
    strategy?: string;
    dryRun?: boolean;
  },
) {
  const buy = t.side.toLowerCase() === "buy";
  const tag = t.dryRun ? " (Practice Mode)" : "";
  return send(
    to,
    `${buy ? "Buy" : "Sell"} ${t.market}${tag}`,
    layout({
      heading: `${buy ? "Bought" : "Sold"} ${t.market}`,
      lead: `Your bot placed a ${buy ? "buy" : "sell"} order${t.dryRun ? " in Practice Mode" : ""}.`,
      rows: [
        ["Side", t.side.toUpperCase()],
        ["Market", t.market],
        ["Quantity", String(t.qty)],
        ["Price", money(t.price, t.market)],
        ["Notional", money(t.notional, t.market)],
        ...(t.strategy ? ([["Strategy", t.strategy]] as Row[]) : []),
      ],
      cta: { label: "View dashboard", href: `${appUrl()}/dashboard` },
    }),
  );
}

export async function sendOpsAlertEmail(payload: {
  key: string;
  status: "down" | "recovered" | "error" | "test";
  message: string;
  details?: Record<string, unknown>;
}): Promise<{
  ok: boolean;
  recipient: string;
  provider: EmailProvider;
  error?: string;
}> {
  const recipient = ADMIN_EMAIL.trim();
  const cfg = await getEffectiveEmailConfig();
  if (!recipient || !isValidEmailAddress(recipient)) {
    return {
      ok: false,
      recipient: "",
      provider: cfg.provider,
      error: "ADMIN_EMAIL is not configured",
    };
  }
  if (!cfg.configured) {
    return {
      ok: false,
      recipient,
      provider: cfg.provider,
      error: "Email service is not configured",
    };
  }

  const label = payload.status.toUpperCase();
  const subject = `[${BRAND} Ops] ${label}: ${payload.key}`;
  const nowUtc = new Date().toUTCString();
  const rows: Row[] = [
    ["Check", payload.key],
    ["Status", label],
    ["Message", payload.message],
    ["Time", nowUtc],
  ];
  if (payload.details) {
    for (const [k, v] of Object.entries(payload.details).slice(0, 8)) {
      rows.push([k, typeof v === "string" ? v : JSON.stringify(v)]);
    }
  }

  const html = layout({
    heading: `${label}: ${payload.key}`,
    lead: payload.message,
    rows,
    cta: { label: "Open Ops & Health", href: `${appUrl()}/admin` },
    note: `Automated watchdog notification from ${BRAND}.`,
  });
  const text = [
    subject,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    `Ops Console: ${appUrl()}/admin`,
  ].join("\n");

  const res = await deliverBatchWithConfig(
    [{ to: recipient, subject, html, text }],
    cfg,
  );
  return {
    ok: res.delivered > 0,
    recipient,
    provider: cfg.provider,
    ...(res.errors[0] ? { error: res.errors[0] } : {}),
  };
}
