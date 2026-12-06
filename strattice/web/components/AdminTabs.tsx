"use client";
import { useState } from "react";

export function AdminTabs({
  emailConfigured,
  activeCouponsCount,
  opsErrorsCount = 0,
  overviewContent,
  emailContent,
  couponsContent,
  opsContent,
}: {
  emailConfigured: boolean;
  activeCouponsCount: number;
  opsErrorsCount?: number;
  overviewContent: React.ReactNode;
  emailContent: React.ReactNode;
  couponsContent: React.ReactNode;
  opsContent?: React.ReactNode;
}) {
  const [tab, setTab] = useState<"overview" | "email" | "coupons" | "ops">("overview");

  return (
    <div className="space-y-6">
      <div
        role="tablist"
        aria-label="Admin sections"
        className="inline-flex flex-wrap rounded-lg border border-line bg-inset p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "overview"}
          onClick={() => setTab("overview")}
          className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
            tab === "overview"
              ? "bg-panel text-fg shadow-sm"
              : "text-muted hover:text-fg"
          }`}
        >
          Overview &amp; Users
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "coupons"}
          onClick={() => setTab("coupons")}
          className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
            tab === "coupons"
              ? "bg-panel text-fg shadow-sm"
              : "text-muted hover:text-fg"
          }`}
        >
          Coupons &amp; Referrals
          <span className="rounded-sm bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-accent tabular-nums">
            {activeCouponsCount}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "email"}
          onClick={() => setTab("email")}
          className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
            tab === "email"
              ? "bg-panel text-fg shadow-sm"
              : "text-muted hover:text-fg"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              emailConfigured ? "bg-gain" : "bg-warn"
            }`}
            aria-hidden="true"
          />
          Email Service
        </button>
        {opsContent && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === "ops"}
            onClick={() => setTab("ops")}
            className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              tab === "ops"
                ? "bg-panel text-fg shadow-sm"
                : "text-muted hover:text-fg"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                opsErrorsCount > 0 ? "bg-loss" : "bg-gain"
              }`}
              aria-hidden="true"
            />
            Ops &amp; Health
          </button>
        )}
      </div>

      {tab === "overview"
        ? overviewContent
        : tab === "coupons"
          ? couponsContent
          : tab === "ops" && opsContent
            ? opsContent
            : emailContent}
    </div>
  );
}
