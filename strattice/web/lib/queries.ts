// App data access on D1 (raw SQL). Server-only (uses the master key for credential crypto).
import "server-only";
import { randomUUID } from "crypto";
import { d1Batch, d1Query, d1First } from "./d1";
import { decrypt, encrypt } from "./crypto";
import { resolveTier, isAllowed, type Tier } from "./entitlements";
import {
  DEFAULT_EXCHANGE,
  exchangeOf,
  marketFor,
  type Exchange,
} from "./exchanges";
import {
  escapeLike,
  type AdminEmailFilter,
  type WeeklyDigestPayload,
} from "./email-admin";

// ---------- subscription / tier ----------
export interface SubRow {
  tier: string;
  status: string;
  period_end: number | null;
  cashfree_sub_id: string | null;
  last_event_ts?: number | null;
}

export async function getSubscription(userId: string): Promise<SubRow | null> {
  try {
    return await d1First<SubRow>(
      "select tier, status, period_end, cashfree_sub_id, last_event_ts from subscriptions where user_id = ?",
      [userId],
    );
  } catch (e) {
    if (!String(e).includes("no such column: last_event_ts")) throw e;
    try {
      await d1Query(
        "alter table subscriptions add column last_event_ts integer not null default 0",
      );
    } catch (e2) {
      if (!String(e2).includes("duplicate column")) throw e2;
    }
    return d1First<SubRow>(
      "select tier, status, period_end, cashfree_sub_id, last_event_ts from subscriptions where user_id = ?",
      [userId],
    );
  }
}

/** Pure helper so callers with a fetched subscription row don't re-query D1. */
export function resolveEffectiveTier(
  row: SubRow | null,
  nowSec = Date.now() / 1000,
): Tier {
  if (!row) return resolveTier("free");
  const live = row.period_end != null && row.period_end > nowSec;
  const ok =
    live &&
    (row.status === "active" ||
      row.status === "cancelled" ||
      row.status === "past_due");
  return resolveTier(ok ? row.tier : "free");
}

/** Entitled while period hasn't ended and the sub isn't expired. Both 'cancelled' and
 *  'past_due' keep access until period_end (grace). No row -> free. */
export async function effectiveTier(userId: string): Promise<Tier> {
  return resolveEffectiveTier(await getSubscription(userId));
}

const CHECKOUTS_DDL = `create table if not exists subscription_checkouts (
  cashfree_sub_id     text primary key,
  user_id             text not null references user(id) on delete cascade,
  tier                text not null,
  status              text not null default 'pending',
  base_amount_inr     integer,
  discount_inr        integer,
  expected_amount_inr integer,
  bonus_days          integer,
  coupon_id           text,
  coupon_code         text,
  referral_id         text,
  referral_code       text,
  created_at          text not null default (datetime('now'))
)`;

const CHECKOUTS_ALTER_DDLS = [
  "alter table subscription_checkouts add column base_amount_inr integer",
  "alter table subscription_checkouts add column discount_inr integer",
  "alter table subscription_checkouts add column expected_amount_inr integer",
  "alter table subscription_checkouts add column bonus_days integer",
  "alter table subscription_checkouts add column coupon_id text",
  "alter table subscription_checkouts add column coupon_code text",
  "alter table subscription_checkouts add column referral_id text",
  "alter table subscription_checkouts add column referral_code text",
];

async function withCheckoutsTable<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const msg = String(e);
      if (msg.includes("no such table: subscription_checkouts")) {
        await d1Query(CHECKOUTS_DDL);
        continue;
      }
      if (
        msg.includes("no such column:") ||
        msg.includes("has no column named")
      ) {
        for (const ddl of CHECKOUTS_ALTER_DDLS) {
          try {
            await d1Query(ddl);
          } catch (e2) {
            if (!String(e2).includes("duplicate column")) throw e2;
          }
        }
        continue;
      }
      throw e;
    }
  }
  return fn();
}

export interface PendingCheckoutPromo {
  baseAmountInr?: number | null;
  discountInr?: number | null;
  expectedAmountInr?: number | null;
  bonusDays?: number | null;
  couponId?: string | null;
  couponCode?: string | null;
  referralId?: string | null;
  referralCode?: string | null;
  status?: string;
}

export interface CheckoutRow {
  user_id: string;
  tier: string;
  status: string;
  base_amount_inr: number | null;
  discount_inr: number | null;
  expected_amount_inr: number | null;
  bonus_days: number | null;
  coupon_id: string | null;
  coupon_code: string | null;
  referral_id: string | null;
  referral_code: string | null;
}

export async function createPendingSubscription(
  userId: string,
  cashfreeSubId: string,
  tier: string,
  promo?: PendingCheckoutPromo,
) {
  // Store checkout attempts separately so an abandoned upgrade never clobbers the
  // user's active paid subscription row or loses their old cashfree_sub_id.
  const status = promo?.status ?? "pending";
  await withCheckoutsTable(() =>
    d1Query(
      `insert into subscription_checkouts(
         cashfree_sub_id, user_id, tier, status,
         base_amount_inr, discount_inr, expected_amount_inr, bonus_days,
         coupon_id, coupon_code, referral_id, referral_code
       )
       values (?,?,?,?,?,?,?,?,?,?,?,?)
       on conflict(cashfree_sub_id) do update set
         status=excluded.status,
         base_amount_inr=excluded.base_amount_inr,
         discount_inr=excluded.discount_inr,
         expected_amount_inr=excluded.expected_amount_inr,
         bonus_days=excluded.bonus_days,
         coupon_id=excluded.coupon_id,
         coupon_code=excluded.coupon_code,
         referral_id=excluded.referral_id,
         referral_code=excluded.referral_code`,
      [
        cashfreeSubId,
        userId,
        tier,
        status,
        promo?.baseAmountInr ?? null,
        promo?.discountInr ?? null,
        promo?.expectedAmountInr ?? null,
        promo?.bonusDays ?? null,
        promo?.couponId ?? null,
        promo?.couponCode ?? null,
        promo?.referralId ?? null,
        promo?.referralCode ?? null,
      ],
    ),
  );
}

export async function markCheckoutStatus(
  cashfreeSubId: string,
  status: string,
) {
  await withCheckoutsTable(() =>
    d1Query(
      "update subscription_checkouts set status = ? where cashfree_sub_id = ?",
      [status, cashfreeSubId],
    ),
  );
}

export async function getCheckoutByCashfreeSub(
  cashfreeSubId: string,
): Promise<CheckoutRow | null> {
  return withCheckoutsTable(() =>
    d1First<CheckoutRow>(
      `select user_id, tier, status,
              base_amount_inr, discount_inr, expected_amount_inr, bonus_days,
              coupon_id, coupon_code, referral_id, referral_code
       from subscription_checkouts where cashfree_sub_id = ?`,
      [cashfreeSubId],
    ),
  );
}

/** Atomically transition a pending checkout to active, returning the claimed row once. */
export async function claimPendingCheckout(
  orderId: string,
): Promise<CheckoutRow | null> {
  return withCheckoutsTable(async () => {
    const rows = await d1Query<CheckoutRow>(
      `update subscription_checkouts
       set status = 'active'
       where cashfree_sub_id = ? and status = 'pending'
       returning user_id, tier, status,
                 base_amount_inr, discount_inr, expected_amount_inr, bonus_days,
                 coupon_id, coupon_code, referral_id, referral_code`,
      [orderId],
    );
    return rows[0] ?? null;
  });
}

/** Atomically record a legacy tagged order checkout when no pending checkout row exists. */
export async function claimLegacyOrderCheckout(args: {
  orderId: string;
  userId: string;
  tier: string;
  amountInr: number;
}): Promise<boolean> {
  return withCheckoutsTable(async () => {
    const rows = await d1Query<{ cashfree_sub_id: string }>(
      `insert into subscription_checkouts(
         cashfree_sub_id, user_id, tier, status,
         base_amount_inr, discount_inr, expected_amount_inr, bonus_days
       ) values (?,?,?, 'active', ?, 0, ?, 0)
       on conflict(cashfree_sub_id) do nothing
       returning cashfree_sub_id`,
      [args.orderId, args.userId, args.tier, args.amountInr, args.amountInr],
    );
    return rows.length > 0;
  });
}

/** Email + name for a user, for notifications. `created_at` is unix seconds. */
export async function getUserContact(userId: string): Promise<{
  email: string;
  name: string | null;
  created_at: number | null;
} | null> {
  return d1First<{
    email: string;
    name: string | null;
    created_at: number | null;
  }>("select email, name, createdAt as created_at from user where id = ?", [
    userId,
  ]);
}

// ---------- notification preferences ----------
export interface NotificationPrefs {
  email_enabled: number; // 0/1
  telegram_enabled: number; // 0/1
  telegram_chat_id: string | null;
}

const DEFAULT_PREFS: NotificationPrefs = {
  email_enabled: 1,
  telegram_enabled: 0,
  telegram_chat_id: null,
};

// notification_prefs shipped after the original schema, so deployed D1 databases may not
// have it yet (schema.sql is applied manually with wrangler). Rather than 500 the account
// page until someone runs the migration, create the table on first miss and retry -
// the DDL is byte-identical to strattice/db/schema.sql and idempotent.
const PREFS_DDL = `create table if not exists notification_prefs (
  user_id          text primary key references user(id) on delete cascade,
  email_enabled    integer not null default 1,
  telegram_enabled integer not null default 0,
  telegram_chat_id text,
  currency         text not null default 'INR',
  stat_window      text not null default '1d',
  allow_shorting   integer not null default 0,
  btc_filter_enabled integer not null default 1,
  updated_at       text not null default (datetime('now'))
)`;

// currency shipped after notification_prefs itself, so deployed tables may lack the column.
const CURRENCY_DDL = `alter table notification_prefs add column currency text not null default 'INR'`;
// stat_window shipped after currency, so deployed tables may lack it too (migration 0006).
const STAT_WINDOW_DDL = `alter table notification_prefs add column stat_window text not null default '1d'`;
// allow_shorting shipped after stat_window (migration 0007): opt-in gate for short-capable
// strategy templates. Default OFF - shorting is an explicit, separate consent.
const ALLOW_SHORTING_DDL = `alter table notification_prefs add column allow_shorting integer not null default 0`;
// btc_filter_enabled shipped in migration 0015: optional per-user override for the BTC 100-day SMA regime filter. Default ON.
const BTC_FILTER_DDL = `alter table notification_prefs add column btc_filter_enabled integer not null default 1`;

async function withPrefsTable<T>(fn: () => Promise<T>): Promise<T> {
  const ignoreDup = async (ddl: string) => {
    try {
      await d1Query(ddl);
    } catch (e2) {
      if (!String(e2).includes("duplicate column")) throw e2;
    }
  };
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const msg = String(e);
      if (msg.includes("no such table: notification_prefs")) {
        await d1Query(PREFS_DDL);
        continue;
      }
      if (msg.includes("no such column: currency")) {
        await ignoreDup(CURRENCY_DDL);
        continue;
      }
      if (msg.includes("no such column: stat_window")) {
        await ignoreDup(STAT_WINDOW_DDL);
        continue;
      }
      if (msg.includes("no such column: allow_shorting")) {
        await ignoreDup(ALLOW_SHORTING_DDL);
        continue;
      }
      if (msg.includes("no such column: btc_filter_enabled")) {
        await ignoreDup(BTC_FILTER_DDL);
        continue;
      }
      throw e;
    }
  }
  return fn();
}

export interface UserPrefs {
  emailEnabled: boolean;
  telegramEnabled: boolean;
  telegramChatId: string | null;
  currency: string;
  statWindow: string;
  allowShorting: boolean;
  btcFilterEnabled: boolean;
}

