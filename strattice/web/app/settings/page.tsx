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
import { AccountActions } from "@/components/AccountActions";
import { LearningModeToggle } from "@/components/LearningModeProvider";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await getUser();
  if (!user) redirect("/sign-in");

  const prefs = await q.getUserPrefs(user.id);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight">
          Settings
        </h1>
        <p className="mt-0.5 font-mono text-[11px] text-faint">{user.email}</p>
      </div>

      <div className="max-w-lg space-y-4">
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

        <section className="card flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
              Learning hints
            </h2>
            <p className="mt-1 text-xs text-muted">
              Hover definitions across pages, linked to the{" "}
              <Link
                href="/glossary"
                className="text-accent underline-offset-2 hover:underline"
              >
                Glossary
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
