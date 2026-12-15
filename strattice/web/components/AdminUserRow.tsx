"use client";
// One editable row in the admin user table. Tier changes and the bot kill-switch
// call server actions that re-verify admin server-side.
import { Fragment, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Select } from "@/components/Select";
import {
  adminDisableBotAction,
  adminInspectUserAction,
  adminSendDirectEmailAction,
  adminSetTierAction,
  adminSetUserEmailSuppressionAction,
} from "@/app/actions";
import { STRATTICE_EMAIL_TEMPLATES } from "@/lib/email-admin";
import { useToast } from "@/components/Toast";
import type { AdminUser, AdminUserDetail } from "@/lib/queries";

const TIER_OPTS = [
  { value: "free", label: "Free" },
  { value: "pro", label: "Pro" },
  { value: "pro_6m", label: "Pro · 6m" },
  { value: "pro_yearly", label: "Pro · 1 yr" },
];

function joined(v: number | null): string {
  if (!v) return "-";
  const ms = v > 1e12 ? v : v * 1000; // tolerate seconds or millis
  return new Date(ms).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "2-digit",
    timeZone: "Asia/Kolkata",
  });
}
function daysLeft(periodEnd: number | null, nowMs: number): string {
  if (!periodEnd) return "";
  const d = Math.ceil((periodEnd * 1000 - nowMs) / 86400000);
  return d > 0 ? `${d}d left` : "expired";
}