/** Read all user preferences in a single D1 round-trip. */
export async function getUserPrefs(userId: string): Promise<UserPrefs> {
  const row = await withPrefsTable(() =>
    d1First<{
      email_enabled: number;
      telegram_enabled: number;
      telegram_chat_id: string | null;
      currency: string | null;
      stat_window: string | null;
      allow_shorting: number | null;
      btc_filter_enabled: number | null;
    }>(
      "select email_enabled, telegram_enabled, telegram_chat_id, currency, stat_window, allow_shorting, btc_filter_enabled from notification_prefs where user_id = ?",
      [userId],
    ),
  );
  if (!row) {
    return {
      emailEnabled: true,
      telegramEnabled: false,
      telegramChatId: null,
      currency: "INR",
      statWindow: "1d",
      allowShorting: false,
      btcFilterEnabled: true,
    };
  }
  return {
    emailEnabled: !!row.email_enabled,
    telegramEnabled: !!row.telegram_enabled,
    telegramChatId: row.telegram_chat_id ?? null,
    currency: row.currency ?? "INR",
    statWindow: row.stat_window ?? "1d",
    allowShorting: !!row.allow_shorting,
    btcFilterEnabled: row.btc_filter_enabled == null ? true : !!row.btc_filter_enabled,
  };
}

/** A user's notification settings. No row => email on, telegram off (existing users keep emails). */
export async function getNotificationPrefs(
  userId: string,
): Promise<NotificationPrefs> {
  const row = await withPrefsTable(() =>
    d1First<NotificationPrefs>(
      "select email_enabled, telegram_enabled, telegram_chat_id from notification_prefs where user_id = ?",
      [userId],
    ),
  );
  return row ?? { ...DEFAULT_PREFS };
}

/** Upsert only the provided fields, leaving the rest at their current (or default) value. */
export async function setNotificationPrefs(
  userId: string,
  patch: {
    emailEnabled?: boolean;
    telegramEnabled?: boolean;
    telegramChatId?: string | null;
  },
) {
  const cur = await getNotificationPrefs(userId);
  const emailEnabled = patch.emailEnabled ?? !!cur.email_enabled;
  const telegramEnabled = patch.telegramEnabled ?? !!cur.telegram_enabled;
  const chatId =
    patch.telegramChatId !== undefined
      ? patch.telegramChatId
      : cur.telegram_chat_id;
  await withPrefsTable(() =>
    d1Query(
      `insert into notification_prefs(user_id, email_enabled, telegram_enabled, telegram_chat_id, updated_at)
     values (?,?,?,?, datetime('now'))
     on conflict(user_id) do update set email_enabled=excluded.email_enabled,
       telegram_enabled=excluded.telegram_enabled, telegram_chat_id=excluded.telegram_chat_id,
       updated_at=datetime('now')`,
      [userId, emailEnabled ? 1 : 0, telegramEnabled ? 1 : 0, chatId],
    ),
  );
}

/** A user's preferred display currency. No row => INR. */
export async function getCurrency(userId: string): Promise<string> {
  const row = await withPrefsTable(() =>
    d1First<{ currency: string }>(
      "select currency from notification_prefs where user_id = ?",
      [userId],
    ),
  );
  return row?.currency ?? "INR";
}

export async function setCurrency(userId: string, currency: string) {
  await withPrefsTable(() =>
    d1Query(
      `insert into notification_prefs(user_id, currency, updated_at)
     values (?,?, datetime('now'))
     on conflict(user_id) do update set currency=excluded.currency, updated_at=datetime('now')`,
      [userId, currency],
    ),
  );
}

/** The user's dashboard stat-card trend timeline (1h|6h|1d|1w|1m|all). No row => 1d. */
export async function getStatWindow(userId: string): Promise<string> {
  const row = await withPrefsTable(() =>
    d1First<{ stat_window: string }>(
      "select stat_window from notification_prefs where user_id = ?",
      [userId],
    ),
  );
  return row?.stat_window ?? "1d";
}

export async function setStatWindow(userId: string, statWindow: string) {
  await withPrefsTable(() =>
    d1Query(
      `insert into notification_prefs(user_id, stat_window, updated_at)
     values (?,?, datetime('now'))
     on conflict(user_id) do update set stat_window=excluded.stat_window, updated_at=datetime('now')`,
      [userId, statWindow],
    ),
  );
}

/** Whether the user has explicitly opted in to short-capable strategy templates.
 *  No row => false: shorting is a separate consent, never a default. */
export async function getAllowShorting(userId: string): Promise<boolean> {
  const row = await withPrefsTable(() =>
    d1First<{ allow_shorting: number }>(
      "select allow_shorting from notification_prefs where user_id = ?",
      [userId],
    ),
  );
  return !!row?.allow_shorting;
}

export async function setAllowShorting(userId: string, allowed: boolean) {
  await withPrefsTable(() =>
    d1Query(
      `insert into notification_prefs(user_id, allow_shorting, updated_at)
     values (?,?, datetime('now'))
     on conflict(user_id) do update set allow_shorting=excluded.allow_shorting, updated_at=datetime('now')`,
      [userId, allowed ? 1 : 0],
    ),
  );
}

export async function setBtcFilterEnabled(userId: string, enabled: boolean) {
  await withPrefsTable(() =>
    d1Query(
      `insert into notification_prefs(user_id, btc_filter_enabled, updated_at)
     values (?,?, datetime('now'))
     on conflict(user_id) do update set btc_filter_enabled=excluded.btc_filter_enabled, updated_at=datetime('now')`,
      [userId, enabled ? 1 : 0],
    ),
  );
}

/** Everything the notify webhook needs for one user in a single round-trip. */
export interface NotifyTarget {
  email: string;
  email_enabled: number;
  telegram_enabled: number;
  telegram_chat_id: string | null;
}
export async function getNotifyTarget(
  userId: string,
): Promise<NotifyTarget | null> {
  return withPrefsTable(() =>
    d1First<NotifyTarget>(
      `select u.email,
            coalesce(np.email_enabled, 1) as email_enabled,
            coalesce(np.telegram_enabled, 0) as telegram_enabled,
            np.telegram_chat_id
     from user u left join notification_prefs np on np.user_id = u.id
     where u.id = ?`,
      [userId],
    ),
  );
}

export async function userIdByCashfreeSub(
  cashfreeSubId: string,
): Promise<string | null> {
  const row = await d1First<{ user_id: string }>(
    "select user_id from subscriptions where cashfree_sub_id = ?",
    [cashfreeSubId],
  );
  if (row?.user_id) return row.user_id;
  const co = await getCheckoutByCashfreeSub(cashfreeSubId);
  return co?.user_id ?? null;
}

export async function activateSubscriptionFromWebhook(args: {
  userId: string;
  cashfreeSubId: string;
  tier: string;
  periodEndUnix: number;
  eventTs: number;
}) {
  await d1Query(
    `insert into subscriptions(user_id, tier, status, cashfree_sub_id, period_end, last_event_ts, updated_at)
     values (?,?, 'active', ?, ?, ?, datetime('now'))
     on conflict(user_id) do update set
       tier=excluded.tier,
       status='active',
       cashfree_sub_id=excluded.cashfree_sub_id,
       period_end=max(coalesce(subscriptions.period_end, 0), excluded.period_end),
       last_event_ts=max(coalesce(subscriptions.last_event_ts, 0), excluded.last_event_ts),
       updated_at=datetime('now')`,
    [args.userId, args.tier, args.cashfreeSubId, args.periodEndUnix, args.eventTs],
  );
  await markCheckoutStatus(args.cashfreeSubId, "active");
}

export async function activatePrepaidPassFromWebhook(args: {
  userId: string;
  orderId: string;
  durationDays: number;
  eventTs: number;
}): Promise<number> {
  const nowSec = Math.floor(Date.now() / 1000);
  const cur = await getSubscription(args.userId);
  const baseSec =
    cur?.period_end != null && cur.period_end > nowSec ? cur.period_end : nowSec;
  const periodEndUnix = baseSec + args.durationDays * 86_400;
  await d1Query(
    `insert into subscriptions(user_id, tier, status, cashfree_sub_id, period_end, last_event_ts, updated_at)
     values (?,'pro','active', null, ?, ?, datetime('now'))
     on conflict(user_id) do update set
       tier='pro',
       status='active',
       cashfree_sub_id=null,
       period_end=excluded.period_end,
       last_event_ts=max(coalesce(subscriptions.last_event_ts, 0), excluded.last_event_ts),
       updated_at=datetime('now')`,
    [args.userId, periodEndUnix, args.eventTs],
  );
  await markCheckoutStatus(args.orderId, "active");
  return periodEndUnix;
}

/** Add bonus Pro days to a user's period_end without disturbing an active AutoPay mandate.
 *  If the user is currently free or expired, activates Pro for `extraDays`. */
export async function extendProDays(
  userId: string,
  extraDays: number,
): Promise<number> {
  const safeDays = Math.max(1, Math.min(3650, Math.trunc(extraDays)));
  const nowSec = Math.floor(Date.now() / 1000);
  const cur = await getSubscription(userId);
  const currentlyActivePaid =
    cur != null &&
    cur.tier !== "free" &&
    cur.period_end != null &&
    cur.period_end > nowSec &&
    (cur.status === "active" ||
      cur.status === "cancelled" ||
      cur.status === "past_due");
  const baseSec = currentlyActivePaid ? cur.period_end! : nowSec;
  const periodEndUnix = baseSec + safeDays * 86_400;
  const nextTier = currentlyActivePaid ? cur.tier : "pro";
  const nextStatus = currentlyActivePaid ? cur.status : "active";
  const nextSubId = currentlyActivePaid ? cur.cashfree_sub_id : null;
  await d1Query(
    `insert into subscriptions(user_id, tier, status, cashfree_sub_id, period_end, updated_at)
     values (?, ?, ?, ?, ?, datetime('now'))
     on conflict(user_id) do update set
       tier=excluded.tier,
       status=excluded.status,
       cashfree_sub_id=excluded.cashfree_sub_id,
       period_end=excluded.period_end,
       updated_at=datetime('now')`,
    [userId, nextTier, nextStatus, nextSubId, periodEndUnix],
  );
  return periodEndUnix;
}

export async function setSubscriptionStatus(
  cashfreeSubId: string,
  status: string,
  periodEndUnix?: number | null,
  eventTs?: number,
) {
  if (periodEndUnix === undefined) {
    await d1Query(
      "update subscriptions set status=?, last_event_ts=max(coalesce(last_event_ts,0), ?), updated_at=datetime('now') where cashfree_sub_id=?",
      [status, eventTs ?? 0, cashfreeSubId],
    );
  } else {
    await d1Query(
      "update subscriptions set status=?, period_end=?, last_event_ts=max(coalesce(last_event_ts,0), ?), updated_at=datetime('now') where cashfree_sub_id=?",
      [status, periodEndUnix, eventTs ?? 0, cashfreeSubId],
    );
  }
}

const BILLING_EVENTS_ALTER_DDLS = [
  "alter table billing_events add column processed_at text",
  "alter table billing_events add column claimed_until integer",
];

async function withBillingProcessedCol<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const msg = String(e);
      if (msg.includes("no such column:") || msg.includes("has no column named")) {
        for (const ddl of BILLING_EVENTS_ALTER_DDLS) {
          try {
            await d1Query(ddl);
          } catch (e2) {
            if (!String(e2).includes("duplicate column")) throw e2;
          }
        }
        continue;
      }
      throw e;
    }
  }
  return fn();
}

