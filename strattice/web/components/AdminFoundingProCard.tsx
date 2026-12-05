"use client";
import { useState, useTransition } from "react";
import { adminGrantFoundingProAction } from "@/app/actions";
import { Spinner } from "@/components/Spinner";
import { useToast } from "@/components/Toast";

export function AdminFoundingProCard({
  totalUsers,
  proUsers: initialProUsers,
  eligibleToGrant: initialEligible,
}: {
  totalUsers: number;
  proUsers: number;
  eligibleToGrant: number;
}) {
  const toast = useToast();
  const [proUsers, setProUsers] = useState(initialProUsers);
  const [eligible, setEligible] = useState(initialEligible);
  const [pending, start] = useTransition();

  function grantAll() {
    if (
      !confirm(
        `Grant 1-Year Founding Pro (until 1 Jan 2028) to all ${eligible} eligible existing users?`,
      )
    ) {
      return;
    }
    start(async () => {
      try {
        const res = await adminGrantFoundingProAction();
        setEligible(0);
        setProUsers((prev) => Math.min(res.totalUsers, prev + res.granted));
        toast(
          `Granted 1-Year Founding Pro to ${res.granted} account(s).`,
          "success",
        );
      } catch (e) {
        toast(
          e instanceof Error ? e.message : "Could not grant Founding Pro.",
          "error",
        );
      }
    });
  }

  return (
    <section className="card p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-display text-sm font-semibold tracking-tight text-fg">
              New Year Rollout · Founding Member Pro
            </h2>
            <span className="rounded-sm bg-accent/15 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-accent">
              {proUsers} / {totalUsers} on Pro
            </span>
          </div>
          <p className="mt-1 text-xs text-muted">
            Comp all existing early-access accounts with free Pro access until 1
            January 2028 before paid enforcement begins. You can announce it from
            the Email Service tab using the New Year template.
          </p>
        </div>
        <button
          type="button"
          disabled={pending || eligible === 0}
          onClick={grantAll}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-accent px-3.5 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-45"
        >
          {pending && <Spinner className="h-3.5 w-3.5" />}
          {eligible > 0
            ? `Grant 1-Yr Pro to ${eligible} user${eligible === 1 ? "" : "s"}`
            : "All existing users comped through 2028"}
        </button>
      </div>
    </section>
  );
}
