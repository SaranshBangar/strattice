-- Platform schema for Cloudflare D1 (SQLite dialect). Integration boundary between the
-- Next.js app (writes desired state) and the Python supervisor (reads it, writes observed
-- state). Apply with: wrangler d1 execute <DB> --file strattice/db/schema.sql --remote
--
-- IDs are app-generated UUIDs (crypto.randomUUID() in Node, uuid4 in Python) — SQLite has no
-- gen_random_uuid(). Booleans are INTEGER 0/1. Timestamps: Better Auth manages its own; our
-- tables use INTEGER unix-seconds where the supervisor compares time, else TEXT ISO.

-- ───────────── Better Auth core tables ─────────────
-- Mirrors Better Auth's default SQLite schema. Authoritative source is the CLI:
--   npx @better-auth/cli generate     (run after configuring auth; reconcile if it differs)
create table if not exists user (
  id            text primary key,
  name          text,
  email         text unique not null,
  emailVerified integer not null default 0,
  image         text,
  createdAt     integer not null,
  updatedAt     integer not null
);
create table if not exists session (
  id        text primary key,
  userId    text not null references user(id) on delete cascade,
  token     text unique not null,
  expiresAt integer not null,
  ipAddress text,
  userAgent text,
  createdAt integer not null,
  updatedAt integer not null
);
create index if not exists session_user on session(userId);
create table if not exists account (
  id                    text primary key,
  userId                text not null references user(id) on delete cascade,
  accountId             text not null,
  providerId            text not null,
  accessToken           text,
  refreshToken          text,
  idToken               text,
  accessTokenExpiresAt  integer,
  refreshTokenExpiresAt integer,
  scope                 text,
  password              text,
  createdAt             integer not null,
  updatedAt             integer not null
);
create index if not exists account_user on account(userId);
create table if not exists verification (
  id         text primary key,
  identifier text not null,
  value      text not null,
  expiresAt  integer not null,
  createdAt  integer,
  updatedAt  integer
);
-- Persistent rate-limit counters for Better Auth (rateLimit.storage = "database").
-- Per-instance memory storage is useless on serverless, so the limiter lives here.
-- lastRequest is epoch milliseconds.
create table if not exists rateLimit (
  id          text primary key,
  key         text unique,
  count       integer,
  lastRequest integer
);

-- ───────────── App tables (FK -> Better Auth user) ─────────────