/** Atomic lease-based idempotency claim for webhooks (120s lease TTL). */
export async function beginBillingEvent(
  eventId: string,
  userId: string | null,
  type: string,
  raw: string,
): Promise<boolean> {
  return withBillingProcessedCol(async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const leaseUntil = nowSec + 120;
    const claimed = await d1Query<{ id: string }>(
      `insert into billing_events(id, user_id, cashfree_event_id, type, raw, processed_at, claimed_until)
       values (?,?,?,?,?, null, ?)
       on conflict(cashfree_event_id) do update set
         claimed_until = excluded.claimed_until
       where billing_events.processed_at is null
         and (billing_events.claimed_until is null or billing_events.claimed_until < ?)
       returning id`,
      [randomUUID(), userId, eventId, type, raw, leaseUntil, nowSec],
    );
    return claimed.length > 0;
  });
}

export async function releaseBillingEventClaim(eventId: string): Promise<void> {
  await withBillingProcessedCol(() =>
    d1Query(
      "update billing_events set claimed_until = null where cashfree_event_id = ? and processed_at is null",
      [eventId],
    ),
  );
}

export async function markBillingEventProcessed(eventId: string): Promise<void> {
  await withBillingProcessedCol(() =>
    d1Query(
      "update billing_events set processed_at = datetime('now'), claimed_until = null where cashfree_event_id = ?",
      [eventId],
    ),
  );
}

// ---------- credentials ----------
// exchange shipped after the original table (migration 0008): self-heal the column on
// first miss so the account page never 500s on a D1 that predates it. Every existing
// credential row is a CoinDCX key, hence the default.
const EXCHANGE_DDL = `alter table exchange_credentials add column exchange text not null default 'coindcx'`;

async function withExchangeColumn<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!String(e).includes("no such column: exchange")) throw e;
    try {
      await d1Query(EXCHANGE_DDL);
    } catch (e2) {
      if (!String(e2).includes("duplicate column")) throw e2;
    }
    return fn();
  }
}

export async function credentialsLinked(
  userId: string,
): Promise<{ linked: boolean; label?: string; exchange: Exchange }> {
  const row = await withExchangeColumn(() =>
    d1First<{ key_label: string; exchange: string }>(
      "select key_label, exchange from exchange_credentials where user_id = ?",
      [userId],
    ),
  );
  return row
    ? { linked: true, label: row.key_label, exchange: exchangeOf(row.exchange) }
    : { linked: false, exchange: DEFAULT_EXCHANGE };
}

export async function saveCredentials(
  userId: string,
  apiKey: string,
  secret: string,
  label: string,
  exchange: Exchange,
) {
  const [k, s] = await Promise.all([encrypt(apiKey), encrypt(secret)]);
  await withExchangeColumn(() =>
    d1Query(
      `insert into exchange_credentials(user_id, api_key_enc, secret_enc, key_label, exchange)
       values (?,?,?,?,?)
       on conflict(user_id) do update set api_key_enc=excluded.api_key_enc,
         secret_enc=excluded.secret_enc, key_label=excluded.key_label,
         exchange=excluded.exchange, created_at=datetime('now')`,
      [userId, k, s, label || "default", exchange],
    ),
  );
  await d1Query(
    "update bot_state set last_error = null, updated_at = datetime('now') where user_id = ?",
    [userId],
  ).catch(() => {});
}

export async function deleteCredentials(userId: string) {
  await d1Query("delete from exchange_credentials where user_id = ?", [userId]);
  await d1Query(
    "update bot_state set last_error = null, updated_at = datetime('now') where user_id = ?",
    [userId],
  ).catch(() => {});
}

/** Re-spell every saved strategy market for a new exchange after an exchange switch
 *  (I-BTC_INR <-> B-BTC_USDT), so the picker, dashboard and engine all agree. */
export async function remapStrategyMarkets(userId: string, exchange: Exchange) {
  const rows = await listStrategies(userId);
  for (const r of rows) {
    const usdt = /^B-([A-Z0-9]+)_USDT$/.exec(r.market);
    const next =
      exchange === "coindcx" && usdt
        ? `I-${usdt[1]}_INR`
        : marketFor(exchange, r.market);
    if (next !== r.market)
      await d1Query(
        "update user_strategies set market = ? where id = ? and user_id = ?",
        [next, r.id, userId],
      );
  }
}

// ---------- strategies ----------
export interface StrategyRow {
  id: string;
  template: string;
  market: string;
  params: string | null;
  enabled: number;
  position: number;
  weight: number;
}
async function withWeightColumn<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!String(e).includes("no such column: weight")) throw e;
    try {
      await d1Query(
        "alter table user_strategies add column weight real not null default 1.0",
      );
    } catch (e2) {
      if (!String(e2).includes("duplicate column")) throw e2;
    }
    return fn();
  }
}

export async function listStrategies(userId: string): Promise<StrategyRow[]> {
  return withWeightColumn(() =>
    d1Query<StrategyRow>(
      "select id, template, market, params, enabled, position, weight from user_strategies where user_id = ? order by position",
      [userId],
    ),
  );
}

export async function addStrategy(
  userId: string,
  template: string,
  market: string,
  params?: string | null,
) {
  const [tier, rows] = await Promise.all([
    effectiveTier(userId),
    listStrategies(userId),
  ]);
  if (!isAllowed(tier, template))
    throw new Error(`${template} not allowed on the ${tier.name} plan`);
  if ((template === "custom" || params != null) && !tier.custom) {
    throw new Error(
      `Custom parameters are not available on the ${tier.name} plan`,
    );
  }
  const enabledCount = rows.filter((r) => r.enabled).length;
  // new strategies start enabled only if there's room under the cap; else added disabled.
  const enabled =
    tier.maxActive === null || enabledCount < tier.maxActive ? 1 : 0;
  const maxPos = rows.reduce((m, r) => Math.max(m, r.position), -1);
  const pos = maxPos + 1;
  await d1Query(
    "insert into user_strategies(id,user_id,template,market,enabled,position,params) values (?,?,?,?,?,?,?)",
    [randomUUID(), userId, template, market, enabled, pos, params ?? null],
  );
}

export async function addStrategiesBatch(
  userId: string,
  items: { template: string; market: string; params: string | null }[],
) {
  const [tier, rows] = await Promise.all([
    effectiveTier(userId),
    listStrategies(userId),
  ]);
  let enabledCount = rows.filter((r) => r.enabled).length;
  let pos = rows.reduce((m, r) => Math.max(m, r.position), -1) + 1;

  for (const item of items) {
    if (!isAllowed(tier, item.template)) {
      throw new Error(`${item.template} not allowed on the ${tier.name} plan`);
    }
    if ((item.template === "custom" || item.params != null) && !tier.custom) {
      throw new Error(
        `Custom parameters are not available on the ${tier.name} plan`,
      );
    }
    const enabled =
      tier.maxActive === null || enabledCount < tier.maxActive ? 1 : 0;
    if (enabled) enabledCount++;
    await d1Query(
      "insert into user_strategies(id,user_id,template,market,enabled,position,params) values (?,?,?,?,?,?,?)",
      [
        randomUUID(),
        userId,
        item.template,
        item.market,
        enabled,
        pos++,
        item.params,
      ],
    );
  }
}

export async function setStrategyEnabled(
  userId: string,
  id: string,
  enabled: boolean,
) {
  if (enabled) {
    const [tier, rows] = await Promise.all([
      effectiveTier(userId),
      listStrategies(userId),
    ]);
    const target = rows.find((r) => r.id === id);
    if (!target) throw new Error("Strategy not found");
    if (!isAllowed(tier, target.template))
      throw new Error(`${target.template} not allowed on the ${tier.name} plan`);
    const enabledCount = rows.filter((r) => r.enabled && r.id !== id).length;
    if (tier.maxActive !== null && enabledCount >= tier.maxActive)
      throw new Error(
        `Plan ${tier.name} allows ${tier.maxActive} active strategies`,
      );
  }
  await d1Query(
    "update user_strategies set enabled = ? where id = ? and user_id = ?",
    [enabled ? 1 : 0, id, userId],
  );
}

// Capital split among a user's enabled strategies. Weights are relative, not
// percentages - bot/sizing.py normalizes by their sum, so {a: 1, b: 1} and
// {a: 50, b: 50} behave identically. Only rows the caller passes are touched.
export async function setStrategyWeights(
  userId: string,
  weights: Record<string, number>,
) {
  await Promise.all(
    Object.entries(weights).map(([id, weight]) =>
      d1Query(
        "update user_strategies set weight = ? where id = ? and user_id = ?",
        [weight, id, userId],
      ),
    ),
  );
}

export async function removeStrategy(userId: string, id: string) {
  await d1Query("delete from user_strategies where id = ? and user_id = ?", [
    id,
    userId,
  ]);
}

// ---------- bot state ----------
export interface BotState {
  active: number;
  live: number;
  last_heartbeat: number | null;
  last_error: string | null;
}
export async function getBotState(userId: string): Promise<BotState> {
  const row = await d1First<BotState>(
    "select active, live, last_heartbeat, last_error from bot_state where user_id = ?",
    [userId],
  );
  return row ?? { active: 0, live: 0, last_heartbeat: null, last_error: null };
}
export async function setBotState(
  userId: string,
  patch: { active?: boolean; live?: boolean },
) {
  // Single upsert instead of a read-then-merge-then-write: unspecified fields are bound
  // as SQL NULL and `coalesce`d against the existing row (or the column default on first
  // insert), so a patch touching only one field never has to fetch the other one first.
  // Safe because active/live are non-nullable booleans - there's no real value that could
  // be confused with "not provided" (contrast with notification_prefs.telegram_chat_id,
  // which IS legitimately nullable and keeps its read-then-write for that reason).
  const activeVal = patch.active === undefined ? null : patch.active ? 1 : 0;
  const liveVal = patch.live === undefined ? null : patch.live ? 1 : 0;
  await d1Query(
    `insert into bot_state(user_id, active, live) values (?, coalesce(?, 0), coalesce(?, 0))
     on conflict(user_id) do update set
       active = coalesce(?, active),
       live = coalesce(?, live),
       updated_at = datetime('now')`,
    [userId, activeVal, liveVal, activeVal, liveVal],
  );
}

// ---------- dashboard read model ----------
// Only orders that actually executed (live fills + simulated DRY_RUN fills) count toward
// money. Rejected/errored orders stay visible in the trade log but never in P&L math.
const EXECUTED = "status in ('placed','dry_run')";

export async function recentTrades(userId: string, n = 30) {
  return d1Query(
    "select strategy, market, side, qty, price, notional, status, realized_pnl, tds, dry_run, ts from trades where user_id = ? order by ts desc limit ?",
    [userId, n],
  );
}
export async function openPositions(userId: string) {
  return d1Query(
    "select strategy, market, qty, avg_price from positions where user_id = ? and qty != 0",
    [userId],
  );
}
// unrealized_pnl shipped in migration 0004 (an add-column, applied by hand with wrangler).
// A D1 created before it can still lack the column - schema.sql is "create table if not
// exists", which never alters an existing table - and then EVERY read or write naming the
// column throws. That's not cosmetic: the supervisor's snapshot insert also names it, so a
// missing column makes each publish fail and no new snapshot is written, which is why book
// equity looks frozen at its last value. Add the column on first miss and retry (mirrors
// withPrefsTable). Idempotent: a concurrent add that already ran is swallowed.
const UNREALIZED_DDL =
  "alter table equity_snapshots add column unrealized_pnl real not null default 0";

async function withUnrealizedCol<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!String(e).includes("no such column: unrealized_pnl")) throw e;
    try {
      await d1Query(UNREALIZED_DDL);
    } catch (e2) {
      if (!String(e2).includes("duplicate column")) throw e2;
    }
    return fn();
  }
}

export async function latestEquity(userId: string) {
  return withUnrealizedCol(() =>
    d1First<{
      equity: number;
      free: number;
      unrealized_pnl: number;
      realized_today: number;
      trades_today: number;
      ts: string;
    }>(
      "select equity, free, unrealized_pnl, realized_today, trades_today, ts from equity_snapshots where user_id = ? order by ts desc limit 1",
      [userId],
    ),
  );
}

