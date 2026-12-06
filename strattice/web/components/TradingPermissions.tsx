"use client";
// Explicit trading permissions. Shorting is a SEPARATE consent from everything else:
// off by default, gated server-side (the add-strategy path refuses short-capable
// templates while this is off), and honest about what it does - the live spot engine
// executes the long side only, so shorts run as research/paper behavior.
import { useState, useTransition } from "react";
import { setAllowShortingAction } from "@/app/actions";
import { useToast } from "@/components/Toast";
import { Toggle } from "@/components/NotificationSettings";

export function TradingPermissions({ initial }: { initial: boolean }) {
  const toast = useToast();
  const [on, setOn] = useState(initial);
  const [pending, start] = useTransition();

  function toggle() {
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

  return (
    <section className="card p-5">
      <h2 className="font-display text-sm font-semibold tracking-tight text-dim">
        Trading permissions
      </h2>

      <div className="mt-4 flex items-center justify-between gap-4">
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
          onClick={toggle}
          label="Allow short-capable strategies"
        />
      </div>
    </section>
  );
}