-- Exchange API keys, encrypted at rest (AES-256-GCM, worker/crypto.py == web/lib/crypto.ts).
-- exchange = which venue the keys (and so the user's bot) trade on: coindcx | binance.
create table if not exists exchange_credentials (
  user_id     text primary key references user(id) on delete cascade,
  api_key_enc text not null,
  secret_enc  text not null,
  key_label   text,
  exchange    text not null default 'coindcx',
  created_at  text not null default (datetime('now'))
);

-- Effective tier = tier WHILE status='active' AND (period_end IS NULL OR period_end > now),
-- else 'free'. period_end is unix seconds. Cashfree fields populated in Phase 3.
create table if not exists subscriptions (
  user_id          text primary key references user(id) on delete cascade,
  tier             text not null default 'free',   -- free|starter|plus|pro|max
  status           text not null default 'active',  -- pending|active|past_due|cancelled|expired
  cashfree_sub_id  text,
  cashfree_plan_id text,
  mandate_status   text,
  period_end       integer,                         -- unix seconds
  last_event_ts    integer not null default 0,
  updated_at       text not null default (datetime('now'))
);
-- Looked up by cashfree_sub_id on every webhook delivery + cancel action. NULL-safe:
-- SQLite treats each NULL as distinct, so users without a subscription never collide.
create unique index if not exists subscriptions_cashfree_sub on subscriptions(cashfree_sub_id);
create index if not exists idx_subscriptions_status_end on subscriptions(status, period_end);

create table if not exists subscription_checkouts (
  cashfree_sub_id text primary key,
  user_id         text not null references user(id) on delete cascade,
  tier            text not null,
  status          text not null default 'pending',
  created_at      text not null default (datetime('now'))
);
create index if not exists idx_subscription_checkouts_user on subscription_checkouts(user_id);

create index if not exists idx_user_created on user(createdAt desc);

-- User's chosen strategies (desired state). params NULL unless Max tier customizes.
create table if not exists user_strategies (
  id         text primary key,
  user_id    text not null references user(id) on delete cascade,
  template   text not null,
  market     text not null,
  params     text,                                  -- JSON string or NULL
  enabled    integer not null default 1,
  position   integer not null default 0,            -- ordering for the max_active cap
  weight     real    not null default 1.0,           -- capital split among enabled strategies (normalized in bot/sizing.py)
  created_at text not null default (datetime('now'))
);
-- Composite: serves both the user_id filter and listStrategies()'s order-by-position.
create index if not exists user_strategies_user_position on user_strategies(user_id, position);

-- Desired runtime + liveness. active=on/off; live=DRY_RUN(0)/LIVE(1). Two-switch default DRY_RUN.
create table if not exists bot_state (
  user_id        text primary key references user(id) on delete cascade,
  active         integer not null default 0,
  live           integer not null default 0,
  last_heartbeat integer,                           -- unix seconds
  last_error     text,
  updated_at     text not null default (datetime('now'))
);
create index if not exists idx_bot_state_active on bot_state(active);

-- Per-user notification preferences. No row => email on, telegram off (back-compat: existing
-- users keep getting fill emails). telegram_chat_id is the numeric chat id from @userinfobot;
-- the app sends via the shared TELEGRAM_BOT_TOKEN bot the user has started a chat with.
-- currency is the user's preferred display currency (ISO code, default INR). stat_window is
-- the dashboard stat-card trend timeline (1h|6h|1d|1w|1m|all, default 1d). allow_shorting
-- is the explicit opt-in for short-capable strategy templates (default OFF; the live spot
-- engine executes the long side only regardless - the flag gates configuration).
create table if not exists notification_prefs (
  user_id          text primary key references user(id) on delete cascade,
  email_enabled    integer not null default 1,
  telegram_enabled integer not null default 0,
  telegram_chat_id text,
  currency         text not null default 'INR',
  stat_window      text not null default '1d',
  allow_shorting   integer not null default 0,
  updated_at       text not null default (datetime('now'))
);

-- Observed state, projected from each engine's SQLite by the supervisor (read model).
create table if not exists trades (
  id              text primary key,
  user_id         text not null references user(id) on delete cascade,
  client_order_id text not null,
  strategy        text not null,
  market          text not null,
  side            text not null,
  qty             real not null,
  price           real not null,
  notional        real not null,
  status          text not null,
  dry_run         integer not null,
  realized_pnl    real not null default 0,
  tds             real not null default 0,
  ts              text not null,
  unique (user_id, client_order_id)
);
create index if not exists trades_user_ts on trades(user_id, ts desc);

create table if not exists positions (
  user_id    text not null references user(id) on delete cascade,
  strategy   text not null,
  market     text not null,
  qty        real not null,
  avg_price  real not null,
  peak_price real not null default 0,
  entry_ts   integer not null default 0,
  primary key (user_id, strategy, market)
);

-- Durable per-user engine meta (equity_peak, sleeve_peak:*, cooldown_until:*, ladder:*)
-- hydrated back into bot.db on ephemeral container restarts.
create table if not exists engine_meta (
  user_id    text not null references user(id) on delete cascade,
  key        text not null,
  value      text not null,
  updated_at text not null default (datetime('now')),
  primary key (user_id, key)
);

create table if not exists equity_snapshots (
  id             integer primary key autoincrement,
  user_id        text not null references user(id) on delete cascade,
  equity         real not null,
  free           real not null,
  unrealized_pnl real not null default 0,
  realized_today real not null,
  trades_today   integer not null,
  ts             text not null default (datetime('now'))
);
create index if not exists equity_user_ts on equity_snapshots(user_id, ts desc);

-- Supervisor process control + status. Singleton row (id='singleton'). The ONLY channel
-- between the Next.js admin console and the Python supervisor: the console writes the
-- desired regime (desired_state run/pause) and bumps restart_seq to request a restart; the
-- supervisor reads it each poll and writes back its observed status (state, running engine
-- count, heartbeat, and the last restart_seq it acted on) so the admin page can show whether
-- it's up. "Paused" stops every user engine but keeps the supervisor polling, so it can be
-- resumed from the same console (the process itself can't be relaunched over D1).
create table if not exists supervisor_control (
  id                  text primary key default 'singleton',
  desired_state       text not null default 'running',  -- running | paused
  restart_seq         integer not null default 0,        -- app bumps to request a restart
  state               text,                              -- observed: running | paused
  engines             integer,                           -- observed: running engine count
  applied_restart_seq integer not null default 0,        -- last restart_seq the supervisor acted on
  last_heartbeat      integer,                           -- unix seconds (supervisor)
  last_error          text,
  updated_at          text not null default (datetime('now'))
);

-- Single-leader lease for rolling supervisor deployments (prevents split-brain trading).
create table if not exists supervisor_lease (
  id         text primary key default 'singleton',
  owner_id   text not null,
  expires_at integer not null
);

-- Cashfree webhook idempotency (Phase 3).
create table if not exists billing_events (
  id                text primary key,
  user_id           text references user(id) on delete set null,
  cashfree_event_id text unique not null,
  type              text not null,
  raw               text not null,                  -- JSON string
  processed_at      text,
  ts                text not null default (datetime('now'))
);
create index if not exists idx_billing_events_user on billing_events(user_id);

-- Admin email service: per-user broadcast suppression, optional provider settings override,
-- and audit log of sent admin broadcasts / direct emails.
create table if not exists email_suppressions (
  user_id       text primary key references user(id) on delete cascade,
  reason        text,
  suppressed_at text not null default (datetime('now')),
  suppressed_by text
);

create table if not exists email_settings (
  id                 text primary key default 'singleton',
  provider           text not null default 'smtp',
  smtp_host          text,
  smtp_port          integer,
  smtp_user          text,
  smtp_pass_enc      text,
  smtp_from          text,
  smtp_from_name     text,
  resend_api_key_enc text,
  webhook_url_enc    text,
  updated_at         text not null default (datetime('now')),
  updated_by         text
);

create table if not exists admin_email_logs (
  id              text primary key,
  kind            text not null,
  subject         text not null,
  recipient_count integer not null,
  delivered_count integer not null,
  failed_count    integer not null default 0,
  provider        text not null,
  sent_by         text not null,
  created_at      text not null default (datetime('now'))
);
create index if not exists idx_admin_email_logs_created on admin_email_logs(created_at desc);
