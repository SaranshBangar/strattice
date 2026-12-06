"use client";

import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app/global-error]", error.digest ?? error.message);
  }, [error]);

  return (
    <html lang="en">
      <body className="min-h-screen bg-[#0B0D12] px-4 py-16 text-[#E6E9F0] antialiased">
        <div className="mx-auto max-w-md rounded-xl border border-[#232838] bg-[#131722] p-6 text-center shadow-2xl">
          <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-[#5A6379]">
            Strattice
          </p>
          <h1 className="mt-2 text-lg font-semibold">Unexpected error</h1>
          <p className="mt-2 text-sm text-[#8F98AD]">
            Please reload the page or try again.
          </p>
          {error.digest && (
            <p className="mt-2 font-mono text-[11px] text-[#5A6379]">
              Ref: {error.digest}
            </p>
          )}
          <div className="mt-5 flex justify-center gap-3">
            <button
              type="button"
              onClick={() => reset()}
              className="rounded-md bg-[#C9A24B] px-4 py-2 text-sm font-medium text-[#0B0D12]"
            >
              Try again
            </button>
            <a
              href="/"
              className="rounded-md bg-white/5 px-4 py-2 text-sm font-medium text-[#AEB6C8]"
            >
              Home
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
