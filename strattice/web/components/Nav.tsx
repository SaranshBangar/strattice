"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useSession, signOut } from "@/lib/auth-client";
import { useToast } from "@/components/Toast";

const BASE_LINKS: [string, string][] = [
  ["/dashboard", "Dashboard"],
  ["/strategies", "Strategies"],
  ["/account", "Account"],
  ["/settings", "Settings"],
  ["/billing", "Billing"],
];

export function Nav() {
  const { data, isPending } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [admin, setAdmin] = useState(false);
  const signedIn = !!data?.user;

  useEffect(() => {
    let cancelled = false;
    const uid = data?.user?.id;
    if (!signedIn || !uid) {
      setAdmin(false);
      return;
    }
    const cacheKey = `strattice.admin.${uid}`;
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached === "1" || cached === "0") {
        setAdmin(cached === "1");
        return;
      }
    } catch {}
    fetch("/api/admin-check", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { admin: false }))
      .then((d: { admin?: boolean }) => {
        const isAdm = Boolean(d?.admin);
        try {
          sessionStorage.setItem(cacheKey, isAdm ? "1" : "0");
        } catch {}
        if (!cancelled) setAdmin(isAdm);
      })
      .catch(() => {
        if (!cancelled) setAdmin(false);
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, data?.user?.id]);

  const LINKS: [string, string][] = admin
    ? [...BASE_LINKS, ["/admin", "Admin"]]
    : BASE_LINKS;

  async function handleSignOut() {
    setOpen(false);
    try {
      if (data?.user?.id) {
        sessionStorage.removeItem(`strattice.admin.${data.user.id}`);
      }
    } catch {}
    await signOut();
    toast("Signed out", "success");
    router.push("/");
    router.refresh();
  }

  const linkClass = (href: string) =>
    [
      "rounded-md px-3.5 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
      pathname === href
        ? "bg-white/[0.07] text-fg"
        : "text-muted hover:text-fg",
    ].join(" ");

  const isAdminRoute = pathname === "/admin" || pathname.startsWith("/admin/");

  return (
    <header
      className={[
        "sticky top-0 z-40 shadow-[0_18px_36px_-26px_rgba(0,0,0,0.9)]",
        // solid while the mobile dropdown hangs below it so the menu never reads as see-through
        open ? "bg-bg" : "bg-bg/75 backdrop-blur-md",
      ].join(" ")}
    >
      <nav
        className={`mx-auto flex h-14 items-center justify-between px-4 ${
          isAdminRoute ? "max-w-7xl" : "max-w-5xl"
        }`}
      >
        <Link
          href="/"
          aria-label="Strattice"
          onClick={() => setOpen(false)}
          className="flex items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- static SVG, no optimization needed */}
          <img
            src="/strattice-logo-transparent.svg"
            alt=""
            className="h-7 w-7"
            width={28}
            height={28}
          />
          <span
            aria-hidden="true"
            className="font-display text-sm font-semibold tracking-tight text-fg"
          >
            stra<span className="text-accent">tt</span>ice
          </span>
        </Link>

        {/* While the session request is in flight the right side stays empty - flashing
            "Sign in / Get started" at a signed-in user on every hard navigation reads
            as being logged out, which on a trading product is alarming. */}
        {isPending ? null : signedIn ? (
          <>
            {/* Desktop links */}
            <div className="hidden items-center gap-1 sm:flex">
              {LINKS.map(([href, label]) => (
                <Link key={href} href={href} className={linkClass(href)}>
                  {label}
                </Link>
              ))}
              <button
                type="button"
                onClick={handleSignOut}
                className="ml-2 rounded-md bg-white/5 px-3.5 py-1.5 text-sm text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                Sign out
              </button>
            </div>

            {/* Mobile menu toggle */}
            <button
              type="button"
              aria-label="Menu"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              className="grid h-9 w-9 place-items-center rounded-md bg-white/5 text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:hidden"
            >
              <svg
                viewBox="0 0 20 20"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                {open ? (
                  <path strokeLinecap="round" d="m5 5 10 10M15 5 5 15" />
                ) : (
                  <path strokeLinecap="round" d="M3 6h14M3 10h14M3 14h14" />
                )}
              </svg>
            </button>
          </>
        ) : (
          <div className="flex items-center gap-2">
            {pathname === "/" && (
              <div className="mr-2 hidden items-center gap-1 md:flex">
                {(
                  [
                    ["#templates", "Templates"],
                    ["#costs", "Costs"],
                    ["#pricing", "Pricing"],
                    ["#faq", "FAQ"],
                  ] as const
                ).map(([href, label]) => (
                  <a
                    key={href}
                    href={href}
                    className="rounded-md px-2.5 py-1.5 text-sm text-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    {label}
                  </a>
                ))}
              </div>
            )}
            <Link
              href="/demo"
              className={[
                "rounded-md px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                pathname === "/demo"
                  ? "bg-white/[0.07] text-fg"
                  : "text-dim hover:text-fg",
              ].join(" ")}
            >
              Demo
            </Link>
            <Link
              href="/sign-in"
              className="rounded-md px-3 py-1.5 text-sm text-dim transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Sign in
            </Link>
            <Link
              href="/sign-up"
              className="rounded-md bg-accent px-3.5 py-1.5 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Get started
            </Link>
          </div>
        )}
      </nav>

      {/* Mobile dropdown panel */}
      {signedIn && open && (
        <div className="bg-bg shadow-[0_28px_44px_-24px_rgba(0,0,0,0.85)] sm:hidden">
          <div className="mx-auto flex max-w-5xl flex-col gap-1 px-4 py-3">
            {LINKS.map(([href, label]) => (
              <Link
                key={href}
                href={href}
                onClick={() => setOpen(false)}
                className={[
                  "rounded-lg px-3 py-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                  pathname === href
                    ? "bg-white/[0.07] text-fg"
                    : "text-muted hover:bg-white/5 hover:text-fg",
                ].join(" ")}
              >
                {label}
              </Link>
            ))}
            <button
              type="button"
              onClick={handleSignOut}
              className="mt-1 rounded-lg bg-white/5 px-3 py-2.5 text-left text-sm text-dim transition-colors hover:bg-white/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Sign out
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