// ---------- analytics read model (charts) ----------
export interface EquityPoint {
  ts: string;
  equity: number;
  free: number;
  unrealized_pnl: number;
  realized_today: number;
}
/** Equity snapshots in chronological order for the equity curve, optionally limited to a
 *  time window and downsampled to ~`target` evenly-spaced points that still span the whole
 *  window (so a "1 month" view isn't just its most recent slice, and a sparkline never has
 *  to plot tens of thousands of poll snapshots).
 *
 *  `sinceISO` is a UTC "YYYY-MM-DD HH:MM:SS" lower bound matching the stored ts format, or
 *  null for all time. The stride keeps every ⌈cnt/target⌉-th row; max(1, …) guards the
 *  modulus so a window with fewer than `target` rows returns them all unthinned. */
export async function equitySeries(
  userId: string,
  opts: { sinceISO?: string | null; target?: number } = {},
): Promise<EquityPoint[]> {
  const { sinceISO = null, target = 500 } = opts;
  return withUnrealizedCol(() =>
    d1Query<EquityPoint>(
      `with w as (
         select ts, equity, free, unrealized_pnl, realized_today,
                row_number() over (order by ts) as rn,
                count(*) over () as cnt
         from equity_snapshots
         where user_id = ? and (? is null or ts >= ?)
       )
       select ts, equity, free, unrealized_pnl, realized_today
       from w
       where cnt <= ? or (rn - 1) % max(1, (cnt + ? - 1) / ?) = 0
       order by ts`,
      [userId, sinceISO, sinceISO, target, target, target],
    ),
  );
}

export interface DailyPnl {
  day: string;
  pnl: number;
  trades: number;
}
/** Realized P&L grouped by calendar day (UTC), chronological. Executed orders only. */
export async function dailyPnl(userId: string, days = 30): Promise<DailyPnl[]> {
  const rows = await d1Query<DailyPnl>(
    `select substr(ts,1,10) as day, coalesce(sum(realized_pnl),0) as pnl, count(*) as trades
     from trades where user_id = ? and ${EXECUTED} group by substr(ts,1,10) order by day desc limit ?`,
    [userId, days],
  );
  return rows.reverse();
}

export interface StrategyStat {
  strategy: string;
  market: string;
  trades: number;
  pnl: number;
  wins: number;
  losses: number;
}
/** Per-strategy, per-market aggregates. Grouped by market too, not just template, so
 *  running the same template on two markets doesn't hide which one is losing money.
 *  Wins/losses are counted on closing (sell) legs only - buy legs book their entry fee
 *  as a small negative realized_pnl, which is a cost, not a lost trade. */
export async function strategyBreakdown(
  userId: string,
): Promise<StrategyStat[]> {
  return d1Query<StrategyStat>(
    `select strategy, market, count(*) as trades, coalesce(sum(realized_pnl),0) as pnl,
            coalesce(sum(case when side = 'sell' and realized_pnl > 0 then 1 else 0 end),0) as wins,
            coalesce(sum(case when side = 'sell' and realized_pnl < 0 then 1 else 0 end),0) as losses
     from trades where user_id = ? and ${EXECUTED} group by strategy, market order by pnl desc`,
    [userId],
  );
}

export interface TradeStats {
  total: number;
  wins: number;
  losses: number;
  pnl: number;
  tds: number;
  best: number;
  worst: number;
  volume: number;
  livePnl: number;
  paperPnl: number;
  liveTrades: number;
  paperTrades: number;
}
/** All-time trade aggregates for the dashboard header. */
// ---------- admin (owner-only; every caller re-checks requireAdmin first) ----------
export interface AdminUser {
  id: string;
  email: string;
  name: string | null;
  created_at: number | null;
  tier: string;
  status: string;
  period_end: number | null;
  bot_active: number;
  bot_live: number;
  last_heartbeat: number | null;
  last_error: string | null;
  linked: number;
  exchange: string | null;
  strategy_count: number;
  trades: number;
  email_suppressed: number;
}

export type AdminUserFilter =
  | "all"
  | "errors"
  | "active"
  | "live"
  | "no_keys"
  | "no_strategies"
  | "expiring_7d";

const NOW_S = "cast(strftime('%s','now') as integer)";
const PAYING = `s.status = 'active' and s.tier != 'free' and s.period_end is not null and s.period_end > ${NOW_S}
  and (
    s.cashfree_sub_id is not null
    or exists (
      select 1 from subscription_checkouts sc
      where sc.user_id = s.user_id and sc.status = 'active'
        and coalesce(sc.expected_amount_inr, 1) > 0
    )
  )`;

const EMAIL_SUPPRESSIONS_DDL = `create table if not exists email_suppressions (
  user_id       text primary key references user(id) on delete cascade,
  reason        text,
  suppressed_at text not null default (datetime('now')),
  suppressed_by text
)`;

async function withSuppressionsTable<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!String(e).includes("no such table: email_suppressions")) throw e;
    await d1Query(EMAIL_SUPPRESSIONS_DDL);
    return fn();
  }
}

export async function listUsersAdmin(
  search = "",
  page = 1,
  pageSize = 20,
  filter: AdminUserFilter = "all",
): Promise<{
  rows: AdminUser[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const p = Math.max(1, page);
  const size = Math.min(100, Math.max(5, pageSize));
  const cleanSearch = search.trim().slice(0, 100).toLowerCase();
  const like = `%${escapeLike(cleanSearch)}%`;
  const whereClauses = ["lower(u.email) like ? escape '\\'"];
  const filterParams: (string | number)[] = [like];

  const nowSec = Math.floor(Date.now() / 1000);
  if (filter === "errors") {
    whereClauses.push("b.last_error is not null and b.last_error != ''");
  } else if (filter === "active") {
    whereClauses.push("coalesce(b.active, 0) = 1");
  } else if (filter === "live") {
    whereClauses.push("coalesce(b.active, 0) = 1 and coalesce(b.live, 0) = 1");
  } else if (filter === "no_keys") {
    whereClauses.push("c.user_id is null");
  } else if (filter === "no_strategies") {
    whereClauses.push(
      "(select count(*) from user_strategies us where us.user_id = u.id and us.enabled = 1) = 0",
    );
  } else if (filter === "expiring_7d") {
    whereClauses.push(
      "lower(coalesce(s.tier, 'free')) != 'free' and s.status = 'active' and s.period_end is not null and s.period_end between ? and ?",
    );
    filterParams.push(nowSec, nowSec + 7 * 86_400);
  }

  const whereSql = whereClauses.join(" and ");
  const [countRows, rows] = await withSuppressionsTable(() =>
    d1Batch([
      {
        sql: `select count(*) as n
              from user u
              left join subscriptions s on s.user_id = u.id
              left join bot_state b on b.user_id = u.id
              left join exchange_credentials c on c.user_id = u.id
              where ${whereSql}`,
        params: filterParams,
      },
      {
        sql: `select u.id, u.email, u.name, u.createdAt as created_at,
                coalesce(s.tier,'free') as tier, coalesce(s.status,'-') as status, s.period_end,
                coalesce(b.active,0) as bot_active, coalesce(b.live,0) as bot_live, b.last_heartbeat, b.last_error,
                (case when c.user_id is not null then 1 else 0 end) as linked,
                c.exchange as exchange,
                (select count(*) from user_strategies us where us.user_id = u.id and us.enabled = 1) as strategy_count,
                (select count(*) from trades t where t.user_id = u.id) as trades,
                (case when es.user_id is not null then 1 else 0 end) as email_suppressed
         from user u
         left join subscriptions s on s.user_id = u.id
         left join bot_state b on b.user_id = u.id
         left join exchange_credentials c on c.user_id = u.id
         left join email_suppressions es on es.user_id = u.id
         where ${whereSql}
         order by u.createdAt desc
         limit ? offset ?`,
        params: [...filterParams, size, (p - 1) * size],
      },
    ]),
  );
  const countRow = countRows[0] as { n: number } | undefined;
  return {
    rows: rows as unknown as AdminUser[],
    total: countRow?.n ?? 0,
    page: p,
    pageSize: size,
  };
}

export async function getAdminUserFilterCounts(
  search = "",
): Promise<Record<AdminUserFilter, number>> {
  const cleanSearch = search.trim().slice(0, 100).toLowerCase();
  const like = `%${escapeLike(cleanSearch)}%`;
  const nowSec = Math.floor(Date.now() / 1000);
  const expEnd = nowSec + 7 * 86_400;
  try {
    const row = await d1First<{
      all_cnt: number;
      errors_cnt: number;
      active_cnt: number;
      live_cnt: number;
      no_keys_cnt: number;
      no_strategies_cnt: number;
      expiring_7d_cnt: number;
    }>(
      `select
         count(*) as all_cnt,
         coalesce(sum(case when b.last_error is not null and b.last_error != '' then 1 else 0 end), 0) as errors_cnt,
         coalesce(sum(case when coalesce(b.active, 0) = 1 then 1 else 0 end), 0) as active_cnt,
         coalesce(sum(case when coalesce(b.active, 0) = 1 and coalesce(b.live, 0) = 1 then 1 else 0 end), 0) as live_cnt,
         coalesce(sum(case when c.user_id is null then 1 else 0 end), 0) as no_keys_cnt,
         coalesce(sum(case when (select count(*) from user_strategies us where us.user_id = u.id and us.enabled = 1) = 0 then 1 else 0 end), 0) as no_strategies_cnt,
         coalesce(sum(case when lower(coalesce(s.tier, 'free')) != 'free' and s.status = 'active' and s.period_end is not null and s.period_end between ? and ? then 1 else 0 end), 0) as expiring_7d_cnt
       from user u
       left join subscriptions s on s.user_id = u.id
       left join bot_state b on b.user_id = u.id
       left join exchange_credentials c on c.user_id = u.id
       where lower(u.email) like ? escape '\\'`,
      [nowSec, expEnd, like],
    );
    return {
      all: Number(row?.all_cnt ?? 0),
      errors: Number(row?.errors_cnt ?? 0),
      active: Number(row?.active_cnt ?? 0),
      live: Number(row?.live_cnt ?? 0),
      no_keys: Number(row?.no_keys_cnt ?? 0),
      no_strategies: Number(row?.no_strategies_cnt ?? 0),
      expiring_7d: Number(row?.expiring_7d_cnt ?? 0),
    };
  } catch {
    return {
      all: 0,
      errors: 0,
      active: 0,
      live: 0,
      no_keys: 0,
      no_strategies: 0,
      expiring_7d: 0,
    };
  }
}

export interface AdminStats {
  users: number;
  paying: number;
  activeBots: number;
  liveBots: number;
  trades: number;
  byTier: Record<string, number>;
}
export async function adminStats(): Promise<AdminStats> {
  const [totRows, payRows, botRows, tradeRows, tiers] = await withCheckoutsTable(
    () =>
      d1Batch([
        { sql: "select count(*) as n from user" },
        { sql: `select count(*) as n from subscriptions s where ${PAYING}` },
        {
          sql: "select coalesce(sum(active),0) as active, coalesce(sum(case when active=1 and live=1 then 1 else 0 end),0) as live from bot_state",
        },
        { sql: "select count(*) as n from trades" },
        {
          sql: `select s.tier as tier, count(*) as n from subscriptions s where ${PAYING} group by s.tier`,
        },
      ]),
  );
  const tot = totRows[0] as { n: number } | undefined;
  const pay = payRows[0] as { n: number } | undefined;
  const bots = botRows[0] as { active: number; live: number } | undefined;
  const trades = tradeRows[0] as { n: number } | undefined;
  const byTier: Record<string, number> = {};
  for (const t of tiers as unknown as { tier: string; n: number }[])
    byTier[t.tier] = t.n;
  return {
    users: tot?.n ?? 0,
    paying: pay?.n ?? 0,
    activeBots: bots?.active ?? 0,
    liveBots: bots?.live ?? 0,
    trades: trades?.n ?? 0,
    byTier,
  };
}

/** Manually grant/downgrade a plan. Paid tiers get a comp window (default 30 days); 'free' clears it.
 *  Clears cashfree_sub_id when overriding so webhooks from an old mandate can't silently
 *  override or renew an admin-comped tier (callers cancel any Cashfree mandate first). */
export async function adminSetTier(
  userId: string,
  tier: string,
  durationDays = 30,
) {
  const free = tier === "free";
  const safeDays = Math.max(1, Math.min(3650, Math.trunc(durationDays || 30)));
  const periodEnd = free
    ? null
    : Math.floor(Date.now() / 1000) + safeDays * 24 * 3600;
  await d1Query(
    `insert into subscriptions(user_id, tier, status, cashfree_sub_id, period_end, updated_at)
     values (?,?, 'active', null, ?, datetime('now'))
     on conflict(user_id) do update set tier=excluded.tier, status='active',
       cashfree_sub_id=null, period_end=excluded.period_end, updated_at=datetime('now')`,
    [userId, tier, periodEnd],
  );
}

/** Owner kill-switch: force a user's bot off (supervisor stops it within one poll). */
export async function adminDisableBot(userId: string) {
  await d1Query(
    `insert into bot_state(user_id, active, live) values (?,0,0)
     on conflict(user_id) do update set active=0, live=0, updated_at=datetime('now')`,
    [userId],
  );
}

// ---------- supervisor control (owner-only) ----------
// The supervisor is a single long-running Python process whose only channel to this app is
// the shared D1 database. The admin console writes the desired regime here; the supervisor
// reads it each poll and writes back its observed status (see worker/supervisor.py).
export interface SupervisorStatus {
  desired_state: string; // running | paused (what the console asked for)
  restart_seq: number;
  state: string | null; // running | paused (what the supervisor reported)
  engines: number | null; // engines it's currently running
  last_heartbeat: number | null; // unix seconds
  last_error: string | null;
}

// supervisor_control shipped after the original schema (migration 0005) and schema.sql is
// applied by hand, so a deployed D1 may lack the table. Create it on first miss and retry -
// byte-identical to schema.sql / worker/store.py, idempotent (mirrors withPrefsTable).
const SUPERVISOR_DDL = `create table if not exists supervisor_control (
  id                  text primary key default 'singleton',
  desired_state       text not null default 'running',
  restart_seq         integer not null default 0,
  state               text,
  engines             integer,
  applied_restart_seq integer not null default 0,
  last_heartbeat      integer,
  last_error          text,
  updated_at          text not null default (datetime('now'))
)`;

async function withSupervisorTable<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!String(e).includes("no such table: supervisor_control")) throw e;
    await d1Query(SUPERVISOR_DDL);
    return fn();
  }
}

