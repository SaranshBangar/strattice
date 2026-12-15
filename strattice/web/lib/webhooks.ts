import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { d1Batch, d1First, d1Query } from "./d1";
import { decrypt, encrypt } from "./crypto";

const WEBHOOK_DDL_STATEMENTS = [
  `create table if not exists webhook_tokens (
    user_id      text primary key references user(id) on delete cascade,
    token_hash   text unique not null,
    token_enc    text not null,
    enabled      integer not null default 1,
    created_at   text not null default (datetime('now')),
    last_used_at integer
  )`,
  `create table if not exists webhook_signals (
    id           text primary key,
    user_id      text not null references user(id) on delete cascade,
    market       text not null,
    action       text not null,
    source       text not null default 'tradingview',
    note         text,
    status       text not null default 'pending',
    error        text,
    created_at   integer not null,
    processed_at integer
  )`,
  `create index if not exists idx_webhook_signals_pending on webhook_signals(status, created_at)`,
  `create index if not exists idx_webhook_signals_user on webhook_signals(user_id, created_at desc)`,
];

let webhookSchemaPromise: Promise<void> | null = null;

export async function ensureWebhookSchema(): Promise<void> {
  if (!webhookSchemaPromise) {
    webhookSchemaPromise = (async () => {
      try {
        await d1First("select 1 from webhook_tokens limit 1");
        return;
      } catch (e) {
        if (!String(e).includes("no such table")) throw e;
      }
      for (const sql of WEBHOOK_DDL_STATEMENTS) {
        await d1Query(sql);
      }
    })().catch((e) => {
      webhookSchemaPromise = null;
      throw e;
    });
  }
  await webhookSchemaPromise;
}

export function hashWebhookToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

function mintToken(): string {
  return `stv_${randomBytes(24).toString("base64url")}`;
}

export interface WebhookSignalRow {
  id: string;
  market: string;
  action: string;
  source: string;
  note: string | null;
  status: string;
  error: string | null;
  created_at: number;
  processed_at: number | null;
}

export interface WebhookOverview {
  enabled: boolean;
  token: string;
  lastUsedAt: number | null;
  recentSignals: WebhookSignalRow[];
}

export async function getOrCreateWebhookToken(userId: string): Promise<{
  token: string;
  enabled: boolean;
  lastUsedAt: number | null;
}> {
  await ensureWebhookSchema();
  const row = await d1First<{
    token_enc: string;
    enabled: number;
    last_used_at: number | null;
  }>(
    "select token_enc, enabled, last_used_at from webhook_tokens where user_id = ?",
    [userId],
  );
  if (row) {
    try {
      const token = await decrypt(row.token_enc);
      return {
        token,
        enabled: !!row.enabled,
        lastUsedAt: row.last_used_at != null ? Number(row.last_used_at) : null,
      };
    } catch {
      // Master key rotated: rotate token seamlessly.
    }
  }
  return rotateWebhookToken(userId);
}

export async function rotateWebhookToken(userId: string): Promise<{
  token: string;
  enabled: boolean;
  lastUsedAt: number | null;
}> {
  await ensureWebhookSchema();
  const token = mintToken();
  const tokenHash = hashWebhookToken(token);
  const tokenEnc = await encrypt(token);
  await d1Query(
    `insert into webhook_tokens(user_id, token_hash, token_enc, enabled, created_at)
     values (?, ?, ?, 1, datetime('now'))
     on conflict(user_id) do update set
       token_hash = excluded.token_hash,
       token_enc = excluded.token_enc,
       created_at = datetime('now')`,
    [userId, tokenHash, tokenEnc],
  );
  return { token, enabled: true, lastUsedAt: null };
}

export async function setWebhookEnabled(
  userId: string,
  enabled: boolean,
): Promise<void> {
  await getOrCreateWebhookToken(userId);
  await d1Query(
    "update webhook_tokens set enabled = ? where user_id = ?",
    [enabled ? 1 : 0, userId],
  );
}

export async function getWebhookOverview(
  userId: string,
): Promise<WebhookOverview> {
  const tok = await getOrCreateWebhookToken(userId);
  const rows = await d1Query<WebhookSignalRow>(
    `select id, market, action, source, note, status, error, created_at, processed_at
     from webhook_signals
     where user_id = ?
     order by created_at desc
     limit 15`,
    [userId],
  );
  return {
    enabled: tok.enabled,
    token: tok.token,
    lastUsedAt: tok.lastUsedAt,
    recentSignals: rows,
  };
}

export async function resolveWebhookToken(rawToken: string): Promise<{
  userId: string;
  enabled: boolean;
  botActive: boolean;
  tier: string;
  exchange: string;
} | null> {
  await ensureWebhookSchema();
  const h = hashWebhookToken(rawToken);
  const row = await d1First<{
    user_id: string;
    enabled: number;
    bot_active: number | null;
    tier: string | null;
    status: string | null;
    period_end: number | null;
    exchange: string | null;
  }>(
    `select wt.user_id, wt.enabled,
            b.active as bot_active,
            s.tier, s.status, s.period_end,
            ec.exchange
     from webhook_tokens wt
     left join bot_state b on b.user_id = wt.user_id
     left join subscriptions s on s.user_id = wt.user_id
     left join exchange_credentials ec on ec.user_id = wt.user_id
     where wt.token_hash = ?`,
    [h],
  );
  if (!row) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const subOk =
    row.period_end != null &&
    Number(row.period_end) > nowSec &&
    (row.status === "active" ||
      row.status === "cancelled" ||
      row.status === "past_due");
  const tier = subOk && row.tier ? row.tier : "free";
  return {
    userId: row.user_id,
    enabled: !!row.enabled,
    botActive: !!row.bot_active,
    tier,
    exchange: (row.exchange || "coindcx").toLowerCase(),
  };
}

export async function enqueueTradingViewSignal(args: {
  userId: string;
  market: string;
  action: "buy" | "sell";
  source?: string;
  note?: string | null;
}): Promise<string> {
  await ensureWebhookSchema();
  const id = randomUUID();
  const nowS = Math.floor(Date.now() / 1000);
  await d1Batch([
    {
      sql: `insert into webhook_signals(id, user_id, market, action, source, note, status, created_at)
            values (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      params: [
        id,
        args.userId,
        args.market,
        args.action,
        (args.source || "tradingview").slice(0, 32),
        args.note ? args.note.slice(0, 160) : null,
        nowS,
      ],
    },
    {
      sql: "update webhook_tokens set last_used_at = ? where user_id = ?",
      params: [nowS, args.userId],
    },
  ]);
  return id;
}
