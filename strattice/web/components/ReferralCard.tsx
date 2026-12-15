"use client";
import { useState } from "react";
import type { UserReferralSummary } from "@/lib/coupons";
import { useToast } from "@/components/Toast";

export function ReferralCard({
  summary,
  origin,
}: {
  summary: UserReferralSummary;
  origin: string;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState<"code" | "link" | null>(null);

  if (!summary.settings.enabled) return null;

  const inviteUrl = `${origin.replace(/\/+$/, "")}/sign-up?ref=${summary.code}`;
  const { friendDiscountPct, friendBonusDays, referrerBonusDays } =
    summary.settings;

  const friendPart =
    friendDiscountPct > 0 && friendBonusDays > 0
      ? `Friends get ${friendDiscountPct}% off and +${friendBonusDays} bonus days on their first Pro upgrade.`
      : friendDiscountPct > 0
        ? `Friends get ${friendDiscountPct}% off their first Pro upgrade.`
        : friendBonusDays > 0
          ? `Friends get +${friendBonusDays} bonus Pro days on their first upgrade.`
          : "Share your link with fellow traders.";

  async function copy(kind: "code" | "link", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      toast(kind === "code" ? "Referral code copied." : "Invite link copied.", "success");
      setTimeout(() => setCopied(null), 2000);
    } catch {
      toast("Could not copy to clipboard.", "error");
    }
  }

  return (
    <section className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
            Refer a trader
          </h2>
          <p className="text-xs leading-relaxed text-muted">
            {friendPart} You earn{" "}
            <span className="font-semibold text-gain">
              +{referrerBonusDays} Pro {referrerBonusDays === 1 ? "day" : "days"}
            </span>{" "}
            after they upgrade, link their exchange API keys, and complete their first trade.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-md border border-line bg-inset px-2.5 py-1 font-mono text-xs font-semibold tracking-wider text-fg">
            {summary.code}
          </span>
          <button
            type="button"
            onClick={() => copy("code", summary.code)}
            className="rounded-md bg-white/5 px-2.5 py-1 text-xs font-medium text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {copied === "code" ? "Copied" : "Copy code"}
          </button>
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          type="text"
          readOnly
          value={inviteUrl}
          aria-label="Personal referral invite URL"
          onFocus={(e) => e.currentTarget.select()}
          className="w-full flex-1 rounded-md border border-line bg-inset px-3 py-1.5 font-mono text-xs text-muted focus:border-accent focus-visible:outline-none"
        />
        <button
          type="button"
          onClick={() => copy("link", inviteUrl)}
          className="inline-flex shrink-0 items-center justify-center rounded-md border border-line bg-white/5 px-3.5 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {copied === "link" ? "Link copied" : "Copy invite link"}
        </button>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2">
        <div className="rounded-md border border-white/5 bg-inset px-3 py-2">
          <div className="font-mono text-[10px] uppercase tracking-wider text-faint">
            Pending
          </div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-fg">
            {summary.pendingCount}
          </div>
        </div>
        <div className="rounded-md border border-white/5 bg-inset px-3 py-2">
          <div className="font-mono text-[10px] uppercase tracking-wider text-faint">
            Rewarded
          </div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-gain">
            {summary.rewardedCount}
          </div>
        </div>
        <div className="rounded-md border border-white/5 bg-inset px-3 py-2">
          <div className="font-mono text-[10px] uppercase tracking-wider text-faint">
            Days earned
          </div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-accent">
            +{summary.earnedBonusDays}d
          </div>
        </div>
      </div>

      {summary.friendQualification ? (
        <div className="mt-3 rounded-md border border-line bg-inset px-3 py-2 text-xs text-muted">
          Invited via{" "}
          <span className="font-mono font-medium text-fg">
            {summary.pendingFriendReferralCode ?? "referral"}
          </span>
          :{" "}
          {!summary.friendQualification.hasLinkedKeys
            ? "Link your exchange keys on the Account page and make 1 trade to qualify the referral bonus."
            : !summary.friendQualification.hasQualifyingTrade
              ? "Keys linked. Make at least 1 trade (live or practice) to qualify the referral bonus."
              : "Trade requirement complete."}
        </div>
      ) : null}
    </section>
  );
}
