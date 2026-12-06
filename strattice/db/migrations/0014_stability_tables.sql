-- Stability & third-party independence tables (FX cache, candle cache, ops errors, watchdog alerts, R2 backups)

create table if not exists fx_rates (
  base       text primary key,
  rates_json text not null,
  updated_at integer not null
);

create table if not exists market_candles (
  exchange   text not null,
  pair       text not null,
  interval   text not null,
  bars_json  text not null,
  updated_at integer not null,
  primary key (exchange, pair, interval)
);

create table if not exists ops_errors (
  id         text primary key,
  source     text not null,
  level      text not null default 'error',
  message    text not null,
  meta_json  text,
  created_at integer not null
);
create index if not exists idx_ops_errors_created on ops_errors(created_at desc);

create table if not exists ops_alerts (
  key           text primary key,
  status        text not null,
  fail_count    integer not null default 0,
  last_alert_at integer not null default 0,
  last_message  text,
  updated_at    integer not null
);

create table if not exists ops_backups (
  id          text primary key,
  bucket      text not null,
  object_key  text not null,
  bytes       integer not null,
  tables_json text not null,
  status      text not null,
  error       text,
  created_at  integer not null
);
create index if not exists idx_ops_backups_created on ops_backups(created_at desc);
