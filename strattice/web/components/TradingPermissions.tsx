"use client";
// Explicit trading permissions. Shorting is a SEPARATE consent from everything else:
// off by default, gated server-side (the add-strategy path refuses short-capable
// templates while this is off), and honest about what it does - the live spot engine
// executes the long side only, so shorts run as research/paper behavior.
import { useState, useTransition } from "react";
import {
  setAllowShortingAction,
  setBtcFilterEnabledAction,
} from "@/app/actions";
import { useToast } from "@/components/Toast";
import { Toggle } from "@/components/NotificationSettings";

export function TradingPermissions({
  initial,
  initialBtcFilter = true,
}: {
  initial: boolean;
  initialBtcFilter?: boolean;
}) {
  const toast = useToast();
  const [on, setOn] = useState(initial);
  const [btcFilter, setBtcFilter] = useState(initialBtcFilter);
  const [pending, start] = useTransition();

  function toggleShorting() {
    const next = !on;
    setOn(next);
    start(async () => {
      try {
        await setAllowShortingAction(next);
        toast(
          next
            ? "Short-capable strategies unlocked"
            : "Short-capable strategies locked",
          "success",
        );
      } catch {
        setOn(!next);
        toast("Couldn't update the permission. Please try again.", "error");
      }
    });
  }

  function toggleBtcFilter() {
    const next = !btcFilter;
    setBtcFilter(next);
    start(async () => {
      try {
        await setBtcFilterEnabledAction(next);
        toast(
          next
            ? "BTC 100-day regime filter enabled"
            : "BTC 100-day regime filter turned off",
          "success",
        );
      } catch {
        setBtcFilter(!next);
        toast("Couldn't update the regime filter. Please try again.", "error");
      }
    });
  }

  return (
    <section className="card p-5 space-y-5">
      <h2 className="font-display text-sm font-semibold tracking-tight text-dim">
        Trading permissions &amp; risk filters
      </h2>

      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium text-fg">
            BTC 100-day trend regime filter
          </div>
          <div className="text-sm text-muted">
            When ON (recommended), trend strategies hold cash whenever Bitcoin closes below its 100-day moving average. Smart DCA and Portfolio Rebalance always run regardless.
          </div>
        </div>
        <Toggle
          checked={btcFilter}
          disabled={pending}
          onClick={toggleBtcFilter}
          label="BTC 100-day trend regime filter"
        />
      </div>

      <div className="flex items-center justify-between gap-4 border-t border-line pt-4">
        <div className="min-w-0">
          <div className="text-sm font-medium text-fg">
            Allow short-capable strategies
          </div>
          <div className="text-sm text-muted">
            Spot exchanges do not short, so only the long side executes live and
            short signals run in paper mode. Requires stop-loss and take-profit
            on add.
          </div>
        </div>
        <Toggle
          checked={on}
          disabled={pending}
          onClick={toggleShorting}
          label="Allow short-capable strategies"
        />
      </div>
    </section>
  );
}
