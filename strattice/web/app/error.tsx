"use client";

import { useEffect } from "react";
import Link from "next/link";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app/error]", error.digest ?? error.message);
  }, [error]);

  return (
    <div className="mx-auto max-w-lg py-16">
      <div className="card space-y-4 p-6 text-center">
        <p className="eyebrow">Something went wrong</p>
        <h1 className="font-display text-xl font-semibold tracking-tight text-fg">
          We couldn&apos;t load this page right now
        </h1>
        <p className="text-sm text-muted">
          A temporary connection or data issue interrupted rendering. Your
          running bot and positions are unaffected.
        </p>
        {error.digest && (
          <p className="font-mono text-[11px] text-faint">
            Ref: {error.digest}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Try again
          </button>
          <Link
            href="/dashboard"
            className="rounded-md bg-white/5 px-4 py-2 text-sm font-medium text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Back to dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
