"use client";
import { useState } from "react";

export function AdminTabs({
  emailConfigured,
  overviewContent,
  emailContent,
}: {
  emailConfigured: boolean;
  overviewContent: React.ReactNode;
  emailContent: React.ReactNode;
}) {
  const [tab, setTab] = useState<"overview" | "email">("overview");

  return (
    <div className="space-y-6">
      <div
        role="tablist"
        aria-label="Admin sections"
        className="inline-flex rounded-lg border border-line bg-inset p-1"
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
      </div>

      {tab === "overview" ? overviewContent : emailContent}
    </div>
  );
}