/** Current supervisor control + observed status. Defaults (running, never-seen) when no
 *  row exists yet - the supervisor writes the first status on its next poll. */
export async function getSupervisorStatus(): Promise<SupervisorStatus> {
  const row = await withSupervisorTable(() =>
    d1First<SupervisorStatus>(
      `select desired_state, restart_seq, state, engines, last_heartbeat, last_error
       from supervisor_control where id = 'singleton'`,
    ),
  );
  return (
    row ?? {
      desired_state: "running",
      restart_seq: 0,
      state: null,
      engines: null,
      last_heartbeat: null,
      last_error: null,
    }
  );
}

/** Set the supervisor's desired regime. 'paused' stops all user engines (the supervisor
 *  keeps polling so it can be resumed); 'running' resumes normal reconciliation. Takes
 *  effect on the supervisor's next poll. */
export async function setSupervisorDesiredState(state: "running" | "paused") {
  await withSupervisorTable(() =>
    d1Query(
      `insert into supervisor_control(id, desired_state) values ('singleton', ?)
       on conflict(id) do update set desired_state=excluded.desired_state,
         updated_at=datetime('now')`,
      [state],
    ),
  );
}

/** Ask the supervisor to recycle every engine on its next poll (bumps restart_seq and
 *  ensures it isn't left paused). */
export async function requestSupervisorRestart() {
  await withSupervisorTable(() =>
    d1Query(
      `insert into supervisor_control(id, desired_state, restart_seq)
         values ('singleton', 'running', 1)
       on conflict(id) do update set restart_seq = supervisor_control.restart_seq + 1,
         desired_state='running', updated_at=datetime('now')`,
    ),
  );
}

/** All-time aggregates over executed orders. Wins/losses count sell legs only (see
 *  strategyBreakdown); live and paper P&L are kept apart so real money is never
 *  averaged with DRY_RUN simulations in a headline number. */
export async function tradeStats(userId: string): Promise<TradeStats> {
  const row = await d1First<TradeStats>(
    `select count(*) as total,
            coalesce(sum(case when side = 'sell' and realized_pnl > 0 then 1 else 0 end),0) as wins,
            coalesce(sum(case when side = 'sell' and realized_pnl < 0 then 1 else 0 end),0) as losses,
            coalesce(sum(realized_pnl),0) as pnl,
            coalesce(sum(tds),0) as tds,
            coalesce(max(realized_pnl),0) as best,
            coalesce(min(realized_pnl),0) as worst,
            coalesce(sum(notional),0) as volume,
            coalesce(sum(case when dry_run = 0 then realized_pnl else 0 end),0) as livePnl,
            coalesce(sum(case when dry_run = 1 then realized_pnl else 0 end),0) as paperPnl,
            coalesce(sum(case when dry_run = 0 then 1 else 0 end),0) as liveTrades,
            coalesce(sum(case when dry_run = 1 then 1 else 0 end),0) as paperTrades
     from trades where user_id = ? and ${EXECUTED}`,
    [userId],
  );
  return (
    row ?? {
      total: 0,
      wins: 0,
      losses: 0,
      pnl: 0,
      tds: 0,
      best: 0,
      worst: 0,
      volume: 0,
      livePnl: 0,
      paperPnl: 0,
      liveTrades: 0,
      paperTrades: 0,
    }
  );
}

// ---------- tax read model (India VDA) ----------
export interface TaxBucket {
  sells: number;
  consideration: number;
  gains: number;
  losses: number;
  tds: number;
}
export interface TaxSummary extends TaxBucket {
  usdt?: TaxBucket;
}
const IST_OFFSET_MS = 5.5 * 3600 * 1000;

/** Indian financial-year window [Apr 1 00:00 IST, Mar 31 23:59:59 IST] expressed in UTC
 *  "YYYY-MM-DD HH:MM:SS" bounds (matching trades.ts) + label. */
export function financialYearBounds(y: number): {
  startISO: string;
  endISO: string;
  label: string;
  startYear: number;
  endYear: number;
} {
  // Apr 1 00:00:00 IST == Mar 31 18:30:00 UTC of the same year.
  return {
    startISO: `${y}-03-31 18:30:00`,
    endISO: `${y + 1}-03-31 18:30:00`,
    label: `FY ${y}-${String((y + 1) % 100).padStart(2, "0")}`,
    startYear: y,
    endYear: y + 1,
  };
}

export function financialYear(now = new Date()): {
  startISO: string;
  endISO: string;
  label: string;
  startYear: number;
  endYear: number;
} {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const y =
    ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return financialYearBounds(y);
}

export interface DashboardInitial {
  prefs: UserPrefs;
  bot: BotState;
  equity: {
    equity: number;
    free: number;
    unrealized_pnl: number;
    realized_today: number;
    trades_today: number;
    ts: string;
  } | null;
  positions: Record<string, unknown>[];
  trades: Record<string, unknown>[];
  breakdown: StrategyStat[];
  stats: TradeStats;
  strategies: StrategyRow[];
  creds: { linked: boolean; label?: string; exchange: Exchange };
  tax: TaxSummary;
}

const EMPTY_STATS: TradeStats = {
  total: 0,
  wins: 0,
  losses: 0,
  pnl: 0,
  tds: 0,
  best: 0,
  worst: 0,
  volume: 0,
  livePnl: 0,
  paperPnl: 0,
  liveTrades: 0,
  paperTrades: 0,
};

/** Fetch all non-window dashboard queries in 1 D1 batch round trip. */
export async function getDashboardInitial(
  userId: string,
  fy: { startISO: string; endISO: string },
): Promise<DashboardInitial> {
  try {
    const [
      prefsRows,
      botRows,
      equityRows,
      positions,
      trades,
      breakdown,
      statRows,
      strategies,
      credRows,
      taxRows,
    ] = await d1Batch([
      {
        sql: "select email_enabled, telegram_enabled, telegram_chat_id, currency, stat_window, allow_shorting, btc_filter_enabled from notification_prefs where user_id = ?",
        params: [userId],
      },
      {
        sql: "select active, live, last_heartbeat, last_error from bot_state where user_id = ?",
        params: [userId],
      },
      {
        sql: "select equity, free, unrealized_pnl, realized_today, trades_today, ts from equity_snapshots where user_id = ? order by ts desc limit 1",
        params: [userId],
      },
      {
        sql: "select strategy, market, qty, avg_price from positions where user_id = ? and qty != 0",
        params: [userId],
      },
      {
        sql: "select strategy, market, side, qty, price, notional, status, realized_pnl, tds, dry_run, ts from trades where user_id = ? order by ts desc limit ?",
        params: [userId, 500],
      },
      {
        sql: `select strategy, market, count(*) as trades, coalesce(sum(realized_pnl),0) as pnl,
                coalesce(sum(case when side = 'sell' and realized_pnl > 0 then 1 else 0 end),0) as wins,
                coalesce(sum(case when side = 'sell' and realized_pnl < 0 then 1 else 0 end),0) as losses
         from trades where user_id = ? and ${EXECUTED} group by strategy, market order by pnl desc`,
        params: [userId],
      },
      {
        sql: `select count(*) as total,
                coalesce(sum(case when side = 'sell' and realized_pnl > 0 then 1 else 0 end),0) as wins,
                coalesce(sum(case when side = 'sell' and realized_pnl < 0 then 1 else 0 end),0) as losses,
                coalesce(sum(realized_pnl),0) as pnl,
                coalesce(sum(tds),0) as tds,
                coalesce(max(realized_pnl),0) as best,
                coalesce(min(realized_pnl),0) as worst,
                coalesce(sum(notional),0) as volume,
                coalesce(sum(case when dry_run = 0 then realized_pnl else 0 end),0) as livePnl,
                coalesce(sum(case when dry_run = 1 then realized_pnl else 0 end),0) as paperPnl,
                coalesce(sum(case when dry_run = 0 then 1 else 0 end),0) as liveTrades,
                coalesce(sum(case when dry_run = 1 then 1 else 0 end),0) as paperTrades
         from trades where user_id = ? and ${EXECUTED}`,
        params: [userId],
      },
      {
        sql: "select id, template, market, params, enabled, position, weight from user_strategies where user_id = ? order by position",
        params: [userId],
      },
      {
        sql: "select key_label, exchange from exchange_credentials where user_id = ?",
        params: [userId],
      },
      {
        sql: `select case when market like '%\\_USDT' escape '\\' then 'USDT' else 'INR' end as quote,
                count(*) as sells,
                coalesce(sum(notional),0) as consideration,
                coalesce(sum(case when realized_pnl > 0 then realized_pnl else 0 end),0) as gains,
                coalesce(sum(case when realized_pnl < 0 then realized_pnl else 0 end),0) as losses,
                coalesce(sum(tds),0) as tds
         from trades
         where user_id = ? and dry_run = 0 and status = 'placed' and side = 'sell'
           and ts >= ? and ts < ?
         group by quote`,
        params: [userId, fy.startISO, fy.endISO],
      },
    ]);

    const pRow = prefsRows[0] as Record<string, unknown> | undefined;
    const prefs: UserPrefs = pRow
      ? {
          emailEnabled: !!pRow.email_enabled,
          telegramEnabled: !!pRow.telegram_enabled,
          telegramChatId: (pRow.telegram_chat_id as string | null) ?? null,
          currency: (pRow.currency as string | null) ?? "INR",
          statWindow: (pRow.stat_window as string | null) ?? "1d",
          allowShorting: !!pRow.allow_shorting,
          btcFilterEnabled:
            pRow.btc_filter_enabled == null ? true : !!pRow.btc_filter_enabled,
        }
      : {
          emailEnabled: true,
          telegramEnabled: false,
          telegramChatId: null,
          currency: "INR",
          statWindow: "1d",
          allowShorting: false,
          btcFilterEnabled: true,
        };
    const credRow = credRows[0] as
      | { key_label: string; exchange: string }
      | undefined;
    const emptyTax: TaxBucket = {
      sells: 0,
      consideration: 0,
      gains: 0,
      losses: 0,
      tds: 0,
    };
    const tRows = taxRows as unknown as (TaxBucket & { quote: string })[];
    const inrTax = tRows.find((r) => r.quote === "INR") ?? emptyTax;
    const usdtTax = tRows.find((r) => r.quote === "USDT");

    return {
      prefs,
      bot: (botRows[0] as unknown as BotState | undefined) ?? {
        active: 0,
        live: 0,
        last_heartbeat: null,
        last_error: null,
      },
      equity:
        (equityRows[0] as unknown as DashboardInitial["equity"]) ?? null,
      positions,
      trades,
      breakdown: breakdown as unknown as StrategyStat[],
      stats: (statRows[0] as unknown as TradeStats | undefined) ?? EMPTY_STATS,
      strategies: strategies as unknown as StrategyRow[],
      creds: credRow
        ? {
            linked: true,
            label: credRow.key_label,
            exchange: exchangeOf(credRow.exchange),
          }
        : { linked: false, exchange: DEFAULT_EXCHANGE },
      tax:
        usdtTax && usdtTax.sells > 0
          ? { ...inrTax, usdt: usdtTax }
          : { ...inrTax },
    };
  } catch (e) {
    const msg = String(e);
    if (!msg.includes("no such column") && !msg.includes("no such table")) {
      throw e;
    }
    const [
      prefs,
      bot,
      equity,
      positions,
      trades,
      breakdown,
      stats,
      strategies,
      creds,
      tax,
    ] = await Promise.all([
      getUserPrefs(userId),
      getBotState(userId),
      latestEquity(userId),
      openPositions(userId),
      recentTrades(userId, 500),
      strategyBreakdown(userId),
      tradeStats(userId),
      listStrategies(userId),
      credentialsLinked(userId),
      taxSummary(userId, fy.startISO, fy.endISO),
    ]);
    return {
      prefs,
      bot,
      equity,
      positions,
      trades,
      breakdown,
      stats,
      strategies,
      creds,
      tax,
    };
  }
}

