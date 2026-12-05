"use client";
// Shown when a user has an active/pending/past-due recurring Cashfree subscription.
import { useTransition } from "react";
import { cancelSubscriptionAction } from "@/app/actions";
import { useToast } from "@/components/Toast";
import { Spinner } from "@/components/Spinner";

export function CancelSubscription() {
  const [pending, start] = useTransition();
  const toast = useToast();

  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        if (
          !confirm(
            "Cancel your recurring Pro subscription? Your Pro access stays active until the end of the current period.",
          )
        )
          return;
        start(async () => {
          try {
            await cancelSubscriptionAction();
            toast(
              "Subscription cancelled. Pro access remains active until period end.",
              "success",
            );
          } catch (e: any) {
            toast(e.message ?? "Couldn't cancel. Please try again.", "error");
          }
        });
      }}
      className="inline-flex items-center gap-2 rounded-md border border-loss/40 px-4 py-2 text-sm text-dim transition-colors hover:bg-loss/10 hover:text-loss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-loss disabled:opacity-50"
    >
      {pending && <Spinner className="h-4 w-4" />}
      Cancel subscription
    </button>
  );
}
