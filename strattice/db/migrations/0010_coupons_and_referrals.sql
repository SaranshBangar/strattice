-- Migration 0010: Coupon codes, redemption ledger, and referral program.

alter table subscription_checkouts add column base_amount_inr integer;
alter table subscription_checkouts add column discount_inr integer;
alter table subscription_checkouts add column expected_amount_inr integer;
alter table subscription_checkouts add column bonus_days integer;
alter table subscription_checkouts add column coupon_id text;
alter table subscription_checkouts add column coupon_code text;
alter table subscription_checkouts add column referral_id text;
alter table subscription_checkouts add column referral_code text;

create table if not exists coupons (
  id                   text primary key,
  code                 text unique not null,
  campaign_tag         text,
  note                 text,
  discount_type        text not null,
  discount_value       integer not null,
  max_discount_inr     integer,
  applicable_plans     text,
  min_order_inr        integer not null default 0,
  first_time_only      integer not null default 0,
  allowed_email_domain text,
  max_redemptions      integer,
  current_redemptions  integer not null default 0,
  reserved_redemptions integer not null default 0,
  max_per_user         integer not null default 1,
  starts_at            integer,
  expires_at           integer,
  active               integer not null default 1,
  created_by           text not null,
  created_at           text not null default (datetime('now')),
  updated_at           text not null default (datetime('now'))
);
create index if not exists idx_coupons_active_expires on coupons(active, expires_at);
create index if not exists idx_coupons_campaign on coupons(campaign_tag);

create table if not exists coupon_redemptions (
  id               text primary key,
  coupon_id        text not null references coupons(id) on delete cascade,
  coupon_code      text not null,
  user_id          text not null references user(id) on delete cascade,
  user_slot        integer not null default 0,
  order_id         text unique not null,
  plan_id          text not null,
  base_amount_inr  integer not null,
  discount_inr     integer not null default 0,
  final_amount_inr integer not null,
  bonus_days       integer not null default 0,
  status           text not null default 'reserved',
  reserved_until   integer,
  created_at       text not null default (datetime('now')),
  completed_at     text
);
create unique index if not exists idx_redemptions_user_slot
  on coupon_redemptions(coupon_id, user_id, user_slot)
  where status in ('reserved', 'redeemed');
create index if not exists idx_redemptions_coupon on coupon_redemptions(coupon_id, created_at desc);
create index if not exists idx_redemptions_user on coupon_redemptions(user_id, coupon_id);
create index if not exists idx_redemptions_reserved_ttl
  on coupon_redemptions(status, reserved_until);

create table if not exists referral_settings (
  id                       text primary key default 'singleton',
  enabled                  integer not null default 1,
  friend_discount_pct      integer not null default 15,
  friend_bonus_days        integer not null default 0,
  referrer_bonus_days      integer not null default 30,
  min_order_inr            integer not null default 199,
  max_rewards_per_referrer integer not null default 12,
  updated_at               text not null default (datetime('now')),
  updated_by               text
);

create table if not exists referral_codes (
  user_id    text primary key references user(id) on delete cascade,
  code       text unique not null,
  active     integer not null default 1,
  created_at text not null default (datetime('now'))
);

create table if not exists referrals (
  id                    text primary key,
  referrer_user_id      text not null references user(id) on delete cascade,
  referred_user_id      text unique not null references user(id) on delete cascade,
  referral_code         text not null,
  status                text not null default 'pending',
  qualifying_order_id   text unique,
  referred_discount_inr integer not null default 0,
  friend_bonus_days     integer not null default 0,
  referrer_bonus_days   integer not null default 0,
  signup_ip_hash        text,
  flagged               integer not null default 0,
  flag_reason           text,
  created_at            text not null default (datetime('now')),
  rewarded_at           text
);
create index if not exists idx_referrals_referrer on referrals(referrer_user_id, status);
create index if not exists idx_referrals_created on referrals(created_at desc);