/** Fetch both windowed chart series in 1 D1 batch round trip. */
export async function getDashboardSeries(
  userId: string,
  sinceISO: string | null,
  days: number,
  target = 500,
): Promise<{ series: EquityPoint[]; daily: DailyPnl[] }> {
  try {
    const [seriesRows, dailyRows] = await d1Batch([
      {
        sql: `with w as (
                select ts, equity, free, unrealized_pnl, realized_today,
                       row_number() over (order by ts) as rn,
                       count(*) over () as cnt
                from equity_snapshots
                where user_id = ? and (? is null or ts >= ?)
              )
              select ts, equity, free, unrealized_pnl, realized_today
              from w
              where cnt <= ? or (rn - 1) % max(1, (cnt + ? - 1) / ?) = 0
              order by ts`,
        params: [userId, sinceISO, sinceISO, target, target, target],
      },
      {
        sql: `select substr(ts,1,10) as day, coalesce(sum(realized_pnl),0) as pnl, count(*) as trades
              from trades where user_id = ? and ${EXECUTED} group by substr(ts,1,10) order by day desc limit ?`,
        params: [userId, days],
      },
    ]);
    return {
      series: seriesRows as unknown as EquityPoint[],
      daily: (dailyRows as unknown as DailyPnl[]).reverse(),
    };
  } catch (e) {
    if (!String(e).includes("no such column: unrealized_pnl")) throw e;
    const [series, daily] = await Promise.all([
      equitySeries(userId, { sinceISO, target }),
      dailyPnl(userId, days),
    ]);
    return { series, daily };
  }
}

/** LIVE sell legs inside a financial year - the trades that are actual tax events.
 *  Gains and losses are summed separately because section 115BBH does not allow
 *  offsetting VDA losses against VDA gains. INR and USDT quote legs are aggregated
 *  separately so currencies are never mixed. Indicative only, not tax advice. */
export async function taxSummary(
  userId: string,
  startISO: string,
  endISO: string,
): Promise<TaxSummary> {
  const rows = await d1Query<TaxBucket & { quote: string }>(
    `select case when market like '%\\_USDT' escape '\\' then 'USDT' else 'INR' end as quote,
            count(*) as sells,
            coalesce(sum(notional),0) as consideration,
            coalesce(sum(case when realized_pnl > 0 then realized_pnl else 0 end),0) as gains,
            coalesce(sum(case when realized_pnl < 0 then realized_pnl else 0 end),0) as losses,
            coalesce(sum(tds),0) as tds
     from trades
     where user_id = ? and dry_run = 0 and status = 'placed' and side = 'sell'
       and ts >= ? and ts < ?
     group by quote`,
    [userId, startISO, endISO],
  );
  const empty: TaxBucket = {
    sells: 0,
    consideration: 0,
    gains: 0,
    losses: 0,
    tds: 0,
  };
  const inr = rows.find((r) => r.quote === "INR") ?? empty;
  const usdt = rows.find((r) => r.quote === "USDT");
  return usdt && usdt.sells > 0 ? { ...inr, usdt } : { ...inr };
}

export interface TaxReportRow {
  ts: string;
  strategy: string;
  market: string;
  qty: number;
  price: number;
  notional: number;
  realized_pnl: number;
  tds: number;
}
/** Every LIVE sell leg in the FY, oldest first, for the downloadable tax CSV. */
export async function taxReportRows(
  userId: string,
  startISO: string,
  endISO: string,
): Promise<TaxReportRow[]> {
  return d1Query<TaxReportRow>(
    `select ts, strategy, market, qty, price, notional, realized_pnl, tds
     from trades
     where user_id = ? and dry_run = 0 and status = 'placed' and side = 'sell'
       and ts >= ? and ts < ?
     order by ts asc`,
    [userId, startISO, endISO],
  );
}

// ---------- admin email service ----------
const EMAIL_SETTINGS_DDL = `create table if not exists email_settings (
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
)`;

const ADMIN_EMAIL_LOGS_DDL = `create table if not exists admin_email_logs (
  id              text primary key,
  kind            text not null,
  subject         text not null,
  recipient_count integer not null,
  delivered_count integer not null,
  failed_count    integer not null default 0,
  provider        text not null,
  sent_by         text not null,
  created_at      text not null default (datetime('now'))
)`;

async function withEmailSettingsTable<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!String(e).includes("no such table: email_settings")) throw e;
    await d1Query(EMAIL_SETTINGS_DDL);
    return fn();
  }
}

async function withAdminEmailLogsTable<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!String(e).includes("no such table: admin_email_logs")) throw e;
    await d1Query(ADMIN_EMAIL_LOGS_DDL);
    return fn();
  }
}

export interface EmailSettingsRow {
  provider: string;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_user: string | null;
  smtp_pass_enc: string | null;
  smtp_from: string | null;
  smtp_from_name: string | null;
  resend_api_key_enc: string | null;
  webhook_url_enc: string | null;
  updated_at: string | null;
  updated_by: string | null;
}

export async function getEmailSettingsRow(): Promise<EmailSettingsRow | null> {
  return withEmailSettingsTable(() =>
    d1First<EmailSettingsRow>(
      `select provider, smtp_host, smtp_port, smtp_user, smtp_pass_enc,
              smtp_from, smtp_from_name, resend_api_key_enc, webhook_url_enc,
              updated_at, updated_by
       from email_settings where id = 'singleton'`,
    ),
  );
}

export async function saveEmailSettingsRow(args: {
  provider: string;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpUser: string | null;
  smtpPassEnc: string | null;
  smtpFrom: string | null;
  smtpFromName: string | null;
  resendApiKeyEnc: string | null;
  webhookUrlEnc: string | null;
  updatedBy: string;
}): Promise<void> {
  await withEmailSettingsTable(() =>
    d1Query(
      `insert into email_settings(
         id, provider, smtp_host, smtp_port, smtp_user, smtp_pass_enc,
         smtp_from, smtp_from_name, resend_api_key_enc, webhook_url_enc,
         updated_at, updated_by
       ) values ('singleton', ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
       on conflict(id) do update set
         provider=excluded.provider,
         smtp_host=excluded.smtp_host,
         smtp_port=excluded.smtp_port,
         smtp_user=excluded.smtp_user,
         smtp_pass_enc=excluded.smtp_pass_enc,
         smtp_from=excluded.smtp_from,
         smtp_from_name=excluded.smtp_from_name,
         resend_api_key_enc=excluded.resend_api_key_enc,
         webhook_url_enc=excluded.webhook_url_enc,
         updated_at=datetime('now'),
         updated_by=excluded.updated_by`,
      [
        args.provider,
        args.smtpHost,
        args.smtpPort,
        args.smtpUser,
        args.smtpPassEnc,
        args.smtpFrom,
        args.smtpFromName,
        args.resendApiKeyEnc,
        args.webhookUrlEnc,
        args.updatedBy,
      ],
    ),
  );
}

export async function resetEmailSettingsRow(): Promise<void> {
  await withEmailSettingsTable(() =>
    d1Query("delete from email_settings where id = 'singleton'"),
  );
}

export async function setUserEmailSuppression(
  userId: string,
  suppressed: boolean,
  reason: string | null,
  adminEmail: string,
): Promise<void> {
  await withSuppressionsTable(async () => {
    if (suppressed) {
      await d1Query(
        `insert into email_suppressions(user_id, reason, suppressed_at, suppressed_by)
         values (?, ?, datetime('now'), ?)
         on conflict(user_id) do update set
           reason=excluded.reason,
           suppressed_at=datetime('now'),
           suppressed_by=excluded.suppressed_by`,
        [userId, reason, adminEmail],
      );
    } else {
      await d1Query("delete from email_suppressions where user_id = ?", [
        userId,
      ]);
    }
  });
}

export interface AdminEmailLogRow {
  id: string;
  kind: string;
  subject: string;
  recipient_count: number;
  delivered_count: number;
  failed_count: number;
  provider: string;
  sent_by: string;
  created_at: string;
}

