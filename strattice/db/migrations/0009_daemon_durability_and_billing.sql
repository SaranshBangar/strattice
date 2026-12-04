-- 0009: Ephemeral Vercel Daemon durability (positions peak_price/entry_ts, engine_meta,
-- supervisor_lease), billing checkout/idempotency/out-of-order protection, and scale indexes.
-- Apply with:
--   wrangler d1 execute strattice --file strattice/db/migrations/0009_daemon_durability_and_billing.sql --remote

alter table positions add column peak_price real not null default 0;
alter table positions add column entry_ts integer not null default 0;

create table if not exists engine_meta (
  user_id    text not null references user(id) on delete cascade,
  key        text not null,
  value      text not null,
  updated_at text not null default (datetime('now')),
  primary key (user_id, key)
);

create table if not exists supervisor_lease (
  id         text primary key default 'singleton',
  owner_id   text not null,
  expires_at integer not null
);

create table if not exists subscription_checkouts (
  cashfree_sub_id text primary key,
  user_id         text not null references user(id) on delete cascade,
  tier            text not null,
  status          text not null default 'pending',
  created_at      text not null default (datetime('now'))
);
create index if not exists idx_subscription_checkouts_user on subscription_checkouts(user_id);

alter table billing_events add column processed_at text;
alter table subscriptions add column last_event_ts integer not null default 0;

create index if not exists idx_bot_state_active on bot_state(active);
create index if not exists idx_subscriptions_status_end on subscriptions(status, period_end);
create index if not exists idx_billing_events_user on billing_events(user_id);
create index if not exists idx_user_created on user(createdAt desc);
