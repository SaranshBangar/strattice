import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-lg py-16">
      <div className="card space-y-4 p-6 text-center">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-accent">
          404
        </p>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-fg">
          Page not found
        </h1>
        <p className="text-sm text-muted">
          This URL doesn&apos;t exist or has moved.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <Link
            href="/dashboard"
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Go to dashboard
          </Link>
          <Link
            href="/"
            className="rounded-md bg-white/5 px-4 py-2 text-sm font-medium text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Home
          </Link>
        </div>
      </div>
    </div>
  );
}
