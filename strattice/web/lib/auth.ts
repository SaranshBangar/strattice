import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { after } from "next/server";
import { db } from "./db";
import * as schema from "./auth-schema";
import { getSubscription, getUserContact } from "./queries";
import { releaseUserReservationsBeforeDelete } from "./coupon-queries";
import { cancelSubscription } from "./cashfree";
import { rateLimitStore } from "./rate-limit-store";
import {
  sendSignUpEmail,
  sendSignInEmail,
  sendVerifyEmail,
  sendResetEmail,
} from "./email";

function runInBackground(fn: () => Promise<unknown>) {
  try {
    after(async () => {
      await fn();
    });
  } catch {
    void fn();
  }
}

// Fail closed in production: with no secret, sessions are signed with a predictable
// default and can be forged. The env is intentionally absent during `next build`
// (NEXT_PHASE marks that phase), so only enforce this at real request time.
if (
  !process.env.BETTER_AUTH_SECRET &&
  process.env.NODE_ENV === "production" &&
  process.env.NEXT_PHASE !== "phase-production-build"
) {
  throw new Error(
    "BETTER_AUTH_SECRET is not set - refusing to start, as sessions would be signed with an insecure default.",
  );
}

// In dev, SMTP is usually unset so verification/reset emails are skipped. Log the link
// so local password flows remain testable without a mail server.
const devLogLink = (label: string, url: string) => {
  if (process.env.NODE_ENV !== "production")
    console.info(`[auth] ${label}: ${url}`);
};

// Optional integrations are only wired up when fully configured, so the app never ships a
// dead "Continue with Google" button or silently drops every email. Surfaced here (and to
// the sign-in page) instead of failing at first use.
export const googleConfigured =
  !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET;

if (
  process.env.NODE_ENV === "production" &&
  process.env.NEXT_PHASE !== "phase-production-build"
) {
  const missing: string[] = [];
  if (!process.env.SMTP_HOST)
    missing.push("SMTP_HOST (all email, incl. verification/reset, is skipped)");
  if (!googleConfigured)
    missing.push("GOOGLE_CLIENT_ID/SECRET (Google sign-in hidden)");
  if (missing.length)
    console.warn(`[config] missing in production - ${missing.join("; ")}`);
}

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "sqlite", schema }),
  // Every getSession() call otherwise hits D1 (over its REST API) to validate the token -
  // that's most page loads and every server action. A short signed-cookie cache serves the
  // common case with zero D1 round trips; role/ban/tier changes lag up to maxAge, which is
  // an acceptable window (session revocation on sign-out still clears the cookie itself).
  session: {
    cookieCache: { enabled: true, maxAge: 60 },
  },
  // Brute-force / abuse protection on the auth endpoints. Memory storage is per-instance
  // and useless on serverless, so counters persist in D1 via a self-healing, fail-open
  // custom store (lib/rate-limit-store.ts): it creates the rateLimit table on first use if
  // the migration hasn't run, and never throws into an auth request. On by default in prod.
  rateLimit: {
    customStorage: rateLimitStore,
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: 60, max: 10 },
      "/sign-up/email": { window: 60, max: 5 },
      "/request-password-reset": { window: 60, max: 5 },
      "/forget-password": { window: 60, max: 5 },
      "/reset-password": { window: 60, max: 10 },
      "/send-verification-email": { window: 60, max: 5 },
    },
  },
  emailAndPassword: {
    enabled: true,
    // No session until the address is confirmed - stops registration with emails the
    // user doesn't own and the email-bomb vector that opens up. Google sign-ins arrive
    // pre-verified from the provider, so they are unaffected.
    requireEmailVerification: true,
    sendResetPassword: async ({ user, url }) => {
      devLogLink("reset password", url);
      await sendResetEmail(user.email, url, user.name);
    },
    resetPasswordTokenExpiresIn: 3600,
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    expiresIn: 3600,
    sendVerificationEmail: async ({ user, url }) => {
      devLogLink("verify email", url);
      await sendVerifyEmail(user.email, url, user.name);
    },
    afterEmailVerification: async (user) => {
      runInBackground(() => sendSignUpEmail(user.email, user.name));
    },
  },
  // Notification emails. Welcome fires only once emailVerified is true (OAuth on user
  // creation, or after verification for email/password sign-ups). Sign-in mail skips
  // accounts younger than 60s so a fresh Google sign-up gets only the welcome.
  databaseHooks: {
    user: {
      create: {
        after: async (user: {
          email: string;
          name?: string | null;
          emailVerified?: boolean;
        }) => {
          if (user.emailVerified) {
            runInBackground(() => sendSignUpEmail(user.email, user.name));
          }
        },
      },
    },
    session: {
      create: {
        after: async (session: { userId: string }) => {
          const u = await getUserContact(session.userId);
          if (!u) return;
          const createdS =
            u.created_at != null
              ? u.created_at > 1e12
                ? u.created_at / 1000
                : u.created_at
              : null;
          const fresh = createdS != null && Date.now() / 1000 - createdS < 60;
          if (!fresh) runInBackground(() => sendSignInEmail(u.email, u.name));
        },
      },
    },
  },
  // Registered only when configured, so an unconfigured deploy doesn't advertise a
  // provider that errors on use (see googleConfigured above).
  socialProviders: googleConfigured
    ? {
        google: {
          clientId: process.env.GOOGLE_CLIENT_ID as string,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
        },
      }
    : {},
  // Auto-link Google sign-ins to an existing email/password account with the
  // same email. Google verifies its emails, so this is safe as a trusted provider.
  account: {
    accountLinking: { enabled: true, trustedProviders: ["google"] },
  },
  // Hard delete, no verification email step - every user-owned table (credentials,
  // strategies, trades, equity_snapshots, bot_state, ...) has ON DELETE CASCADE in
  // schema.sql, so removing the user row is enough. Cancel any active Cashfree mandate
  // before cascading so deleted users are never billed again.
  user: {
    deleteUser: {
      enabled: true,
      beforeDelete: async (user: { id: string }) => {
        await releaseUserReservationsBeforeDelete(user.id).catch((e) =>
          console.error(
            "[auth] failed to release coupon reservations before delete:",
            String(e),
          ),
        );
        const sub = await getSubscription(user.id);
        if (
          sub?.cashfree_sub_id &&
          (sub.status === "active" ||
            sub.status === "pending" ||
            sub.status === "past_due")
        ) {
          await cancelSubscription(sub.cashfree_sub_id).catch((e) =>
            console.error(
              "[auth] failed to cancel mandate before user delete:",
              String(e),
            ),
          );
        }
      },
    },
  },
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
  // Origins allowed to call the auth API. Localhost is permitted outside production only.
  trustedOrigins: [
    process.env.BETTER_AUTH_URL,
    "https://strattice.in",
    "https://www.strattice.in",
    ...(process.env.NODE_ENV !== "production" ? ["http://localhost:3000"] : []),
  ].filter(Boolean) as string[],
  advanced: {
    ipAddress: {
      ipAddressHeaders: [
        "x-vercel-forwarded-for",
        "cf-connecting-ip",
        "x-real-ip",
      ],
    },
  },
});