export function AdminUserRow({
  u,
  serverNow,
}: {
  u: AdminUser;
  serverNow: number;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [tier, setTier] = useState(u.tier === "free" ? "free" : "pro");
  const [suppressed, setSuppressed] = useState(!!u.email_suppressed);
  const [confirmStop, setConfirmStop] = useState(false);

  useEffect(() => {
    setTier(u.tier === "free" ? "free" : "pro");
    setSuppressed(!!u.email_suppressed);
    setConfirmStop(false);
  }, [u.tier, u.email_suppressed, u.bot_active]);
  const [emailOpen, setEmailOpen] = useState(false);
  const [tplId, setTplId] = useState(STRATTICE_EMAIL_TEMPLATES[1].id);
  const [subject, setSubject] = useState(STRATTICE_EMAIL_TEMPLATES[1].subject);
  const [body, setBody] = useState(STRATTICE_EMAIL_TEMPLATES[1].body);
  const [ctaLabel, setCtaLabel] = useState(STRATTICE_EMAIL_TEMPLATES[1].ctaLabel);
  const [ctaUrl, setCtaUrl] = useState(STRATTICE_EMAIL_TEMPLATES[1].ctaUrl);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const inspectSeqRef = useRef(0);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();

  async function toggleInspect() {
    const seq = ++inspectSeqRef.current;
    if (inspectOpen) {
      setInspectOpen(false);
      setInspectLoading(false);
      return;
    }
    setInspectOpen(true);
    setInspectLoading(true);
    try {
      const res = await adminInspectUserAction(u.id);
      if (inspectSeqRef.current !== seq) return;
      setDetail(res);
    } catch (e) {
      if (inspectSeqRef.current !== seq) return;
      toast(
        e instanceof Error ? e.message : "Could not load user inspector.",
        "error",
      );
      setInspectOpen(false);
    } finally {
      if (inspectSeqRef.current === seq) {
        setInspectLoading(false);
      }
    }
  }

  function handleRowClick(e: React.MouseEvent<HTMLTableRowElement>) {
    const target = e.target as HTMLElement | null;
    if (
      target?.closest("button, a, input, select, textarea, [data-no-row-toggle]")
    ) {
      return;
    }
    void toggleInspect();
  }

  function apply(next: string) {
    const prev = tier;
    const normalized = next === "free" ? "free" : "pro";
    const label = TIER_OPTS.find((o) => o.value === next)?.label ?? next;
    setErr(null);
    setTier(normalized);
    start(async () => {
      try {
        await adminSetTierAction(u.id, next);
        toast(`${u.email} set to ${label}`, "success");
        router.refresh();
      } catch (e: any) {
        setErr(e?.message ?? "failed");
        setTier(prev);
        toast(e?.message ?? "Couldn't update plan", "error");
      }
    });
  }
  function stopBot() {
    setErr(null);
    setConfirmStop(false);
    start(async () => {
      try {
        await adminDisableBotAction(u.id);
        toast(`Stopped ${u.email}'s bot`, "success");
        router.refresh();
      } catch (e: any) {
        setErr(e?.message ?? "failed");
        toast(e?.message ?? "Couldn't stop bot", "error");
      }
    });
  }

  const paid = tier !== "free";

  function chooseTemplate(id: string) {
    setTplId(id);
    const tpl = STRATTICE_EMAIL_TEMPLATES.find((t) => t.id === id);
    if (!tpl) return;
    setSubject(tpl.subject);
    setBody(tpl.body);
    setCtaLabel(tpl.ctaLabel);
    setCtaUrl(tpl.ctaUrl);
  }

  async function sendDirectEmail() {
    if (!subject.trim() || !body.trim()) {
      toast("Enter both a subject and message body.", "error");
      return;
    }
    setSendingEmail(true);
    try {
      const tpl = STRATTICE_EMAIL_TEMPLATES.find((t) => t.id === tplId);
      const res = await adminSendDirectEmailAction(u.id, {
        kind: tpl?.kind ?? "notification",
        eyebrow: tpl?.eyebrow,
        subject: subject.trim(),
        body: body.trim(),
        ctaLabel: ctaLabel.trim() || undefined,
        ctaUrl: ctaUrl.trim() || undefined,
        footerNote: tpl?.footerNote,
        personalizeGreeting: true,
      });
      if (res.ok) {
        toast(`Email sent to ${res.email}`, "success");
        setEmailOpen(false);
      } else {
        toast(res.error || "Could not send email.", "error");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not send email.", "error");
    } finally {
      setSendingEmail(false);
    }
  }

  function toggleSuppress() {
    const next = !suppressed;
    start(async () => {
      try {
        await adminSetUserEmailSuppressionAction(
          u.id,
          next,
          next ? "Toggled from admin user table" : undefined,
        );
        setSuppressed(next);
        toast(
          next
            ? `${u.email} suppressed from broadcasts`
            : `${u.email} restored to broadcasts`,
          "success",
        );
      } catch (e) {
        toast(
          e instanceof Error ? e.message : "Couldn't update email preference.",
          "error",
        );
      }
    });
  }

  return (
    <Fragment>
      <tr
        onClick={handleRowClick}
        className="cursor-pointer align-middle odd:bg-white/[0.015] hover:bg-inset/40"
        aria-expanded={inspectOpen}
      >
        <td className="px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-sm text-fg">
            <span>{u.email}</span>
            {suppressed && (
              <span className="rounded-sm bg-warn/15 px-1.5 py-0.5 text-[10px] text-warn">
                no broadcasts
              </span>
            )}
            {u.last_error && (
              <span
                className="rounded-sm bg-loss/15 px-1.5 py-0.5 text-[10px] text-loss"
                title={u.last_error}
              >
                error
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            {u.name && <span>{u.name}</span>}
            <span className="font-mono text-[10px] text-faint">
              {u.strategy_count} {u.strategy_count === 1 ? "strategy" : "strategies"}
            </span>
          </div>
          {err && <div className="mt-0.5 text-xs text-loss">{err}</div>}
        </td>
        <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-muted">
          {joined(u.created_at)}
        </td>
        <td className="px-4 py-2.5">
          <span className={u.linked ? "text-xs text-gain" : "text-xs text-faint"}>
            {u.linked ? (u.exchange ? u.exchange.toUpperCase() : "Linked") : "-"}
          </span>
        </td>
        <td className="whitespace-nowrap px-4 py-2.5">
          {(() => {
            // A bot that claims to be on but hasn't updated in 2 minutes is stalled -
            // the row an admin actually needs to notice.
            const stalled =
              !!u.bot_active &&
              (!u.last_heartbeat || serverNow / 1000 - u.last_heartbeat > 120);
            return (
              <div className="flex items-center gap-1.5">
                <span
                  className={[
                    "h-1.5 w-1.5 rounded-[1px]",
                    u.bot_active ? (stalled ? "bg-warn" : "bg-gain") : "bg-faint",
                  ].join(" ")}
                />
                <span
                  className={["text-xs", stalled ? "text-warn" : "text-dim"].join(
                    " ",
                  )}
                >
                  {u.bot_active ? (stalled ? "Stalled" : "On") : "Off"}
                </span>
                {u.bot_active ? (
                  <span
                    className={[
                      "ml-1 rounded-sm px-1 py-0.5 font-mono text-[9px] font-semibold",
                      u.bot_live ? "bg-warn/15 text-warn" : "bg-inset text-muted",
                    ].join(" ")}
                  >
                    {u.bot_live ? "LIVE" : "PRACTICE"}
                  </span>
                ) : null}
              </div>
            );
          })()}
        </td>
        <td className="px-4 py-2.5 text-right font-mono tnum text-xs text-dim">
          {u.trades}
        </td>
        <td className="px-4 py-2.5" data-no-row-toggle>
          <div className="flex items-center gap-2">
            <Select
              size="sm"
              ariaLabel={`Plan for ${u.email}`}
              value={tier === "free" ? "free" : "pro"}
              onChange={apply}
              options={TIER_OPTS}
              className="w-28"
            />
            {paid && (
              <span className="whitespace-nowrap font-mono text-[10px] text-faint">
                {daysLeft(u.period_end, serverNow)}
              </span>
            )}
          </div>
        </td>
        <td className="px-4 py-2.5 text-right" data-no-row-toggle>
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void toggleInspect()}
              className="rounded-md bg-white/5 px-2.5 py-1 text-xs font-medium text-dim transition-colors hover:bg-white/15 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {inspectOpen ? "Close" : "Inspect"}
            </button>
            <button
              type="button"
              onClick={() => setEmailOpen((o) => !o)}
              className="rounded-md bg-white/5 px-2.5 py-1 text-xs font-medium text-dim transition-colors hover:bg-accent/15 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {emailOpen ? "Close email" : "Email"}
            </button>
            {!confirmStop ? (
              <button
                type="button"
                onClick={() => setConfirmStop(true)}
                disabled={pending || !u.bot_active}
                className="whitespace-nowrap rounded-md bg-white/5 px-2.5 py-1 text-xs font-medium text-dim transition-colors hover:bg-loss/10 hover:text-loss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-loss disabled:cursor-not-allowed disabled:opacity-40"
                title={u.bot_active ? "Force this user's bot off" : "Bot already off"}
              >
                Stop bot
              </button>
            ) : (
              <span className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={stopBot}
                  disabled={pending}
                  className="whitespace-nowrap rounded-md bg-loss/15 px-2 py-1 text-xs font-medium text-loss transition-colors hover:bg-loss/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-loss disabled:opacity-40"
                >
                  Confirm stop
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmStop(false)}
                  disabled={pending}
                  className="whitespace-nowrap rounded-md px-2 py-1 text-xs text-muted hover:text-fg"
                >
                  Cancel
                </button>
              </span>
            )}
          </div>
        </td>
      </tr>
      {inspectOpen && (
        <tr className="bg-inset/50">
          <td colSpan={7} className="px-4 py-4">
            <div className="space-y-4 rounded-lg border border-line bg-panel p-4 text-xs">
              {inspectLoading || !detail ? (
                <div className="font-mono text-muted">Loading user details...</div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                    <div>
                      <span className="font-mono font-semibold text-fg">
                        {detail.user.email}
                      </span>
                      <span className="ml-2 font-mono text-[10px] text-faint">
                        id: {detail.user.id} · verified:{" "}
                        {detail.user.emailVerified ? "yes" : "no"}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-muted">
                      Credentials:{" "}
                      {detail.credentials.linked ? (
                        <span
                          className={
                            detail.credentials.cryptoHealth === "ok"
                              ? "text-gain"
                              : "text-loss"
                          }
                        >
                          {detail.credentials.exchange} ({detail.credentials.cryptoHealth})
                        </span>
                      ) : (
                        <span>not linked</span>
                      )}
                    </div>
                  </div>

                  {detail.bot.last_error && (
                    <div className="rounded border border-loss/30 bg-loss/10 px-3 py-2 font-mono text-[11px] text-loss">
                      Bot error: {detail.bot.last_error}
                    </div>
                  )}

                  <div className="grid gap-4 md:grid-cols-2">
                    <div>
                      <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-faint">
                        Strategies ({detail.strategies.length})
                      </div>
                      {detail.strategies.length === 0 ? (
                        <div className="text-faint">No strategies configured.</div>
                      ) : (
                        <div className="space-y-1">
                          {detail.strategies.map((s) => (
                            <div
                              key={s.id}
                              className="flex items-center justify-between rounded bg-inset px-2.5 py-1.5 font-mono text-[11px]"
                            >
                              <span>
                                {s.template} · {s.market} (w={s.weight})
                              </span>
                              <span
                                className={
                                  s.enabled ? "text-gain" : "text-faint"
                                }
                              >
                                {s.enabled ? "enabled" : "off"}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-faint">
                        Open positions ({detail.openPositions.length}) &amp; Recent trades (
                        {detail.recentTrades.length})
                      </div>
                      {detail.openPositions.length > 0 && (
                        <div className="mb-2 space-y-1">
                          {detail.openPositions.map((p) => (
                            <div
                              key={`${p.strategy}:${p.market}`}
                              className="flex items-center justify-between rounded bg-accent/10 px-2.5 py-1 font-mono text-[11px] text-fg"
                            >
                              <span>
                                POS {p.market} ({p.strategy})
                              </span>
                              <span>
                                qty {p.qty} @ {p.avg_price}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {detail.recentTrades.length === 0 ? (
                        <div className="text-faint">No trades recorded.</div>
                      ) : (
                        <div className="max-h-36 space-y-1 overflow-y-auto">
                          {detail.recentTrades.slice(0, 6).map((t, idx) => (
                            <div
                              key={`${t.ts}-${idx}`}
                              className="flex items-center justify-between rounded bg-inset px-2.5 py-1 font-mono text-[10px] text-dim"
                            >
                              <span>
                                {t.side.toUpperCase()} {t.market} ({t.strategy})
                              </span>
                              <span>
                                {t.dry_run ? "paper" : "LIVE"} · {t.status} ·{" "}
                                {t.ts.slice(0, 16)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          </td>
        </tr>
      )}
      {emailOpen && (
        <tr className="bg-inset/50">
          <td colSpan={7} className="px-4 py-4">
            <div className="space-y-3 rounded-lg border border-line bg-panel p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-fg">
                    Send direct email to {u.email}
                  </div>
                  <div className="text-[11px] text-muted">
                    Direct emails send individually regardless of broadcast opt-out.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={pending}
                  onClick={toggleSuppress}
                  className="rounded-md bg-white/5 px-2.5 py-1 text-[11px] text-dim hover:bg-white/10 hover:text-fg"
                >
                  {suppressed
                    ? "Restore to broadcast list"
                    : "Suppress from broadcasts"}
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <span className="mb-1 block text-[11px] text-muted">
                    Template preset
                  </span>
                  <Select
                    size="sm"
                    ariaLabel="Direct email template"
                    value={tplId}
                    onChange={chooseTemplate}
                    options={STRATTICE_EMAIL_TEMPLATES.map((t) => ({
                      value: t.id,
                      label: t.label,
                    }))}
                  />
                </div>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">
                    Subject
                  </span>
                  <input
                    type="text"
                    maxLength={160}
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="w-full rounded-md border border-line bg-inset px-2.5 py-1.5 text-xs text-fg focus:border-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  />
                </label>
              </div>
              <label className="block">
                <span className="mb-1 block text-[11px] text-muted">Body</span>
                <textarea
                  rows={3}
                  maxLength={4000}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  className="w-full resize-y rounded-md border border-line bg-inset px-2.5 py-1.5 text-xs text-fg focus:border-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                />
              </label>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEmailOpen(false)}
                  className="rounded-md px-3 py-1.5 text-xs text-muted hover:text-fg"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={sendingEmail || !subject.trim() || !body.trim()}
                  onClick={() => void sendDirectEmail()}
                  className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hi disabled:opacity-50"
                >
                  {sendingEmail ? "Sending…" : "Send direct email"}
                </button>
              </div>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}
