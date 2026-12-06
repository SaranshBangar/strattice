-- Migration 0011: Webhook lease claim column + missing email/index DDLs.

alter table billing_events add column claimed_until integer;

create index if not exists idx_subscription_checkouts_user on subscription_checkouts(user_id);
create index if not exists idx_billing_events_user on billing_events(user_id);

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
