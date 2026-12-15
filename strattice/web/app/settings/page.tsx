import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Settings",
};
import * as q from "@/lib/queries";
import { telegramConfigured } from "@/lib/telegram";
import { NotificationSettings } from "@/components/NotificationSettings";
import { CurrencySettings } from "@/components/CurrencySettings";
import { TradingPermissions } from "@/components/TradingPermissions";
import { WebhookSettings } from "@/components/WebhookSettings";
import { AccountActions } from "@/components/AccountActions";
import { LearningModeToggle } from "@/components/LearningModeProvider";
import { getWebhookOverview } from "@/lib/webhooks";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await getUser();
  if (!user) redirect("/sign-in");

  const [prefs, webhookOverview] = await Promise.all([
    q.getUserPrefs(user.id),
    getWebhookOverview(user.id).catch(() => null),
  ]);
  const appOrigin = (
    process.env.BETTER_AUTH_URL || "https://www.strattice.in"
  ).replace(/\/+$/, "");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight">
          Settings
        </h1>
        <p className="mt-0.5 font-mono text-[11px] text-faint">{user.email}</p>
      </div>

      <div className="max-w-2xl space-y-6">
        <NotificationSettings
          email={user.email}
          initial={{
            emailEnabled: prefs.emailEnabled,
            telegramEnabled: prefs.telegramEnabled,
            telegramChatId: prefs.telegramChatId ?? "",
            telegramConfigured: telegramConfigured(),
          }}
        />

        <CurrencySettings initial={prefs.currency} />

        {/* The dashboard timeline picker moved to the dashboard itself, next to the
            stat cards it controls. */}
        <TradingPermissions
          initial={prefs.allowShorting}
          initialBtcFilter={prefs.btcFilterEnabled}
        />

        {webhookOverview && (
          <WebhookSettings initial={webhookOverview} origin={appOrigin} />
        )}

        <section className="card flex flex-wrap items-center justify-between gap-3 p-5">
          <div>
            <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
              Learning hints
            </h2>
            <p className="mt-1 text-xs text-muted">
              Hover definitions across pages, linked to the{" "}
              <Link
                href="/strategies#learn"
                className="text-accent underline-offset-2 hover:underline"
              >
                Strategies glossary
              </Link>
              .
            </p>
          </div>
          <LearningModeToggle />
        </section>

        <AccountActions />
      </div>
    </div>
  );
}
