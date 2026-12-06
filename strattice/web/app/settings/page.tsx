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
import { AccountActions } from "@/components/AccountActions";
import { LearningModeToggle } from "@/components/LearningModeProvider";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await getUser();
  if (!user) redirect("/sign-in");

  const [prefs, currency, allowShorting] = await Promise.all([
    q.getNotificationPrefs(user.id),
    q.getCurrency(user.id),
    q.getAllowShorting(user.id),
  ]);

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
            emailEnabled: !!prefs.email_enabled,
            telegramEnabled: !!prefs.telegram_enabled,
            telegramChatId: prefs.telegram_chat_id ?? "",
            telegramConfigured: telegramConfigured(),
          }}
        />

        <CurrencySettings initial={currency} />

        {/* The dashboard timeline picker moved to the dashboard itself, next to the
            stat cards it controls. */}
        <TradingPermissions initial={allowShorting} />

        <section className="card flex flex-wrap items-center justify-between gap-3 p-5">
          <div>
            <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
              Crypto &amp; indicator learning hints
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Show dotted hover definitions on trading terms across pages, linking
              to full examples in the{" "}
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
