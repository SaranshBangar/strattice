-- Platform upgrades: BTC filter toggle, TradingView webhooks, and admin audit log.

alter table notification_prefs add column btc_filter_enabled integer not null default 1;

create table if not exists webhook_tokens (
  user_id      text primary key references user(id) on delete cascade,
  token_hash   text unique not null,
  token_enc    text not null,
  enabled      integer not null default 1,
  created_at   text not null default (datetime('now')),
  last_used_at integer
);

create table if not exists webhook_signals (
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
);
create index if not exists idx_webhook_signals_pending on webhook_signals(status, created_at);
create index if not exists idx_webhook_signals_user on webhook_signals(user_id, created_at desc);

create table if not exists admin_audit_logs (
  id             text primary key,
  admin_email    text not null,
  action         text not null,
  target_user_id text,
  details_json   text,
  created_at     integer not null
);
create index if not exists idx_admin_audit_created on admin_audit_logs(created_at desc);
