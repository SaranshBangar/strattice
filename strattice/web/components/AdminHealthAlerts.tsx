import Link from "next/link";
import type { AdminActivationFunnel, SupervisorStatus } from "@/lib/queries";

export function AdminHealthAlerts({
  activeBots,
  supervisor,
  funnel,
  serverNow,
}: {
  activeBots: number;
  supervisor: SupervisorStatus;
  funnel: AdminActivationFunnel;
  serverNow: number;
}) {
  const alerts: Array<{
    key: string;
    severity: "error" | "warn";
    text: string;
    href?: string;
    cta?: string;
  }> = [];

  const supEngines = supervisor.engines ?? 0;
  const supAge = supervisor.last_heartbeat
    ? Math.floor(serverNow / 1000) - supervisor.last_heartbeat
    : null;

  if (supervisor.desired_state === "running" && (supAge === null || supAge > 180)) {
    alerts.push({
      key: "sup-stale",
      severity: "error",
      text:
        supAge === null
          ? "Supervisor has not reported a heartbeat yet."
          : `Supervisor heartbeat is stale (${supAge}s ago).`,
    });
  } else if (
    supervisor.desired_state === "running" &&
    activeBots !== supEngines
  ) {
    alerts.push({
      key: "engine-mismatch",
      severity: "warn",
      text: `Engine count mismatch: ${activeBots} active bots in DB, ${supEngines} engines running on supervisor.`,
      href: "/admin?filter=active",
      cta: "Inspect active bots",
    });
  }

  if (funnel.activeZeroStrategy > 0) {
    alerts.push({
      key: "zero-strat",
      severity: "warn",
      text: `${funnel.activeZeroStrategy} active bot${funnel.activeZeroStrategy === 1 ? "" : "s"} with 0 enabled strategies (no trades can fire).`,
      href: "/admin?filter=no_strategies",
      cta: "View bots",
    });
  }

  if (funnel.botsWithErrors > 0) {
    alerts.push({
      key: "bot-errors",
      severity: "error",
      text: `${funnel.botsWithErrors} user bot${funnel.botsWithErrors === 1 ? "" : "s"} reporting a runtime or API key error.`,
      href: "/admin?filter=errors",
      cta: "Filter errors",
    });
  }

  if (funnel.staleHeartbeats > 0) {
    alerts.push({
      key: "stale-bots",
      severity: "warn",
      text: `${funnel.staleHeartbeats} active bot${funnel.staleHeartbeats === 1 ? "" : "s"} missing heartbeat for >10 min.`,
      href: "/admin?filter=active",
      cta: "Inspect active",
    });
  }

  if (alerts.length === 0) return null;

  return (
    <div className="space-y-2">
      {alerts.map((a) => (
        <div
          key={a.key}
          className={[
            "flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs",
            a.severity === "error"
              ? "border-loss/35 bg-loss/10 text-loss"
              : "border-warn/35 bg-warn/10 text-warn",
          ].join(" ")}
        >
          <span className="font-medium">{a.text}</span>
          {a.href && a.cta && (
            <Link
              href={a.href}
              className="rounded-md bg-white/10 px-2.5 py-1 font-mono text-[11px] font-medium text-fg hover:bg-white/20"
            >
              {a.cta} →
            </Link>
          )}
        </div>
      ))}
    </div>
  );
}
