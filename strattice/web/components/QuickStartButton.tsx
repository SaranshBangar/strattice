"use client";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { quickStartPracticeAction } from "@/app/actions";
import { useToast } from "@/components/Toast";
import { Spinner } from "@/components/Spinner";

export function QuickStartButton({
  hasStrategies,
  label,
  className,
}: {
  hasStrategies: boolean;
  label?: string;
  className?: string;
}) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const toast = useToast();

  function run() {
    start(async () => {
      try {
        const res = await quickStartPracticeAction();
        toast(
          res.addedStarter
            ? "Starter strategy added and your Practice Mode bot is now ON — check your Dashboard in ~1 minute!"
            : "Your Practice Mode bot is now ON — check your Dashboard in ~1 minute!",
          "success",
        );
        router.push("/dashboard");
        router.refresh();
      } catch (e) {
        toast(
          e instanceof Error && e.message
            ? e.message
            : "Couldn't start the practice bot right now.",
          "error",
        );
      }
    });
  }

  const text =
    label ??
    (hasStrategies
      ? "Turn on Practice Mode bot"
      : "Start practicing with 1 click");

  return (
    <button
      type="button"
      disabled={pending}
      onClick={run}
      className={
        className ??
        "inline-flex items-center justify-center gap-2 rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hi focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
      }
    >
      {pending && <Spinner className="h-4 w-4" />}
      {pending ? "Starting bot…" : text}
    </button>
  );
}