export async function logAdminEmailSend(args: {
  kind: string;
  subject: string;
  recipientCount: number;
  deliveredCount: number;
  failedCount: number;
  provider: string;
  sentBy: string;
}): Promise<void> {
  await withAdminEmailLogsTable(() =>
    d1Query(
      `insert into admin_email_logs(
         id, kind, subject, recipient_count, delivered_count, failed_count, provider, sent_by
       ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        args.kind,
        args.subject.slice(0, 160),
        args.recipientCount,
        args.deliveredCount,
        args.failedCount,
        args.provider,
        args.sentBy,
      ],
    ),
  );
}

export async function listAdminEmailLogs(
  limit = 15,
): Promise<AdminEmailLogRow[]> {
  return withAdminEmailLogsTable(() =>
    d1Query<AdminEmailLogRow>(
      `select id, kind, subject, recipient_count, delivered_count, failed_count, provider, sent_by, created_at
       from admin_email_logs
       order by created_at desc
       limit ?`,
      [Math.min(50, Math.max(1, limit))],
    ),
  );
}

export interface AdminEmailRecipient {
  id: string;
  email: string;
  name: string | null;
  email_verified: number;
  linked: number;
  exchange: string | null;
  bot_active: number;
  bot_live: number;
  tier: string;
  email_suppressed: number;
}

export async function queryAdminEmailRecipients(
  filter: AdminEmailFilter,
  limit = 500,
): Promise<{ total: number; recipients: AdminEmailRecipient[] }> {
  const conds: string[] = [];
  const params: unknown[] = [];

  if (filter.segment === "suppressed") {
    conds.push("es.user_id is not null");
  } else {
    conds.push("es.user_id is null");
    if (filter.segment === "verified") {
      conds.push("coalesce(u.emailVerified, 0) = 1");
    } else if (filter.segment === "linked") {
      conds.push("c.user_id is not null");
    } else if (filter.segment === "no_keys") {
      conds.push("c.user_id is null");
    } else if (filter.segment === "bot_active") {
      conds.push("coalesce(b.active, 0) = 1");
    } else if (filter.segment === "bot_live") {
      conds.push("coalesce(b.active, 0) = 1 and coalesce(b.live, 0) = 1");
    } else if (filter.segment === "bot_practice") {
      conds.push("coalesce(b.active, 0) = 1 and coalesce(b.live, 0) = 0");
    } else if (filter.segment === "linked_bot_off") {
      conds.push("c.user_id is not null and coalesce(b.active, 0) = 0");
    }
  }

  if (filter.exchange === "coindcx" || filter.exchange === "binance") {
    conds.push("coalesce(c.exchange, '') = ?");
    params.push(filter.exchange);
  }

  if (filter.tier === "free") {
    conds.push("lower(coalesce(s.tier, 'free')) = 'free'");
  } else if (filter.tier === "pro") {
    conds.push("lower(coalesce(s.tier, 'free')) != 'free'");
  } else if (filter.tier) {
    conds.push("coalesce(s.tier, 'free') = ?");
    params.push(filter.tier);
  }

  const cleanQ = (filter.q ?? "").trim().slice(0, 100).toLowerCase();
  if (cleanQ) {
    const like = `%${escapeLike(cleanQ)}%`;
    conds.push(
      "(lower(u.email) like ? escape '\\' or lower(coalesce(u.name, '')) like ? escape '\\')",
    );
    params.push(like, like);
  }

  const where = conds.length ? `where ${conds.join(" and ")}` : "";
  const sql = `select u.id, u.email, u.name,
                      coalesce(u.emailVerified, 0) as email_verified,
                      (case when c.user_id is not null then 1 else 0 end) as linked,
                      c.exchange,
                      coalesce(b.active, 0) as bot_active,
                      coalesce(b.live, 0) as bot_live,
                      coalesce(s.tier, 'free') as tier,
                      (case when es.user_id is not null then 1 else 0 end) as email_suppressed
               from user u
               left join exchange_credentials c on c.user_id = u.id
               left join bot_state b on b.user_id = u.id
               left join subscriptions s on s.user_id = u.id
               left join email_suppressions es on es.user_id = u.id
               ${where}
               order by u.createdAt desc
               limit 1000`;

  const rows = await withExchangeColumn(() =>
    withSuppressionsTable(() => d1Query<AdminEmailRecipient>(sql, params)),
  );
  const excluded = new Set((filter.excludedUserIds ?? []).slice(0, 500));
  const filtered = rows.filter((r) => !excluded.has(r.id));
  return {
    total: filtered.length,
    recipients: filtered.slice(0, Math.min(500, Math.max(1, limit))),
  };
}

// ---------- founding pro rollout (owner-only) ----------
export async function getFoundingProSummary(periodEndUnix: number): Promise<{
  totalUsers: number;
  proUsers: number;
  eligibleToGrant: number;
}> {
  const [tot, pro, elig] = await Promise.all([
    d1First<{ n: number }>("select count(*) as n from user"),
    d1First<{ n: number }>(
      `select count(*) as n from subscriptions
       where lower(tier) != 'free' and status = 'active'
         and period_end is not null and period_end > ${NOW_S}`,
    ),
    d1First<{ n: number }>(
      `select count(*) as n from user u
       left join subscriptions s on s.user_id = u.id
       where s.cashfree_sub_id is null
         and (s.user_id is null or lower(s.tier) = 'free' or s.period_end is null or s.period_end < ?)`,
      [periodEndUnix],
    ),
  ]);
  return {
    totalUsers: tot?.n ?? 0,
    proUsers: pro?.n ?? 0,
    eligibleToGrant: elig?.n ?? 0,
  };
}

export async function grantFoundingProToExistingUsers(
  periodEndUnix: number,
): Promise<{ granted: number; totalUsers: number }> {
  const before = await getFoundingProSummary(periodEndUnix);
  if (before.eligibleToGrant > 0) {
    await d1Query(
      `insert into subscriptions(user_id, tier, status, cashfree_sub_id, period_end, updated_at)
       select u.id, 'pro', 'active', null, ?, datetime('now')
       from user u
       left join subscriptions s on s.user_id = u.id
       where s.cashfree_sub_id is null
         and (s.user_id is null or lower(s.tier) = 'free' or s.period_end is null or s.period_end < ?)
       on conflict(user_id) do update set
         tier='pro',
         status='active',
         period_end=excluded.period_end,
         updated_at=datetime('now')`,
      [periodEndUnix, periodEndUnix],
    );
  }
  return {
    granted: before.eligibleToGrant,
    totalUsers: before.totalUsers,
  };
}

// ---------- weekly Sunday developer digest ----------
const USER_CREATED_SEC =
  "(case when typeof(createdAt) = 'text' then cast(strftime('%s', createdAt) as integer) when createdAt > 10000000000 then cast(createdAt / 1000 as integer) else cast(createdAt as integer) end)";

export async function getWeeklyFounderDigest(
  nowMs = Date.now(),
): Promise<WeeklyDigestPayload> {
  const cutoff7dMs = nowMs - 7 * 86_400_000;
  const cutoff14dMs = nowMs - 14 * 86_400_000;
  const cutoff7dSec = Math.floor(cutoff7dMs / 1000);
  const cutoff14dSec = Math.floor(cutoff14dMs / 1000);
  const cutoff7dSql = new Date(cutoff7dMs)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  const cutoff7dDate = new Date(cutoff7dMs).toISOString().slice(0, 10);
  const endDate = new Date(nowMs).toISOString().slice(0, 10);

  const [
    userCounts,
    payingCounts,
    activeProRow,
    linkedRow,
    botRow,
    tradeRow,
    topTpls,
    signups,
  ] = await Promise.all([
    d1First<{ total: number; new7d: number; prev7d: number }>(
      `select
         count(*) as total,
         coalesce(sum(case when ${USER_CREATED_SEC} >= ? then 1 else 0 end), 0) as new7d,
         coalesce(sum(case when ${USER_CREATED_SEC} >= ? and ${USER_CREATED_SEC} < ? then 1 else 0 end), 0) as prev7d
       from user`,
      [cutoff7dSec, cutoff14dSec, cutoff7dSec],
    ),
    d1First<{ totalPaying: number; newPaying7d: number }>(
      `select
         count(*) as totalPaying,
         coalesce(sum(case when s.updated_at >= ? then 1 else 0 end), 0) as newPaying7d
       from subscriptions s
       where ${PAYING}`,
      [cutoff7dSql],
    ).catch(() => ({ totalPaying: 0, newPaying7d: 0 })),
    d1First<{ n: number }>(
      `select count(*) as n from subscriptions
       where lower(tier) != 'free' and status = 'active'
         and period_end is not null and period_end > ${NOW_S}`,
    ),
    d1First<{ n: number }>("select count(*) as n from exchange_credentials"),
    d1First<{ active: number; live: number; practice: number }>(
      `select
         coalesce(sum(case when active = 1 then 1 else 0 end), 0) as active,
         coalesce(sum(case when active = 1 and live = 1 then 1 else 0 end), 0) as live,
         coalesce(sum(case when active = 1 and live = 0 then 1 else 0 end), 0) as practice
       from bot_state`,
    ),
    d1First<{
      total: number;
      live: number;
      paper: number;
      traders: number;
    }>(
      `select
         count(*) as total,
         coalesce(sum(case when dry_run = 0 then 1 else 0 end), 0) as live,
         coalesce(sum(case when dry_run = 1 then 1 else 0 end), 0) as paper,
         count(distinct user_id) as traders
       from trades
       where ${EXECUTED} and ts >= ?`,
      [cutoff7dDate],
    ),
    d1Query<{ template: string; n: number }>(
      `select template, count(*) as n
       from user_strategies
       where enabled = 1
       group by template
       order by n desc
       limit 3`,
    ),
    d1Query<{ email: string; name: string | null; created_sec: number | null }>(
      `select email, name, ${USER_CREATED_SEC} as created_sec
       from user
       order by created_sec desc
       limit 5`,
    ),
  ]);

  return {
    windowLabel: `${cutoff7dDate} to ${endDate}`,
    totalUsers: userCounts?.total ?? 0,
    newUsers7d: userCounts?.new7d ?? 0,
    prevUsers7d: userCounts?.prev7d ?? 0,
    totalPaying: payingCounts?.totalPaying ?? 0,
    newPaying7d: payingCounts?.newPaying7d ?? 0,
    totalActivePro: activeProRow?.n ?? 0,
    totalLinked: linkedRow?.n ?? 0,
    activeBots: botRow?.active ?? 0,
    liveBots: botRow?.live ?? 0,
    practiceBots: botRow?.practice ?? 0,
    trades7d: tradeRow?.total ?? 0,
    liveTrades7d: tradeRow?.live ?? 0,
    paperTrades7d: tradeRow?.paper ?? 0,
    activeTraders7d: tradeRow?.traders ?? 0,
    topTemplates: topTpls.map((t) => ({ template: t.template, count: t.n })),
    recentSignups: signups.map((u) => ({
      email: u.email,
      name: u.name,
      joinedIso: u.created_sec
        ? new Date(u.created_sec * 1000).toISOString().slice(0, 10)
        : "unknown",
    })),
  };
}

// ---------- Market candle cache read helper ----------
export interface CachedCandlePoint {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export async function getCachedMarketCandles(): Promise<
  Record<string, CachedCandlePoint[]>
> {
  try {
    const rows = await d1Query<{ pair: string; bars_json: string }>(
      "select pair, bars_json from market_candles where interval = '1d' order by updated_at desc",
    );
    const out: Record<string, CachedCandlePoint[]> = {};
    for (const row of rows) {
      if (out[row.pair]) continue;
      try {
        const arr = JSON.parse(row.bars_json);
        if (!Array.isArray(arr)) continue;
        const pts: CachedCandlePoint[] = [];
        for (const item of arr) {
          if (Array.isArray(item) && item.length >= 6) {
            pts.push({
              t: Number(item[0]),
              o: Number(item[1]),
              h: Number(item[2]),
              l: Number(item[3]),
              c: Number(item[4]),
              v: Number(item[5]),
            });
          } else if (item && typeof item === "object" && "t" in item) {
            pts.push({
              t: Number(item.t),
              o: Number(item.o),
              h: Number(item.h),
              l: Number(item.l),
              c: Number(item.c),
              v: Number(item.v),
            });
          }
        }
        if (pts.length > 0) out[row.pair] = pts;
      } catch {
        // ignore malformed cache entry
      }
    }
    return out;
  } catch {
    return {};
  }
}

// ---------- Admin Activation Funnel, User Drill-down, Billing & Telemetry ----------
export interface AdminActivationFunnel {
  signedUp: number;
  verified: number;
  keysLinked: number;
  strategyAdded: number;
  botActive: number;
  botLive: number;
  paying: number;
  activeZeroStrategy: number;
  botsWithErrors: number;
  staleHeartbeats: number;
}

export async function getAdminActivationFunnel(): Promise<AdminActivationFunnel> {
  const nowSec = Math.floor(Date.now() / 1000);
  const staleCutoff = nowSec - 600;
  try {
    const [
      userCounts,
      keysCount,
      stratCount,
      botCounts,
      payCount,
      zeroStratBots,
      errBots,
      staleBots,
    ] = await withCheckoutsTable(() =>
      d1Batch([
        {
          sql: `select count(*) as total,
                  coalesce(sum(case when emailVerified = 1 then 1 else 0 end), 0) as verified
                from user`,
        },
        { sql: "select count(*) as n from exchange_credentials" },
        {
          sql: "select count(distinct user_id) as n from user_strategies where enabled = 1",
        },
        {
          sql: `select coalesce(sum(case when active = 1 then 1 else 0 end), 0) as active,
                  coalesce(sum(case when active = 1 and live = 1 then 1 else 0 end), 0) as live
                from bot_state`,
        },
        { sql: `select count(*) as n from subscriptions s where ${PAYING}` },
        {
          sql: `select count(*) as n from bot_state b
                where b.active = 1
                  and not exists (select 1 from user_strategies us where us.user_id = b.user_id and us.enabled = 1)`,
        },
        {
          sql: "select count(*) as n from bot_state where last_error is not null and last_error != ''",
        },
        {
          sql: "select count(*) as n from bot_state where active = 1 and (last_heartbeat is null or last_heartbeat < ?)",
          params: [staleCutoff],
        },
      ]),
    );
    const uc = userCounts[0] as { total: number; verified: number } | undefined;
    const kc = keysCount[0] as { n: number } | undefined;
    const sc = stratCount[0] as { n: number } | undefined;
    const bc = botCounts[0] as { active: number; live: number } | undefined;
    const pc = payCount[0] as { n: number } | undefined;
    const zs = zeroStratBots[0] as { n: number } | undefined;
    const eb = errBots[0] as { n: number } | undefined;
    const sb = staleBots[0] as { n: number } | undefined;
    return {
      signedUp: Number(uc?.total ?? 0),
      verified: Number(uc?.verified ?? 0),
      keysLinked: Number(kc?.n ?? 0),
      strategyAdded: Number(sc?.n ?? 0),
      botActive: Number(bc?.active ?? 0),
      botLive: Number(bc?.live ?? 0),
      paying: Number(pc?.n ?? 0),
      activeZeroStrategy: Number(zs?.n ?? 0),
      botsWithErrors: Number(eb?.n ?? 0),
      staleHeartbeats: Number(sb?.n ?? 0),
    };
  } catch {
    return {
      signedUp: 0,
      verified: 0,
      keysLinked: 0,
      strategyAdded: 0,
      botActive: 0,
      botLive: 0,
      paying: 0,
      activeZeroStrategy: 0,
      botsWithErrors: 0,
      staleHeartbeats: 0,
    };
  }
}

export interface AdminUserDetail {
  user: {
    id: string;
    email: string;
    name: string | null;
    emailVerified: number;
    created_at: number | null;
  };
  subscription: SubRow | null;
  bot: BotState;
  credentials: {
    linked: boolean;
    exchange: string | null;
    keyLabel: string | null;
    createdAt: string | null;
    cryptoHealth: "ok" | "unreadable" | "none";
  };
  strategies: StrategyRow[];
  recentTrades: Array<{
    strategy: string;
    market: string;
    side: string;
    qty: number;
    price: number;
    notional: number;
    status: string;
    realized_pnl: number;
    tds: number;
    dry_run: number;
    ts: string;
  }>;
  openPositions: Array<{
    strategy: string;
    market: string;
    qty: number;
    avg_price: number;
  }>;
  recentWebhooks: Array<{
    id: string;
    market: string;
    action: string;
    status: string;
    error: string | null;
    created_at: number;
  }>;
}

export async function getAdminUserDetail(
  userId: string,
): Promise<AdminUserDetail | null> {
  const userRow = await d1First<{
    id: string;
    email: string;
    name: string | null;
    emailVerified: number;
    created_at: number | null;
  }>(
    "select id, email, name, emailVerified, createdAt as created_at from user where id = ?",
    [userId],
  );
  if (!userRow) return null;

  const [sub, bot, credRow, strategies, recentTrades, openPos, webhooks] =
    await Promise.all([
      getSubscription(userId),
      getBotState(userId),
      d1First<{
        api_key_enc: string;
        secret_enc: string;
        key_label: string | null;
        exchange: string;
        created_at: string;
      }>(
        "select api_key_enc, secret_enc, key_label, exchange, created_at from exchange_credentials where user_id = ?",
        [userId],
      ),
      listStrategies(userId),
      d1Query<{
        strategy: string;
        market: string;
        side: string;
        qty: number;
        price: number;
        notional: number;
        status: string;
        realized_pnl: number;
        tds: number;
        dry_run: number;
        ts: string;
      }>(
        "select strategy, market, side, qty, price, notional, status, realized_pnl, tds, dry_run, ts from trades where user_id = ? order by ts desc limit 10",
        [userId],
      ),
      d1Query<{
        strategy: string;
        market: string;
        qty: number;
        avg_price: number;
      }>(
        "select strategy, market, qty, avg_price from positions where user_id = ? and qty != 0",
        [userId],
      ),
      d1Query<{
        id: string;
        market: string;
        action: string;
        status: string;
        error: string | null;
        created_at: number;
      }>(
        "select id, market, action, status, error, created_at from webhook_signals where user_id = ? order by created_at desc limit 5",
        [userId],
      ).catch(() => []),
    ]);

  let cryptoHealth: "ok" | "unreadable" | "none" = "none";
  if (credRow) {
    try {
      await decrypt(credRow.api_key_enc);
      await decrypt(credRow.secret_enc);
      cryptoHealth = "ok";
    } catch {
      cryptoHealth = "unreadable";
    }
  }

  return {
    user: userRow,
    subscription: sub,
    bot,
    credentials: credRow
      ? {
          linked: true,
          exchange: credRow.exchange,
          keyLabel: credRow.key_label,
          createdAt: credRow.created_at,
          cryptoHealth,
        }
      : {
          linked: false,
          exchange: null,
          keyLabel: null,
          createdAt: null,
          cryptoHealth: "none",
        },
    strategies,
    recentTrades,
    openPositions: openPos,
    recentWebhooks: webhooks,
  };
}

export interface AdminBillingDiagnostics {
  events: Array<{
    id: string;
    user_id: string | null;
    email: string | null;
    type: string;
    processed_at: string | null;
    ts: string;
  }>;
  checkouts: Array<{
    cashfree_sub_id: string;
    user_id: string;
    email: string | null;
    tier: string;
    status: string;
    expected_amount_inr: number | null;
    coupon_code: string | null;
    referral_code: string | null;
    created_at: string;
  }>;
  expiringSoon: Array<{
    user_id: string;
    email: string;
    tier: string;
    period_end: number;
  }>;
}

export async function getAdminBillingDiagnostics(): Promise<AdminBillingDiagnostics> {
  const nowSec = Math.floor(Date.now() / 1000);
  const expiryHorizon = nowSec + 7 * 86_400;
  try {
    const [events, checkouts, expiringSoon] = await withCheckoutsTable(() =>
      Promise.all([
        d1Query<{
          id: string;
          user_id: string | null;
          email: string | null;
          type: string;
          processed_at: string | null;
          ts: string;
        }>(
          `select be.id, be.user_id, u.email, be.type, be.processed_at, be.ts
           from billing_events be
           left join user u on u.id = be.user_id
           order by be.ts desc
           limit 20`,
        ),
        d1Query<{
          cashfree_sub_id: string;
          user_id: string;
          email: string | null;
          tier: string;
          status: string;
          expected_amount_inr: number | null;
          coupon_code: string | null;
          referral_code: string | null;
          created_at: string;
        }>(
          `select sc.cashfree_sub_id, sc.user_id, u.email, sc.tier, sc.status,
                  sc.expected_amount_inr, sc.coupon_code, sc.referral_code, sc.created_at
           from subscription_checkouts sc
           left join user u on u.id = sc.user_id
           order by sc.created_at desc
           limit 20`,
        ),
        d1Query<{
          user_id: string;
          email: string;
          tier: string;
          period_end: number;
        }>(
          `select s.user_id, u.email, s.tier, s.period_end
           from subscriptions s
           join user u on u.id = s.user_id
           where lower(s.tier) != 'free'
             and s.status = 'active'
             and s.period_end is not null
             and s.period_end between ? and ?
           order by s.period_end asc
           limit 20`,
          [nowSec, expiryHorizon],
        ),
      ]),
    );
    return { events, checkouts, expiringSoon };
  } catch {
    return { events: [], checkouts: [], expiringSoon: [] };
  }
}

export interface AdminExecutionTelemetry {
  trades24hTotal: number;
  trades24hLive: number;
  trades24hPaper: number;
  failedOrders24h: number;
  webhooksPending: number;
  webhooksExecuted24h: number;
  webhooksFailed24h: number;
}

export async function getAdminExecutionTelemetry(): Promise<AdminExecutionTelemetry> {
  const cutoffIso = new Date(Date.now() - 86_400_000).toISOString();
  const cutoffSec = Math.floor(Date.now() / 1000) - 86_400;
  try {
    const [tradeRow, webhookRow] = await Promise.all([
      d1First<{
        executed: number;
        live: number;
        paper: number;
        failed: number;
      }>(
        `select
           coalesce(sum(case when ${EXECUTED} then 1 else 0 end), 0) as executed,
           coalesce(sum(case when ${EXECUTED} and dry_run = 0 then 1 else 0 end), 0) as live,
           coalesce(sum(case when ${EXECUTED} and dry_run = 1 then 1 else 0 end), 0) as paper,
           coalesce(sum(case when status not in ('placed', 'dry_run') then 1 else 0 end), 0) as failed
         from trades where ts >= ?`,
        [cutoffIso],
      ),
      d1First<{ pending: number; executed: number; failed: number }>(
        `select
           coalesce(sum(case when status = 'pending' then 1 else 0 end), 0) as pending,
           coalesce(sum(case when status = 'executed' and created_at >= ? then 1 else 0 end), 0) as executed,
           coalesce(sum(case when status = 'failed' and created_at >= ? then 1 else 0 end), 0) as failed
         from webhook_signals`,
        [cutoffSec, cutoffSec],
      ).catch(() => ({ pending: 0, executed: 0, failed: 0 })),
    ]);
    return {
      trades24hTotal: Number(tradeRow?.executed ?? 0),
      trades24hLive: Number(tradeRow?.live ?? 0),
      trades24hPaper: Number(tradeRow?.paper ?? 0),
      failedOrders24h: Number(tradeRow?.failed ?? 0),
      webhooksPending: Number(webhookRow?.pending ?? 0),
      webhooksExecuted24h: Number(webhookRow?.executed ?? 0),
      webhooksFailed24h: Number(webhookRow?.failed ?? 0),
    };
  } catch {
    return {
      trades24hTotal: 0,
      trades24hLive: 0,
      trades24hPaper: 0,
      failedOrders24h: 0,
      webhooksPending: 0,
      webhooksExecuted24h: 0,
      webhooksFailed24h: 0,
    };
  }
}
